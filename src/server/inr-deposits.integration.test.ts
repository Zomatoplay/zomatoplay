import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { config as loadEnv } from "dotenv";
import { and, eq, inArray, sql } from "drizzle-orm";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

import { closeAdminDb, closeDb, createAdminDb, isDatabaseConfigured } from "@/db";
import type { Database } from "@/db";
import * as t from "@/db/schema";

import {
  approveInrDeposit,
  cancelInrDepositRequest,
  createInrDepositRequest,
  rejectInrDeposit,
  saveInrPaymentMethod,
  setInrPaymentMethodEnabled,
  submitInrPayment,
} from "./services/inr-deposits.service";
import { isInrImageStorageAvailable } from "./storage/inr-deposit-store";
import { newId, type Actor } from "./write";

/**
 * INR deposits against the real database (CLAUDE.md §31).
 *
 * The property that matters most: submitting payment details credits nothing,
 * and an approval credits the quoted USDT exactly once — even when two
 * approvals race. There is a test for exactly that; do not make it pass by
 * deleting it.
 *
 * `platform_settings.deposits.options` is shared by every test file, so it is
 * read before, changed here, and put back exactly as it was afterwards.
 */

const skip = isDatabaseConfigured() ? false : "no DATABASE_URL configured";

const OPERATOR: Actor = { kind: "agent", id: "agt_inr_test", name: "INR Test Operator", role: "master_admin" };

describe("INR deposits", { skip }, () => {
  let db: Database;
  const users: string[] = [];
  const methods: string[] = [];
  let previousOptions: unknown;
  let rate: string;

  const actorFor = (userId: string): Actor => ({ kind: "user", id: userId, name: "INR Test", role: "agent" });

  async function setOptions(options: { usdtEnabled: boolean; inrEnabled: boolean }) {
    await db
      .update(t.platformSettings)
      .set({
        deposits: sql`jsonb_set(${t.platformSettings.deposits}, '{options}', ${JSON.stringify({ ...options, inrPresets: [{ amount: 500, visible: true }] })}::jsonb)`,
      })
      .where(eq(t.platformSettings.id, "default"));
  }

  before(async () => {
    db = createAdminDb();
    const [row] = await db
      .select({
        options: sql<unknown>`${t.platformSettings.deposits}->'options'`,
        rate: sql<string>`${t.platformSettings.currency}->>'displayRate'`,
      })
      .from(t.platformSettings)
      .where(eq(t.platformSettings.id, "default"));
    previousOptions = row?.options ?? null;
    rate = row?.rate ?? "";
    await setOptions({ usdtEnabled: true, inrEnabled: true });
  });

  after(async () => {
    await db
      .update(t.platformSettings)
      .set({
        deposits:
          previousOptions === null
            ? sql`${t.platformSettings.deposits} - 'options'`
            : sql`jsonb_set(${t.platformSettings.deposits}, '{options}', ${JSON.stringify(previousOptions)}::jsonb)`,
      })
      .where(eq(t.platformSettings.id, "default"));
    for (const id of users) {
      // The request references the ledger entry (RESTRICT): it goes first.
      await db.delete(t.inrDepositRequests).where(eq(t.inrDepositRequests.userId, id));
      await db.delete(t.notifications).where(eq(t.notifications.userId, id));
      await db.delete(t.users).where(eq(t.users.id, id));
    }
    if (methods.length > 0) {
      await db.delete(t.inrPaymentMethods).where(inArray(t.inrPaymentMethods.id, methods));
    }
    await db.delete(t.auditLogs).where(eq(t.auditLogs.actorId, OPERATOR.id));
    await closeAdminDb(db);
    await closeDb();
  });

  async function makeUser() {
    const id = newId("usr_inr");
    const suffix = id.slice(-10);
    await db.insert(t.users).values({
      id,
      displayId: `NT-I${suffix}`,
      fullName: "INR Test",
      phone: "+91 00000 00000",
      registeredAt: new Date(),
      lastActiveAt: new Date(),
      referralCode: `IN${suffix}`.toUpperCase(),
      walletAddress: `T${suffix}`,
    });
    await db.insert(t.walletBalances).values({ userId: id, available: 0 });
    users.push(id);
    return id;
  }

  async function makeMethod(label = "Test UPI") {
    const { id } = await saveInrPaymentMethod(
      { method: { label, type: "upi", upiId: "business@okaxis" } },
      OPERATOR,
    );
    methods.push(id);
    return id;
  }

  async function balance(userId: string) {
    const [row] = await db
      .select({
        available: sql<string>`${t.walletBalances.available}::text`,
        deposited: sql<string>`${t.walletBalances.totalDeposited}::text`,
      })
      .from(t.walletBalances)
      .where(eq(t.walletBalances.userId, userId));
    return { available: Number(row.available), deposited: Number(row.deposited) };
  }

  test("refused while INR deposits are off; allowed once on", async () => {
    const userId = await makeUser();
    const methodId = await makeMethod();
    await setOptions({ usdtEnabled: true, inrEnabled: false });
    try {
      await assert.rejects(
        createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId)),
        /not available/,
      );
    } finally {
      await setOptions({ usdtEnabled: true, inrEnabled: true });
    }
    const request = await createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId));
    assert.equal(request.status, "awaiting_payment");
  });

  test("the rate and credit are the server's, truncated; one request waits per customer", async () => {
    const userId = await makeUser();
    const methodId = await makeMethod();
    const first = await createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId));
    assert.equal(first.rate, Number(rate));
    const expected = Math.floor((500 / Number(rate)) * 1e6) / 1e6;
    assert.ok(Math.abs(first.creditUsdt - expected) < 1e-9, `${first.creditUsdt} vs ${expected}`);
    assert.ok(first.creditUsdt * Number(rate) <= 500);

    const second = await createInrDepositRequest({ userId, amountInr: "200", methodId }, actorFor(userId));
    const rows = await db
      .select({ id: t.inrDepositRequests.id, status: t.inrDepositRequests.status })
      .from(t.inrDepositRequests)
      .where(eq(t.inrDepositRequests.userId, userId));
    assert.equal(rows.find((row) => row.id === first.id)?.status, "cancelled", "the old request is kept, cancelled");
    assert.equal(rows.find((row) => row.id === second.id)?.status, "awaiting_payment");
  });

  test("a disabled method cannot be used; a request keeps what the customer was shown", async () => {
    const userId = await makeUser();
    const methodId = await makeMethod("Snapshot UPI");
    const request = await createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId));

    await saveInrPaymentMethod(
      { id: methodId, method: { label: "Renamed UPI", type: "upi", upiId: "changed@okhdfc" } },
      OPERATOR,
    );
    const [row] = await db
      .select({ snapshot: t.inrDepositRequests.methodSnapshot })
      .from(t.inrDepositRequests)
      .where(eq(t.inrDepositRequests.id, request.id));
    assert.equal(row.snapshot.label, "Snapshot UPI");
    assert.equal(row.snapshot.upiId, "business@okaxis");

    await setInrPaymentMethodEnabled({ id: methodId, enabled: false }, OPERATOR);
    await assert.rejects(
      createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId)),
      /not available/,
    );
  });

  test("submitting payment details credits nothing and only the owner can submit", async () => {
    const userId = await makeUser();
    const stranger = await makeUser();
    const methodId = await makeMethod();
    const request = await createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId));

    await assert.rejects(
      submitInrPayment({ userId, requestId: request.id, utr: "12" }, actorFor(userId)),
      /UTR/,
    );
    await assert.rejects(
      submitInrPayment({ userId: stranger, requestId: request.id, utr: "412345678901" }, actorFor(stranger)),
      /not found/,
    );
    await assert.rejects(
      submitInrPayment(
        { userId, requestId: request.id, utr: "412345678901", screenshotKey: `inr-deposits/${stranger}/00000000-0000-4000-8000-000000000000` },
        actorFor(userId),
      ),
      /screenshot/i,
      "a key in another account's prefix is refused before storage is asked",
    );

    if (isInrImageStorageAvailable()) return; // the screenshot is then required
    const submitted = await submitInrPayment(
      { userId, requestId: request.id, utr: "4123 4567 8901" },
      actorFor(userId),
    );
    assert.equal(submitted.status, "pending_verification");
    assert.equal(submitted.utr, "412345678901");
    assert.deepEqual(await balance(userId), { available: 0, deposited: 0 });
    const ledger = await db.select().from(t.transactions).where(eq(t.transactions.userId, userId));
    assert.equal(ledger.length, 0, "no ledger row before an operator approves");

    await assert.rejects(
      cancelInrDepositRequest({ userId, requestId: request.id }, actorFor(userId)).then((ok) => {
        if (!ok) throw new Error("not cancellable");
      }),
      /not cancellable/,
      "a submitted request cannot be cancelled by the customer",
    );
  });

  test("two approvals racing credit exactly once, through the ledger", { skip: isInrImageStorageAvailable() ? "screenshot required when storage is on" : false }, async () => {
    const userId = await makeUser();
    const methodId = await makeMethod();
    const request = await createInrDepositRequest({ userId, amountInr: "1000", methodId }, actorFor(userId));
    await submitInrPayment({ userId, requestId: request.id, utr: "999988887777" }, actorFor(userId));

    const results = await Promise.allSettled([
      approveInrDeposit({ requestId: request.id }, OPERATOR),
      approveInrDeposit({ requestId: request.id }, OPERATOR),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "exactly one approval wins");

    const after = await balance(userId);
    assert.ok(Math.abs(after.available - request.creditUsdt) < 1e-9);
    assert.ok(Math.abs(after.deposited - request.creditUsdt) < 1e-9);

    const ledger = await db
      .select({
        amount: sql<string>`${t.transactions.amount}::text`,
        inr: sql<string>`${t.transactions.inrAmount}::text`,
        reference: t.transactions.reference,
        currency: t.transactions.currency,
      })
      .from(t.transactions)
      .where(eq(t.transactions.userId, userId));
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].reference, request.id);
    assert.equal(Number(ledger[0].inr), 1000, "the ledger keeps the INR paid");
    assert.equal(ledger[0].currency, "USDT", "the balance is USDT, as it always was");

    const [row] = await db
      .select({ status: t.inrDepositRequests.status, ledgerTxId: t.inrDepositRequests.ledgerTxId })
      .from(t.inrDepositRequests)
      .where(eq(t.inrDepositRequests.id, request.id));
    assert.equal(row.status, "credited");
    assert.ok(row.ledgerTxId);

    // A third, later approval is refused and moves nothing.
    await assert.rejects(approveInrDeposit({ requestId: request.id }, OPERATOR), /already been credited/);
    assert.ok(Math.abs((await balance(userId)).available - request.creditUsdt) < 1e-9);

    const audits = await db
      .select()
      .from(t.auditLogs)
      .where(and(eq(t.auditLogs.targetId, request.id), eq(t.auditLogs.action, "deposit_credited")));
    assert.equal(audits.length, 1);
  });

  test("rejection credits nothing, records the reason, and cannot then be approved", { skip: isInrImageStorageAvailable() ? "screenshot required when storage is on" : false }, async () => {
    const userId = await makeUser();
    const methodId = await makeMethod();
    const request = await createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId));
    await submitInrPayment({ userId, requestId: request.id, utr: "111122223333" }, actorFor(userId));

    await assert.rejects(rejectInrDeposit({ requestId: request.id, reason: "  " }, OPERATOR), /reason/);
    await rejectInrDeposit({ requestId: request.id, reason: "No matching payment found." }, OPERATOR);

    const [row] = await db
      .select({ status: t.inrDepositRequests.status, reason: t.inrDepositRequests.rejectionReason })
      .from(t.inrDepositRequests)
      .where(eq(t.inrDepositRequests.id, request.id));
    assert.equal(row.status, "rejected");
    assert.equal(row.reason, "No matching payment found.");
    assert.deepEqual(await balance(userId), { available: 0, deposited: 0 });
    await assert.rejects(approveInrDeposit({ requestId: request.id }, OPERATOR), /Only a deposit with submitted/);
  });

  test("an awaiting request can be cancelled by its owner only, and stays on record", async () => {
    const userId = await makeUser();
    const stranger = await makeUser();
    const methodId = await makeMethod();
    const request = await createInrDepositRequest({ userId, amountInr: "500", methodId }, actorFor(userId));
    assert.equal(await cancelInrDepositRequest({ userId: stranger, requestId: request.id }, actorFor(stranger)), false);
    assert.equal(await cancelInrDepositRequest({ userId, requestId: request.id }, actorFor(userId)), true);
    const [row] = await db
      .select({ status: t.inrDepositRequests.status, cancelledAt: t.inrDepositRequests.cancelledAt })
      .from(t.inrDepositRequests)
      .where(eq(t.inrDepositRequests.id, request.id));
    assert.equal(row.status, "cancelled");
    assert.ok(row.cancelledAt);
  });
});

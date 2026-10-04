import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { config as loadEnv } from "dotenv";
import { and, asc, desc, eq, lte } from "drizzle-orm";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

import { closeAdminDb, closeDb, createAdminDb, isDatabaseConfigured } from "@/db";
import type { Database } from "@/db";
import { decimal } from "@/db/money";
import * as t from "@/db/schema";
import { resolveReferralDepthRates } from "@/lib/referral-rates";

import { createInvestment } from "./services/investments-write.service";
import { releaseCommission } from "./services/referrals-write.service";
import { isRedeemableReferralCode } from "./services/referrals.service";
import { creditWallet } from "./services/wallet.service";
import { newId, type Actor } from "./write";

/**
 * The referral programme, end to end, against the real database.
 *
 * WHAT THIS IS PROTECTING
 * -----------------------
 * The chain the product describes to the user is: someone follows a link, signs
 * up, invests, and the person who introduced them earns commission. Every link
 * of that except the last was implemented and the last one was not, so the
 * screen showed a correct picture of a programme that never moved. These tests
 * exist so it cannot quietly stop moving again.
 *
 * The assertions are on *properties*, never on absolute row counts — a real
 * registration through the sign-in flow must not read as a regression
 * (CLAUDE.md §16.7).
 *
 * Skipped with no database: writes have no fallback, by design.
 */

const skip = isDatabaseConfigured() ? false : "no DATABASE_URL configured";

const OPERATOR: Actor = {
  kind: "agent",
  id: "agt_ref_test",
  name: "Referral Test Operator",
  role: "master_admin",
};

describe("referral commission", { skip }, () => {
  let db: Database;
  let planId: string;
  const createdUsers: string[] = [];

  /**
   * The smallest allocation any test in this file makes.
   *
   * The plan chosen below has to accept it, and `SMALLEST_ALLOCATION` is what
   * says so — rather than the file quietly depending on whichever plan the
   * catalogue happens to list first.
   */
  const SMALLEST_ALLOCATION = 200;

  before(async () => {
    db = createAdminDb();

    /*
     * ORDERED, AND SELECTED BY THE PROPERTY THIS FILE ACTUALLY NEEDS.
     *
     * This used to be `where(status = 'open').limit(1)` with no `ORDER BY`,
     * which means physical row order — and **every allocation anywhere updates
     * the plan row** (`investments-write.service` bumps its totals), which can
     * move it in the heap. Run alone the file passed 9/9; run after enough
     * other files it started returning Balanced Growth (minimum 250) instead
     * of Starter (minimum 50), and the test that allocates 200 failed with
     * *"Balanced Growth has a minimum of 250 USDT."*
     *
     * Exactly the fixture bug M11 fixed in `money-lifecycle.integration.test`,
     * which was left standing here. The rule from CLAUDE.md §16.7: select by,
     * and assert on, the property the test owns — never a fact about the
     * physical table. So this asks for a plan that can accept this file's
     * smallest allocation, lowest minimum first, deterministically.
     */
    const [plan] = await db
      .select({ id: t.plans.id, name: t.plans.name, min: t.plans.minInvestment })
      .from(t.plans)
      .where(
        and(
          eq(t.plans.status, "open"),
          lte(t.plans.minInvestment, SMALLEST_ALLOCATION),
        ),
      )
      .orderBy(asc(t.plans.minInvestment), asc(t.plans.id))
      .limit(1);

    assert.ok(
      plan,
      `the catalogue has an open plan accepting ${SMALLEST_ALLOCATION} USDT`,
    );
    planId = plan.id;
  });

  after(async () => {
    for (const id of createdUsers) {
      // Commission entries and referral rows cascade from the accounts.
      await db.delete(t.users).where(eq(t.users.id, id));
    }
    await db.delete(t.auditLogs).where(eq(t.auditLogs.actorId, OPERATOR.id));
    await closeAdminDb(db);
    await closeDb();
  });

  async function makeUser(vipLevel: "vip1" | "vip2" | "vip3" = "vip1") {
    const id = newId("usr_reftest");
    const suffix = id.slice(-10);
    await db.insert(t.users).values({
      id,
      displayId: `NT-R${suffix}`,
      fullName: `Referral Test ${suffix}`,
      email: `referral-test-${suffix}@example.invalid`,
      phone: "+91 00000 00000",
      registeredAt: new Date(),
      lastActiveAt: new Date(),
      kycStatus: "verified",
      vipLevel,
      referralCode: `RT${suffix}`.toUpperCase(),
      walletAddress: `T${suffix}`,
    });
    await db.insert(t.walletBalances).values({ userId: id });
    createdUsers.push(id);
    return id;
  }

  /** The edge account creation writes. Reproduced here without the auth flow. */
  async function link(referrerId: string, referredId: string) {
    await db.insert(t.referrals).values({
      id: newId("ref_test"),
      referrerUserId: referrerId,
      referredUserId: referredId,
      name: "Referral Test",
      maskedEmail: "r••••t@example.invalid",
      joinedAt: new Date(),
      status: "registered",
      tier: 1,
    });
  }

  async function commissionFor(userId: string) {
    return db
      .select()
      .from(t.commissionEntries)
      .where(eq(t.commissionEntries.beneficiaryUserId, userId))
      .orderBy(desc(t.commissionEntries.createdAt));
  }

  /** The depth rates in force — the same setting the accrual reads. */
  async function depthRates() {
    const [row] = await db
      .select({ referrals: t.platformSettings.referrals })
      .from(t.platformSettings)
      .where(eq(t.platformSettings.id, "default"));
    return resolveReferralDepthRates(row?.referrals?.depthRatesPercent);
  }

  async function fund(userId: string, amount: string) {
    await creditWallet(
      { userId, amount: decimal(amount), description: "Test float", type: "deposit" },
      OPERATOR,
    );
  }

  test("a direct referrer earns the VIP 1 rate whatever their own account level", async () => {
    // An account-level "vip3" referrer: the old model paid them more. Depth
    // decides now, so they earn exactly the VIP 1 rate.
    const referrer = await makeUser("vip3");
    const investor = await makeUser();
    await link(referrer, investor);

    await fund(investor, "1000");
    await createInvestment(
      { userId: investor, planId, amount: decimal("500") },
      OPERATOR,
    );

    const [vip1] = await depthRates();
    const entries = await commissionFor(referrer);
    assert.equal(entries.length, 1, "exactly one commission entry");
    assert.equal(entries[0].tier, 1);
    assert.equal(entries[0].sourceUserId, investor);
    assert.equal(entries[0].amountUsdt, 500 * (vip1 / 100));
    assert.equal(
      entries[0].status,
      "pending",
      "commission accrues pending — release is a separate, scheduled step",
    );
  });

  test("the allocation moves the referrer's standing and never their balance", async () => {
    const referrer = await makeUser("vip1");
    const investor = await makeUser();
    await link(referrer, investor);

    await creditWallet(
      { userId: investor, amount: decimal("1000"), description: "Test float", type: "deposit" },
      OPERATOR,
    );
    await createInvestment(
      { userId: investor, planId, amount: decimal("400") },
      OPERATOR,
    );

    const [account] = await db
      .select()
      .from(t.referralAccounts)
      .where(eq(t.referralAccounts.userId, referrer));

    assert.ok(account, "an aggregate row exists for the referrer");
    assert.equal(account.activeReferrals, 1, "the referral is now active");
    assert.equal(account.teamVolumeUsdt, 400, "team volume follows the allocation");
    assert.ok(
      account.commissionPendingUsdt > 0,
      "the commission is pending, not zero",
    );

    const [edge] = await db
      .select()
      .from(t.referrals)
      .where(eq(t.referrals.referredUserId, investor));
    assert.equal(edge.status, "active", "registered → active on first allocation");
    assert.equal(edge.investedAmount, 400);

    /*
     * The property that matters most in this file.
     *
     * Commission accrues; it is not paid. There is no settlement process
     * (CLAUDE.md §16.5), so crediting here would be paying out on a rule
     * nobody defined. If that ever changes it must change deliberately, and
     * this assertion is what makes it impossible to change by accident.
     */
    const [wallet] = await db
      .select()
      .from(t.walletBalances)
      .where(eq(t.walletBalances.userId, referrer));
    assert.equal(wallet.available, 0, "no money reached the referrer's balance");

    const ledger = await db
      .select()
      .from(t.transactions)
      .where(eq(t.transactions.userId, referrer));
    assert.equal(ledger.length, 0, "and no ledger entry was written for them");
  });

  test("a second allocation adds volume but not a second active referral", async () => {
    const referrer = await makeUser();
    const investor = await makeUser();
    await link(referrer, investor);

    await creditWallet(
      { userId: investor, amount: decimal("2000"), description: "Test float", type: "deposit" },
      OPERATOR,
    );
    await createInvestment({ userId: investor, planId, amount: decimal("300") }, OPERATOR);
    await createInvestment({ userId: investor, planId, amount: decimal("200") }, OPERATOR);

    const [account] = await db
      .select()
      .from(t.referralAccounts)
      .where(eq(t.referralAccounts.userId, referrer));

    assert.equal(
      account.activeReferrals,
      1,
      "one person who invested twice is still one active referral",
    );
    assert.equal(account.teamVolumeUsdt, 500, "both allocations count as volume");
    assert.equal((await commissionFor(referrer)).length, 2, "one entry per allocation");
  });

  test("VIP 1, VIP 2 and VIP 3 are paid by depth, and nothing deeper", async () => {
    // A → B → C → D → investor: D is the direct referrer (VIP 1), C VIP 2,
    // B VIP 3, A is four levels up and earns nothing.
    const a = await makeUser();
    const b = await makeUser();
    const c = await makeUser();
    const d = await makeUser();
    const investor = await makeUser();
    await link(a, b);
    await link(b, c);
    await link(c, d);
    await link(d, investor);

    await fund(investor, "1000");
    await createInvestment({ userId: investor, planId, amount: decimal("600") }, OPERATOR);

    const [vip1, vip2, vip3] = await depthRates();
    for (const [beneficiary, depth, rate] of [
      [d, 1, vip1],
      [c, 2, vip2],
      [b, 3, vip3],
    ] as const) {
      const entries = await commissionFor(beneficiary);
      assert.equal(entries.length, 1, `VIP ${depth} is paid once`);
      assert.equal(entries[0].tier, depth);
      assert.equal(entries[0].sourceUserId, investor);
      assert.equal(entries[0].amountUsdt, 600 * (rate / 100));
    }
    assert.equal((await commissionFor(a)).length, 0, "a fourth level earns nothing");

    // Only the direct edge carries a `referrals` row for this investor.
    const [upperEdge] = await db
      .select()
      .from(t.referrals)
      .where(eq(t.referrals.referredUserId, d));
    assert.equal(upperEdge.investedAmount, 0, "an upper edge is not the investor's");
  });

  test("referral activity never changes an account's level", async () => {
    const referrer = await makeUser("vip1");
    for (let i = 0; i < 3; i += 1) {
      const investor = await makeUser();
      await link(referrer, investor);
      await fund(investor, "1000");
      await createInvestment({ userId: investor, planId, amount: decimal("900") }, OPERATOR);
    }
    const [after] = await db
      .select({ vipLevel: t.users.vipLevel })
      .from(t.users)
      .where(eq(t.users.id, referrer));
    assert.equal(after.vipLevel, "vip1", "no promotion by referral count or volume");
    const entries = await commissionFor(referrer);
    assert.ok(entries.every((entry) => entry.tier === 1), "every direct referral is VIP 1");
  });

  test("changing the rates reaches new allocations only", async () => {
    const referrer = await makeUser();
    const investor = await makeUser();
    await link(referrer, investor);
    await fund(investor, "2000");

    const [settings] = await db
      .select({ referrals: t.platformSettings.referrals })
      .from(t.platformSettings)
      .where(eq(t.platformSettings.id, "default"));
    assert.ok(settings, "platform settings exist");
    const [vip1] = await depthRates();

    await createInvestment({ userId: investor, planId, amount: decimal("500") }, OPERATOR);
    try {
      await db
        .update(t.platformSettings)
        .set({ referrals: { ...settings.referrals, depthRatesPercent: [10, 5, 2] } })
        .where(eq(t.platformSettings.id, "default"));
      await createInvestment({ userId: investor, planId, amount: decimal("500") }, OPERATOR);
    } finally {
      await db
        .update(t.platformSettings)
        .set({ referrals: settings.referrals })
        .where(eq(t.platformSettings.id, "default"));
    }

    const amounts = (await commissionFor(referrer)).map((entry) => entry.amountUsdt).sort();
    assert.deepEqual(amounts, [500 * (vip1 / 100), 50].sort(), "the first entry kept its amount");
  });

  test("releasing a commission credits the wallet exactly once", async () => {
    const referrer = await makeUser();
    const investor = await makeUser();
    await link(referrer, investor);

    await creditWallet(
      { userId: investor, amount: decimal("1000"), description: "Test float", type: "deposit" },
      OPERATOR,
    );
    await createInvestment({ userId: investor, planId, amount: decimal("500") }, OPERATOR);

    const [entry] = await commissionFor(referrer);
    assert.equal(entry.status, "pending");

    const { amount } = await releaseCommission(
      { commissionEntryId: entry.id, note: "Test release" },
      OPERATOR,
    );

    const [wallet] = await db
      .select()
      .from(t.walletBalances)
      .where(eq(t.walletBalances.userId, referrer));
    assert.equal(
      wallet.available,
      Number(amount),
      "the released amount reached the balance",
    );

    // The ledger explains the balance — the property `applyLedgerEntry` exists
    // to guarantee (CLAUDE.md §17.3).
    const ledger = await db
      .select()
      .from(t.transactions)
      .where(eq(t.transactions.userId, referrer));
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].type, "referral");
    assert.equal(ledger[0].reference, entry.id);

    const [account] = await db
      .select()
      .from(t.referralAccounts)
      .where(eq(t.referralAccounts.userId, referrer));
    assert.equal(account.commissionEarnedUsdt, Number(amount));
    assert.equal(account.commissionPendingUsdt, 0);

    // Guarded on the status in the UPDATE's own WHERE, so a second attempt is
    // refused rather than paying twice.
    await assert.rejects(
      () => releaseCommission({ commissionEntryId: entry.id }, OPERATOR),
      /already been paid/,
    );

    const ledgerAfter = await db
      .select()
      .from(t.transactions)
      .where(eq(t.transactions.userId, referrer));
    assert.equal(ledgerAfter.length, 1, "still exactly one payment");
  });

  test("the programme switch in platform settings is honoured", async () => {
    const [row] = await db
      .select({ referrals: t.platformSettings.referrals })
      .from(t.platformSettings)
      .where(eq(t.platformSettings.id, "default"));
    assert.ok(row, "a settings row exists");
    const original = row.referrals;

    const referrer = await makeUser();
    const investor = await makeUser();
    await link(referrer, investor);
    await creditWallet(
      { userId: investor, amount: decimal("1000"), description: "Test float", type: "deposit" },
      OPERATOR,
    );

    try {
      await db
        .update(t.platformSettings)
        .set({ referrals: { ...original, programmeEnabled: false } })
        .where(eq(t.platformSettings.id, "default"));

      await createInvestment(
        { userId: investor, planId, amount: decimal("300") },
        OPERATOR,
      );

      assert.equal(
        (await commissionFor(referrer)).length,
        0,
        "no commission accrues while the programme is switched off",
      );
    } finally {
      // Restored whatever happens: this row is shared platform configuration
      // and a failed assertion must not leave the programme disabled.
      await db
        .update(t.platformSettings)
        .set({ referrals: original })
        .where(eq(t.platformSettings.id, "default"));
    }
  });

  test("an invite code is validated against a real, active account", async () => {
    const referrer = await makeUser();
    const [row] = await db
      .select({ code: t.users.referralCode })
      .from(t.users)
      .where(eq(t.users.id, referrer));

    assert.equal(
      await isRedeemableReferralCode(row.code),
      true,
      "a live code is redeemable",
    );
    assert.equal(
      await isRedeemableReferralCode("NOSUCHCODE"),
      false,
      "a well-formed code naming nobody is refused — it used to be stored and " +
        "then silently dropped at account creation",
    );

    /*
     * A blocked referrer cannot accrue a team.
     *
     * They are shut out of the product, so an attribution made to them is a
     * commission relationship nobody can act on.
     */
    await db
      .update(t.users)
      .set({ status: "blocked" })
      .where(eq(t.users.id, referrer));
    assert.equal(await isRedeemableReferralCode(row.code), false);
  });

  test("an allocation by an unreferred account pays nobody", async () => {
    const investor = await makeUser();
    await creditWallet(
      { userId: investor, amount: decimal("1000"), description: "Test float", type: "deposit" },
      OPERATOR,
    );
    await createInvestment({ userId: investor, planId, amount: decimal("250") }, OPERATOR);

    const entries = await db
      .select()
      .from(t.commissionEntries)
      .where(eq(t.commissionEntries.sourceUserId, investor));
    assert.equal(entries.length, 0);
  });
});

import "server-only";

import { randomBytes } from "node:crypto";

import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { decimal, divideByRate, numericValue } from "@/db/money";
import * as t from "@/db/schema";
import type { InrMethodSnapshot } from "@/db/schema";
import {
  normaliseInrPaymentMethod,
  methodNeedsQr,
  parseInrAmount,
  parseUtr,
  type InrDepositStatus,
  type InrPaymentMethodInput,
  type InrPaymentMethodType,
} from "@/lib/deposit-options";
import type { AdminListQuery, AdminListPage } from "@/types/admin";

import { fromDatabase } from "../database";
import { likePattern, pageTotal, readPage } from "../repositories/paginate";
import { applyLedgerEntry, ensureWallet } from "../repositories/wallet.repository";
import {
  isInrImageStorageAvailable,
  isInrQrKey,
  isOwnInrScreenshotKey,
  verifyInrImage,
} from "../storage/inr-deposit-store";
import { mutate, newId, withReason, type Actor } from "../write";
import { getDepositOptionsFresh, getPlatformFinanceFresh } from "./catalogue.service";
import { notifyUser } from "./notify";

/**
 * INR deposits, reviewed by a person (CLAUDE.md §31).
 *
 * WHAT MOVES MONEY: ONE FUNCTION
 * ------------------------------
 * A customer creating a request, choosing a method, typing a UTR or uploading
 * a screenshot moves nothing. `approveInrDeposit` — an operator holding
 * `manage` over `deposits` — is the only path to the wallet, and it:
 *
 *   - credits the `credit_usdt` stored on the request when it was quoted,
 *     never a figure from the browser or from today's rate;
 *   - goes through `applyLedgerEntry`, the one place a balance changes;
 *   - asserts `status = 'pending_verification'` in its own UPDATE, inside the
 *     same transaction as the ledger entry, so a double click or two operators
 *     credit once and the loser's ledger entry rolls back with it.
 */

export class InrDepositError extends Error {
  constructor(message: string) {
    super(message);
    // An allowlisted name (`@/server/errors`), so these sentences may be shown.
    this.name = "DepositError";
  }
}

/* -------------------------------------------------------------------------- */
/* Views                                                                       */
/* -------------------------------------------------------------------------- */

/** A payment method as a customer may see it. The QR is a flag, not a key. */
export interface InrPaymentMethodView {
  id: string;
  label: string;
  type: InrPaymentMethodType;
  upiId: string | null;
  hasQr: boolean;
  accountHolderName: string | null;
  bankName: string | null;
  accountNumber: string | null;
  ifsc: string | null;
  branch: string | null;
  instructions: string | null;
}

export interface AdminInrPaymentMethod extends InrPaymentMethodView {
  enabled: boolean;
  createdAt: string;
  createdByName: string;
  updatedAt: string;
  updatedByName: string;
}

export interface InrDepositRequestView {
  id: string;
  amountInr: number;
  rate: number;
  creditUsdt: number;
  status: InrDepositStatus;
  /** What the customer was shown when they made the request. */
  method: Omit<InrPaymentMethodView, "id">;
  utr: string | null;
  hasScreenshot: boolean;
  submittedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface AdminInrDeposit extends InrDepositRequestView {
  userId: string;
  userName: string;
  userDisplayId: string;
  reviewedByName: string | null;
  /** Other requests quoting the same UTR — a reason to look twice. */
  duplicateUtrCount: number;
}

export interface AdminInrDepositsSummary {
  pendingCount: number;
  pendingInr: number;
  creditedInr: number;
}

type RequestRow = typeof t.inrDepositRequests.$inferSelect;
type MethodRow = typeof t.inrPaymentMethods.$inferSelect;

function methodView(row: MethodRow): InrPaymentMethodView {
  return {
    id: row.id,
    label: row.label,
    type: row.type,
    upiId: row.upiId,
    hasQr: Boolean(row.qrStorageKey),
    accountHolderName: row.accountHolderName,
    bankName: row.bankName,
    accountNumber: row.accountNumber,
    ifsc: row.ifsc,
    branch: row.branch,
    instructions: row.instructions,
  };
}

function snapshotView(snapshot: InrMethodSnapshot): Omit<InrPaymentMethodView, "id"> {
  const { qrStorageKey, ...rest } = snapshot;
  return { ...rest, hasQr: Boolean(qrStorageKey) };
}

function requestView(row: RequestRow): InrDepositRequestView {
  return {
    id: row.id,
    amountInr: row.amountInr,
    rate: row.rate,
    creditUsdt: row.creditUsdt,
    status: row.status,
    method: snapshotView(row.methodSnapshot),
    utr: row.utr,
    hasScreenshot: Boolean(row.screenshotKey),
    submittedAt: row.submittedAt?.toISOString() ?? null,
    rejectionReason: row.rejectionReason,
    createdAt: row.createdAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}

/** `INR-` + 8 characters of Crockford base32, the shape of `DEP-…` ids. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newInrDepositRequestId(): string {
  let out = "";
  for (const byte of randomBytes(8)) out += ALPHABET[byte % 32];
  return `INR-${out}`;
}

const formatRupees = (value: number | string) =>
  `₹${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* -------------------------------------------------------------------------- */
/* Customer reads                                                              */
/* -------------------------------------------------------------------------- */

/** The methods a customer may pay with now, in the operator's order. */
export async function listEnabledInrPaymentMethods(): Promise<InrPaymentMethodView[]> {
  return fromDatabase(
    async (db) => {
      const rows = await db
        .select()
        .from(t.inrPaymentMethods)
        .where(eq(t.inrPaymentMethods.enabled, true))
        .orderBy(asc(t.inrPaymentMethods.sortOrder), asc(t.inrPaymentMethods.createdAt));
      // A QR method whose image is missing cannot be paid; never offer it.
      return rows.filter((row) => !methodNeedsQr(row.type) || row.qrStorageKey).map(methodView);
    },
    () => [],
  );
}

/** The caller's own recent INR requests, newest first. */
export async function listOwnInrDepositRequests(
  userId: string,
  limit = 5,
): Promise<InrDepositRequestView[]> {
  return fromDatabase(
    async (db) => {
      const rows = await db
        .select()
        .from(t.inrDepositRequests)
        .where(eq(t.inrDepositRequests.userId, userId))
        .orderBy(desc(t.inrDepositRequests.createdAt))
        .limit(limit);
      return rows.map(requestView);
    },
    () => [],
  );
}

export async function getOwnInrDepositRequest(
  userId: string,
  requestId: string,
): Promise<InrDepositRequestView | null> {
  return fromDatabase(
    async (db) => {
      const [row] = await db
        .select()
        .from(t.inrDepositRequests)
        .where(and(eq(t.inrDepositRequests.id, requestId), eq(t.inrDepositRequests.userId, userId)))
        .limit(1);
      return row ? requestView(row) : null;
    },
    () => null,
  );
}

/** The QR key on the caller's OWN request — ownership is in the WHERE. */
export async function findOwnInrRequestQrKey(
  userId: string,
  requestId: string,
): Promise<string | null> {
  return fromDatabase(
    async (db) => {
      const [row] = await db
        .select({ key: sql<string | null>`${t.inrDepositRequests.methodSnapshot}->>'qrStorageKey'` })
        .from(t.inrDepositRequests)
        .where(and(eq(t.inrDepositRequests.id, requestId), eq(t.inrDepositRequests.userId, userId)))
        .limit(1);
      return isInrQrKey(row?.key) ? row.key : null;
    },
    () => null,
  );
}

/* -------------------------------------------------------------------------- */
/* Customer writes                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Starts an INR deposit against an enabled method.
 *
 * Refused unless INR deposits are on (read fresh, not from the display cache)
 * and the method is enabled. The amount is the customer's; the rate is the
 * administrator's deposit rate at this instant, and the USDT it will credit is
 * computed here and stored — the browser sends neither. Any request already
 * waiting for payment is cancelled in the same transaction, so a customer has
 * at most one (`inr_deposit_requests_one_awaiting_per_user_key`).
 */
export async function createInrDepositRequest(
  input: { userId: string; amountInr: string; methodId: string },
  actor: Actor,
): Promise<InrDepositRequestView> {
  const amount = parseInrAmount(input.amountInr);
  if (!amount) throw new InrDepositError("Enter an amount between ₹1 and ₹10,00,000.");

  const [options, finance] = await Promise.all([getDepositOptionsFresh(), getPlatformFinanceFresh()]);
  if (!options.inrEnabled) throw new InrDepositError("INR deposits are not available right now.");

  const rate = decimal(finance.depositRate.toFixed(6));
  const credit = divideByRate(decimal(amount), rate, 6);
  if (Number(credit) <= 0) throw new InrDepositError("That amount is too small to deposit.");

  return mutate(actor, async ({ tx, now }) => {
    const [method] = await tx
      .select()
      .from(t.inrPaymentMethods)
      .where(and(eq(t.inrPaymentMethods.id, input.methodId), eq(t.inrPaymentMethods.enabled, true)))
      .limit(1);
    if (!method || (methodNeedsQr(method.type) && !method.qrStorageKey)) {
      throw new InrDepositError("That payment method is not available. Choose another.");
    }

    await tx
      .update(t.inrDepositRequests)
      .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
      .where(
        and(
          eq(t.inrDepositRequests.userId, input.userId),
          eq(t.inrDepositRequests.status, "awaiting_payment"),
        ),
      );

    const snapshot: InrMethodSnapshot = {
      label: method.label,
      type: method.type,
      upiId: method.upiId,
      qrStorageKey: method.qrStorageKey,
      accountHolderName: method.accountHolderName,
      bankName: method.bankName,
      accountNumber: method.accountNumber,
      ifsc: method.ifsc,
      branch: method.branch,
      instructions: method.instructions,
    };

    const [row] = await tx
      .insert(t.inrDepositRequests)
      .values({
        id: newInrDepositRequestId(),
        userId: input.userId,
        amountInr: numericValue(decimal(amount)),
        rate: numericValue(rate),
        creditUsdt: numericValue(credit),
        paymentMethodId: method.id,
        methodSnapshot: snapshot,
        status: "awaiting_payment",
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return requestView(row);
  });
}

/**
 * The customer leaving (and confirming they want to cancel). Only a request
 * still waiting for payment, with nothing submitted, can be cancelled; the
 * row stays, as `cancelled`.
 */
export async function cancelInrDepositRequest(
  input: { userId: string; requestId: string },
  actor: Actor,
): Promise<boolean> {
  return mutate(actor, async ({ tx, now }) => {
    const updated = await tx
      .update(t.inrDepositRequests)
      .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
      .where(
        and(
          eq(t.inrDepositRequests.id, input.requestId),
          eq(t.inrDepositRequests.userId, input.userId),
          eq(t.inrDepositRequests.status, "awaiting_payment"),
        ),
      )
      .returning({ id: t.inrDepositRequests.id });
    return updated.length > 0;
  });
}

/**
 * "I have made the payment": the UTR and the screenshot, recorded as a claim
 * for an operator to check. Moves the request to `pending_verification` and
 * credits NOTHING.
 *
 * Allowed while INR deposits are switched off: the customer may already have
 * paid, and turning the setting off must not strand their money.
 *
 * The screenshot is required whenever image storage is configured. A key is
 * accepted only inside the caller's own prefix and only once S3 confirms an
 * image of acceptable size and type landed there (`verifyInrImage`).
 */
export async function submitInrPayment(
  input: { userId: string; requestId: string; utr: string; screenshotKey?: string | null },
  actor: Actor,
): Promise<InrDepositRequestView> {
  const utr = parseUtr(input.utr);
  if (!utr) {
    throw new InrDepositError(
      "Enter the UTR / transaction reference: 6–30 letters and digits, as shown in your payment app.",
    );
  }

  let screenshot: { key: string; contentType: string; byteSize: number } | null = null;
  if (input.screenshotKey) {
    if (!isOwnInrScreenshotKey(input.screenshotKey, input.userId)) {
      throw new InrDepositError("That screenshot could not be used. Upload it again.");
    }
    const verified = await verifyInrImage(input.screenshotKey);
    screenshot = { key: input.screenshotKey, ...verified };
  } else if (isInrImageStorageAvailable()) {
    throw new InrDepositError("Add a screenshot of your payment.");
  }

  return mutate(actor, async ({ tx, now }) => {
    const [row] = await tx
      .update(t.inrDepositRequests)
      .set({
        status: "pending_verification",
        utr,
        screenshotKey: screenshot?.key ?? null,
        screenshotContentType: screenshot?.contentType ?? null,
        screenshotBytes: screenshot?.byteSize ?? null,
        submittedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(t.inrDepositRequests.id, input.requestId),
          eq(t.inrDepositRequests.userId, input.userId),
          eq(t.inrDepositRequests.status, "awaiting_payment"),
        ),
      )
      .returning();
    if (row) return requestView(row);

    const [current] = await tx
      .select({ status: t.inrDepositRequests.status })
      .from(t.inrDepositRequests)
      .where(
        and(
          eq(t.inrDepositRequests.id, input.requestId),
          eq(t.inrDepositRequests.userId, input.userId),
        ),
      )
      .limit(1);
    if (!current) throw new InrDepositError("That deposit request was not found.");
    if (current.status === "pending_verification") {
      throw new InrDepositError("Payment details were already submitted for this request.");
    }
    throw new InrDepositError("This request is closed. Start a new deposit.");
  });
}

/* -------------------------------------------------------------------------- */
/* Operator decisions                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Credits an INR deposit an operator has checked against the bank statement.
 * See the note at the top of this file — this is the one place INR becomes
 * money in a wallet.
 */
export async function approveInrDeposit(
  input: { requestId: string; note?: string },
  actor: Actor,
): Promise<{ creditUsdt: string; userId: string }> {
  return mutate(actor, async ({ tx, now, audit }) => {
    const [request] = await tx
      .select({
        id: t.inrDepositRequests.id,
        userId: t.inrDepositRequests.userId,
        status: t.inrDepositRequests.status,
        utr: t.inrDepositRequests.utr,
        amountInr: sql<string>`${t.inrDepositRequests.amountInr}::text`,
        rate: sql<string>`${t.inrDepositRequests.rate}::text`,
        creditUsdt: sql<string>`${t.inrDepositRequests.creditUsdt}::text`,
        methodLabel: sql<string>`${t.inrDepositRequests.methodSnapshot}->>'label'`,
      })
      .from(t.inrDepositRequests)
      .where(eq(t.inrDepositRequests.id, input.requestId))
      .limit(1)
      .for("update");
    if (!request) throw new InrDepositError("That INR deposit was not found.");
    if (request.status === "credited") throw new InrDepositError("That deposit has already been credited.");
    if (request.status !== "pending_verification") {
      throw new InrDepositError(
        "Only a deposit with submitted payment details can be approved.",
      );
    }

    const [user] = await tx
      .select({ name: t.users.fullName, displayId: t.users.displayId })
      .from(t.users)
      .where(eq(t.users.id, request.userId))
      .limit(1);
    if (!user) throw new InrDepositError("The customer account no longer exists.");

    const credit = decimal(request.creditUsdt);
    await ensureWallet(tx, request.userId);
    const ledgerTxId = await applyLedgerEntry(tx, {
      userId: request.userId,
      type: "deposit",
      amount: credit,
      description: "INR deposit",
      reference: request.id,
      inrAmount: decimal(request.amountInr),
      occurredAt: now,
      buckets: { totalDeposited: credit },
    });

    const updated = await tx
      .update(t.inrDepositRequests)
      .set({
        status: "credited",
        ledgerTxId,
        reviewedAt: now,
        reviewedById: actor.id,
        reviewedByName: actor.name,
        updatedAt: now,
      })
      // The status, re-asserted: a concurrent approval that got here first
      // leaves nothing to match, and this ledger entry rolls back with it.
      .where(
        and(
          eq(t.inrDepositRequests.id, request.id),
          eq(t.inrDepositRequests.status, "pending_verification"),
        ),
      )
      .returning({ id: t.inrDepositRequests.id });
    if (updated.length === 0) throw new InrDepositError("That deposit was decided by someone else just now.");

    await notifyUser(tx, {
      userId: request.userId,
      category: "deposit",
      title: "Deposit credited",
      body: `Your INR deposit of ${formatRupees(request.amountInr)} was verified and added to your wallet.`,
      now,
    });

    audit({
      action: "deposit_credited",
      target: { type: "deposit", id: request.id, label: `${formatRupees(request.amountInr)} · ${request.id}` },
      details: withReason(
        `Approved INR deposit from ${user.name} (${user.displayId}): ${formatRupees(request.amountInr)} ` +
          `via ${request.methodLabel}, UTR ${request.utr ?? "—"}, at ₹${Number(request.rate).toFixed(2)} per USDT; ` +
          `credited ${credit} USDT. Ledger entry ${ledgerTxId}.`,
        input.note,
      ),
    });

    return { creditUsdt: credit, userId: request.userId };
  });
}

/** Closes an INR deposit without crediting anything; the reason is shown to the customer. */
export async function rejectInrDeposit(
  input: { requestId: string; reason: string },
  actor: Actor,
): Promise<{ userId: string }> {
  const reason = input.reason?.trim();
  if (!reason) throw new InrDepositError("A reason is required to reject a deposit.");
  if (reason.length > 300) throw new InrDepositError("Keep the reason to 300 characters.");

  return mutate(actor, async ({ tx, now, audit }) => {
    const [row] = await tx
      .update(t.inrDepositRequests)
      .set({
        status: "rejected",
        rejectionReason: reason,
        reviewedAt: now,
        reviewedById: actor.id,
        reviewedByName: actor.name,
        updatedAt: now,
      })
      .where(
        and(
          eq(t.inrDepositRequests.id, input.requestId),
          inArray(t.inrDepositRequests.status, ["pending_verification", "awaiting_payment"]),
        ),
      )
      .returning({
        id: t.inrDepositRequests.id,
        userId: t.inrDepositRequests.userId,
        amountInr: sql<string>`${t.inrDepositRequests.amountInr}::text`,
      });
    if (!row) throw new InrDepositError("That deposit is no longer open, so it cannot be rejected.");

    await notifyUser(tx, {
      userId: row.userId,
      category: "deposit",
      title: "Deposit not credited",
      body: `Your INR deposit of ${formatRupees(row.amountInr)} was reviewed and not credited. Reason: ${reason}`,
      now,
    });

    audit({
      action: "deposit_failed",
      target: { type: "deposit", id: row.id, label: `${formatRupees(row.amountInr)} · ${row.id}` },
      details: withReason("INR deposit rejected. No funds were credited.", reason),
    });
    return { userId: row.userId };
  });
}

/** The screenshot key for a reviewer, after the caller's permission check. */
export async function findInrScreenshotKey(requestId: string): Promise<string | null> {
  return fromDatabase(
    async (db) => {
      const [row] = await db
        .select({ key: t.inrDepositRequests.screenshotKey, userId: t.inrDepositRequests.userId })
        .from(t.inrDepositRequests)
        .where(eq(t.inrDepositRequests.id, requestId))
        .limit(1);
      return row && isOwnInrScreenshotKey(row.key, row.userId) ? row.key : null;
    },
    () => null,
  );
}

/* -------------------------------------------------------------------------- */
/* Operator review queue                                                       */
/* -------------------------------------------------------------------------- */

function searchCondition(search: string) {
  if (!search) return undefined;
  const pattern = likePattern(search);
  return or(
    ilike(t.inrDepositRequests.id, pattern),
    ilike(t.inrDepositRequests.utr, pattern),
    ilike(t.users.fullName, pattern),
    ilike(t.users.email, pattern),
    ilike(t.users.displayId, pattern),
  );
}

const SORTS = {
  // Oldest waiting first is what a queue wants; "recent" is the default view.
  recent: () => desc(t.inrDepositRequests.createdAt),
  oldest: () => asc(t.inrDepositRequests.createdAt),
  amount: () => desc(t.inrDepositRequests.amountInr),
} as const;

async function pageRequests(db: Database, query: AdminListQuery) {
  const where = and(
    query.status === "all"
      ? undefined
      : eq(t.inrDepositRequests.status, query.status as InrDepositStatus),
    searchCondition(query.search),
  );
  return readPage(query, async (page) => {
    const rows = await db
      .select({
        request: t.inrDepositRequests,
        userName: t.users.fullName,
        userDisplayId: t.users.displayId,
        duplicates: sql<number>`(
          select count(*)::int from ${t.inrDepositRequests} as other
          where other.utr = ${t.inrDepositRequests.utr} and other.id <> ${t.inrDepositRequests.id}
        )`,
        total: pageTotal,
      })
      .from(t.inrDepositRequests)
      .innerJoin(t.users, eq(t.users.id, t.inrDepositRequests.userId))
      .where(where)
      .orderBy(SORTS[(query.sort as keyof typeof SORTS) in SORTS ? (query.sort as keyof typeof SORTS) : "recent"]())
      .limit(query.pageSize)
      .offset((page - 1) * query.pageSize);
    return {
      rows: rows.map(
        ({ request, userName, userDisplayId, duplicates }): AdminInrDeposit => ({
          ...requestView(request),
          userId: request.userId,
          userName,
          userDisplayId,
          reviewedByName: request.reviewedByName,
          duplicateUtrCount: request.utr ? Number(duplicates ?? 0) : 0,
        }),
      ),
      total: Number(rows[0]?.total ?? 0),
    };
  });
}

export async function getAdminInrDepositsPage(
  query: AdminListQuery,
): Promise<AdminListPage<AdminInrDeposit> & { summary: AdminInrDepositsSummary }> {
  return fromDatabase(
    async (db) => {
      const [result, counts, [summary]] = await Promise.all([
        pageRequests(db, query),
        db
          .select({ status: t.inrDepositRequests.status, count: sql<number>`count(*)::int` })
          .from(t.inrDepositRequests)
          .innerJoin(t.users, eq(t.users.id, t.inrDepositRequests.userId))
          .where(searchCondition(query.search))
          .groupBy(t.inrDepositRequests.status),
        // Queue-wide figures from SQL, never a reduce over the ten on screen.
        db
          .select({
            pendingCount: sql<number>`count(*) filter (where ${t.inrDepositRequests.status} = 'pending_verification')::int`,
            pendingInr: sql<string>`coalesce(sum(${t.inrDepositRequests.amountInr}) filter (where ${t.inrDepositRequests.status} = 'pending_verification'), 0)::text`,
            creditedInr: sql<string>`coalesce(sum(${t.inrDepositRequests.amountInr}) filter (where ${t.inrDepositRequests.status} = 'credited'), 0)::text`,
          })
          .from(t.inrDepositRequests),
      ]);
      const statusCounts: Record<string, number> = { all: 0 };
      for (const row of counts) {
        statusCounts[row.status] = Number(row.count);
        statusCounts.all += Number(row.count);
      }
      return {
        result,
        statusCounts,
        summary: {
          pendingCount: Number(summary?.pendingCount ?? 0),
          pendingInr: Number(summary?.pendingInr ?? 0),
          creditedInr: Number(summary?.creditedInr ?? 0),
        },
      };
    },
    () => ({
      result: { rows: [], total: 0, page: 1, pageSize: query.pageSize, pageCount: 1 },
      statusCounts: { all: 0 },
      summary: { pendingCount: 0, pendingInr: 0, creditedInr: 0 },
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Payment methods (operator)                                                  */
/* -------------------------------------------------------------------------- */

export async function listInrPaymentMethodsForAdmin(): Promise<AdminInrPaymentMethod[]> {
  return fromDatabase(
    async (db) => {
      const rows = await db
        .select()
        .from(t.inrPaymentMethods)
        .orderBy(asc(t.inrPaymentMethods.sortOrder), asc(t.inrPaymentMethods.createdAt));
      return rows.map((row) => ({
        ...methodView(row),
        enabled: row.enabled,
        createdAt: row.createdAt.toISOString(),
        createdByName: row.createdByName,
        updatedAt: row.updatedAt.toISOString(),
        updatedByName: row.updatedByName,
      }));
    },
    () => [],
  );
}

export async function findInrMethodQrKey(methodId: string): Promise<string | null> {
  return fromDatabase(
    async (db) => {
      const [row] = await db
        .select({ key: t.inrPaymentMethods.qrStorageKey })
        .from(t.inrPaymentMethods)
        .where(eq(t.inrPaymentMethods.id, methodId))
        .limit(1);
      return isInrQrKey(row?.key) ? row.key : null;
    },
    () => null,
  );
}

/**
 * Creates (no `id`) or edits a payment method. `qrKey` is a freshly uploaded
 * QR; omitted on an edit, the existing image is kept. Validated by
 * `normaliseInrPaymentMethod`; a QR type cannot be saved without an image.
 * Editing never changes a request already made — those hold a snapshot.
 */
export async function saveInrPaymentMethod(
  input: { id?: string | null; method: InrPaymentMethodInput; qrKey?: string | null; enabled?: boolean },
  actor: Actor,
): Promise<{ id: string }> {
  const normalised = normaliseInrPaymentMethod(input.method);
  if (!normalised.ok) throw new InrDepositError(normalised.message);
  const method = normalised.value;

  if (input.qrKey) {
    if (!isInrQrKey(input.qrKey)) throw new InrDepositError("That QR image could not be used. Upload it again.");
    await verifyInrImage(input.qrKey);
  }

  return mutate(actor, async ({ tx, now, audit }) => {
    let existing: MethodRow | undefined;
    if (input.id) {
      [existing] = await tx
        .select()
        .from(t.inrPaymentMethods)
        .where(eq(t.inrPaymentMethods.id, input.id))
        .limit(1)
        .for("update");
      if (!existing) throw new InrDepositError("That payment method was not found.");
    }

    const qrStorageKey = methodNeedsQr(method.type)
      ? (input.qrKey ?? existing?.qrStorageKey ?? null)
      : null;
    if (methodNeedsQr(method.type) && !qrStorageKey) {
      throw new InrDepositError("Upload the QR code image for this method.");
    }

    const values = { ...method, qrStorageKey, updatedAt: now, updatedById: actor.id, updatedByName: actor.name };

    if (existing) {
      await tx.update(t.inrPaymentMethods).set(values).where(eq(t.inrPaymentMethods.id, existing.id));
      audit({
        action: "settings_updated",
        target: { type: "settings", id: existing.id, label: `INR payment method · ${method.label}` },
        details: `Edited INR payment method "${method.label}" (${method.type}).`,
      });
      return { id: existing.id };
    }

    const id = newId("inrpm", now);
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${t.inrPaymentMethods.sortOrder}), 0)::int + 1` })
      .from(t.inrPaymentMethods);
    await tx.insert(t.inrPaymentMethods).values({
      id,
      ...values,
      enabled: input.enabled ?? true,
      sortOrder: next,
      createdAt: now,
      createdById: actor.id,
      createdByName: actor.name,
    });
    audit({
      action: "settings_updated",
      target: { type: "settings", id, label: `INR payment method · ${method.label}` },
      details: `Added INR payment method "${method.label}" (${method.type}).`,
    });
    return { id };
  });
}

export async function setInrPaymentMethodEnabled(
  input: { id: string; enabled: boolean },
  actor: Actor,
): Promise<void> {
  await mutate(actor, async ({ tx, now, audit }) => {
    const [row] = await tx
      .update(t.inrPaymentMethods)
      .set({ enabled: input.enabled, updatedAt: now, updatedById: actor.id, updatedByName: actor.name })
      .where(eq(t.inrPaymentMethods.id, input.id))
      .returning({ id: t.inrPaymentMethods.id, label: t.inrPaymentMethods.label });
    if (!row) throw new InrDepositError("That payment method was not found.");
    audit({
      action: "settings_updated",
      target: { type: "settings", id: row.id, label: `INR payment method · ${row.label}` },
      details: `${input.enabled ? "Enabled" : "Disabled"} INR payment method "${row.label}".`,
    });
  });
}

import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

import { inr, rate, ts, usdt } from "./columns";
import { transactions } from "./ledger";
import { users } from "./users";

/**
 * INR deposits: a customer pays the business by UPI or bank transfer, submits
 * the payment reference (UTR) and a screenshot, and an operator credits the
 * wallet after checking the money actually arrived. Nothing here is verified
 * automatically — there is no payment gateway — so every credit is an operator
 * decision, made once, through the ledger.
 *
 * THE WALLET STAYS ONE USDT BALANCE
 * ---------------------------------
 * An INR deposit is converted at the administrator's USDT deposit rate
 * (`platform_settings.currency.displayRate`), quoted when the request is
 * created and stored on the row with the exact USDT it will credit. Approval
 * credits that stored figure and nothing else, so a rate change after the
 * customer was quoted never changes what they get — the same rule withdrawals
 * follow with their payout rate. The ledger row carries the INR paid
 * (`transactions.inr_amount`), so the history keeps both sides.
 */

/* Kept as text with CHECKs rather than Postgres enums: the vocabularies are
 * this feature's own, and a CHECK changes without an `ALTER TYPE`. They match
 * `INR_PAYMENT_METHOD_TYPES` / `INR_DEPOSIT_STATUSES` in `@/lib/deposit-options`. */
type MethodType = "qr" | "upi" | "upi_qr" | "bank";
type RequestStatus =
  | "awaiting_payment"
  | "pending_verification"
  | "credited"
  | "rejected"
  | "cancelled";

/** What a customer was shown, copied onto their request when it was made. */
export interface InrMethodSnapshot {
  label: string;
  type: MethodType;
  upiId: string | null;
  qrStorageKey: string | null;
  accountHolderName: string | null;
  bankName: string | null;
  accountNumber: string | null;
  ifsc: string | null;
  branch: string | null;
  instructions: string | null;
}

/**
 * Where customers may send INR, configured by an operator with `manage` over
 * `deposits`. Never deleted — disabled — because requests name the method they
 * were made against.
 *
 * The account number is stored whole, unlike customers' own bank accounts
 * (`bank_accounts` keeps only a mask): this is the BUSINESS's receiving account,
 * published to every customer who deposits, and a masked number cannot be paid.
 */
export const inrPaymentMethods = pgTable(
  "inr_payment_methods",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    type: text("type").$type<MethodType>().notNull(),
    upiId: text("upi_id"),
    /** Private S3 key (`inr-qr/{uuid}`); shown through `/api/inr-qr`. */
    qrStorageKey: text("qr_storage_key"),
    accountHolderName: text("account_holder_name"),
    bankName: text("bank_name"),
    accountNumber: text("account_number"),
    ifsc: text("ifsc"),
    branch: text("branch"),
    instructions: text("instructions"),
    enabled: boolean("enabled").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: ts("created_at").notNull(),
    createdById: text("created_by_id").notNull(),
    createdByName: text("created_by_name").notNull(),
    updatedAt: ts("updated_at").notNull(),
    updatedById: text("updated_by_id").notNull(),
    updatedByName: text("updated_by_name").notNull(),
  },
  (table) => [
    index("inr_payment_methods_enabled_idx").on(table.enabled, table.sortOrder),
    check("inr_payment_methods_type_known", sql`${table.type} in ('qr', 'upi', 'upi_qr', 'bank')`),
  ],
);

/**
 * One customer's INR deposit, from "I want to pay ₹500" to an operator's
 * decision. `id` is the customer-facing reference, `INR-XXXXXXXX`.
 *
 * awaiting_payment ──(customer submits UTR + screenshot)──▶ pending_verification
 *        │                                                    │          │
 *   (cancelled by the customer, or replaced)        (operator approves) (rejects)
 *        ▼                                                    ▼          ▼
 *    cancelled                                            credited   rejected
 *
 * A UTR or a screenshot is a CLAIM. Only `approveInrDeposit` moves money, and
 * it asserts `status = 'pending_verification'` in its own UPDATE, so two
 * approvals — a double click, two operators — credit once.
 */
export const inrDepositRequests = pgTable(
  "inr_deposit_requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    amountInr: inr("amount_inr").notNull(),
    /** INR per USDT, quoted when the request was made. */
    rate: rate("rate").notNull(),
    /** `amount_inr ÷ rate`, truncated to 6 decimals — what approval credits. */
    creditUsdt: usdt("credit_usdt").notNull(),

    /** The method chosen. A breadcrumb, not the record — see the snapshot. */
    paymentMethodId: text("payment_method_id"),
    /**
     * The details the customer was shown, copied — an operator editing or
     * disabling the method must not change where a quoted request said to pay.
     */
    methodSnapshot: jsonb("method_snapshot").$type<InrMethodSnapshot>().notNull(),

    status: text("status").$type<RequestStatus>().notNull().default("awaiting_payment"),

    /** The customer's payment reference. A claim, not proof. Not unique: two
     *  customers quoting one UTR is exactly what a reviewer must see. */
    utr: text("utr"),
    /** Private S3 key (`inr-deposits/{userId}/{uuid}`), verified on submission. */
    screenshotKey: text("screenshot_key"),
    screenshotContentType: text("screenshot_content_type"),
    screenshotBytes: integer("screenshot_bytes"),
    submittedAt: ts("submitted_at"),

    reviewedAt: ts("reviewed_at"),
    reviewedById: text("reviewed_by_id"),
    reviewedByName: text("reviewed_by_name"),
    /** Shown to the customer. */
    rejectionReason: text("rejection_reason"),
    /** The ledger entry that credited the wallet — set exactly once. */
    ledgerTxId: text("ledger_tx_id").references(() => transactions.id, { onDelete: "restrict" }),

    cancelledAt: ts("cancelled_at"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (table) => [
    index("inr_deposit_requests_user_idx").on(table.userId, table.createdAt),
    index("inr_deposit_requests_status_idx").on(table.status, table.createdAt),
    index("inr_deposit_requests_utr_idx").on(table.utr),
    /* One request per customer is waiting for payment; making a new one
     * cancels the old one in the same transaction. */
    uniqueIndex("inr_deposit_requests_one_awaiting_per_user_key")
      .on(table.userId)
      .where(sql`${table.status} = 'awaiting_payment'`),
    /* A ledger entry credits one request at most. */
    uniqueIndex("inr_deposit_requests_ledger_tx_key")
      .on(table.ledgerTxId)
      .where(sql`${table.ledgerTxId} is not null`),
    check(
      "inr_deposit_requests_status_known",
      sql`${table.status} in ('awaiting_payment', 'pending_verification', 'credited', 'rejected', 'cancelled')`,
    ),
    check("inr_deposit_requests_amount_positive", sql`${table.amountInr} > 0`),
    check("inr_deposit_requests_rate_positive", sql`${table.rate} > 0`),
    /* Credited ⇔ a ledger entry exists. */
    check(
      "inr_deposit_requests_credit_has_ledger",
      sql`(${table.status} = 'credited') = (${table.ledgerTxId} is not null)`,
    ),
  ],
);

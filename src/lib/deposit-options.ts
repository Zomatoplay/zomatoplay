/**
 * Which deposit currencies customers may use, the INR amount presets, and the
 * rules every INR deposit input is held to.
 *
 * Pure and dependency-free, so the CRM form, the customer screen, the server
 * actions and the tests share one definition (the same shape as
 * `@/lib/platform-finance`). Stored in `platform_settings.deposits.options`;
 * anything missing or unusable there resolves to the launch defaults below —
 * USDT on, INR off — so deploying this changes nothing about how money comes in
 * until an operator turns INR on.
 */

export interface InrAmountPreset {
  /** Whole rupees. */
  amount: number;
  /** Shown to customers when true; kept but hidden when false. */
  visible: boolean;
}

export interface DepositOptions {
  usdtEnabled: boolean;
  inrEnabled: boolean;
  inrPresets: InrAmountPreset[];
}

export const DEFAULT_INR_PRESETS: readonly number[] = [100, 200, 500, 1000, 2000];

export const DEFAULT_DEPOSIT_OPTIONS: DepositOptions = {
  usdtEnabled: true,
  inrEnabled: false,
  inrPresets: DEFAULT_INR_PRESETS.map((amount) => ({ amount, visible: true })),
};

/** Smallest INR deposit a customer may request. */
export const MIN_INR_DEPOSIT = 1;
/**
 * Largest single INR deposit — a typo guard, the same idea as
 * `MAX_MANUAL_CREDIT_USDT`: one extra zero should be refused, not reviewed.
 */
export const MAX_INR_DEPOSIT = 1_000_000;
export const MAX_INR_PRESETS = 12;

/**
 * How the customer application shows amounts, decided by the deposit settings
 * (client decision, 2026-12):
 *
 * | USDT | INR | shown as |
 * |---|---|---|
 * | off | on  | INR only (`inr`) |
 * | any other combination | | USDT with the INR equivalent (`usdt_inr`) |
 *
 * Balances are still held in USDT; this is presentation only.
 */
export type CustomerCurrencyMode = "usdt_inr" | "inr";

export function customerCurrencyModeFor(options: DepositOptions): CustomerCurrencyMode {
  return options.inrEnabled && !options.usdtEnabled ? "inr" : "usdt_inr";
}

function isWholeRupeeAmount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_INR_DEPOSIT &&
    value <= MAX_INR_DEPOSIT
  );
}

/** The stored value, made usable. Never throws; unknown input → defaults. */
export function resolveDepositOptions(stored: unknown): DepositOptions {
  if (!stored || typeof stored !== "object") return DEFAULT_DEPOSIT_OPTIONS;
  const raw = stored as Record<string, unknown>;
  const presets = Array.isArray(raw.inrPresets)
    ? raw.inrPresets
        .filter(
          (entry): entry is { amount: number; visible?: unknown } =>
            !!entry &&
            typeof entry === "object" &&
            isWholeRupeeAmount((entry as { amount?: unknown }).amount),
        )
        .slice(0, MAX_INR_PRESETS)
        .map((entry) => ({ amount: entry.amount, visible: entry.visible !== false }))
    : DEFAULT_DEPOSIT_OPTIONS.inrPresets;
  return {
    usdtEnabled:
      typeof raw.usdtEnabled === "boolean" ? raw.usdtEnabled : DEFAULT_DEPOSIT_OPTIONS.usdtEnabled,
    inrEnabled:
      typeof raw.inrEnabled === "boolean" ? raw.inrEnabled : DEFAULT_DEPOSIT_OPTIONS.inrEnabled,
    inrPresets: presets,
  };
}

/** Why a save must be refused, or null. Checked by the CRM action. */
export function depositOptionsRefusal(input: unknown): string | null {
  if (!input || typeof input !== "object") return "The deposit settings are incomplete.";
  const raw = input as Record<string, unknown>;
  if (typeof raw.usdtEnabled !== "boolean" || typeof raw.inrEnabled !== "boolean") {
    return "Choose whether USDT and INR deposits are on.";
  }
  if (!Array.isArray(raw.inrPresets)) return "The INR amount options are incomplete.";
  if (raw.inrPresets.length > MAX_INR_PRESETS) {
    return `Keep to ${MAX_INR_PRESETS} amount options or fewer.`;
  }
  const seen = new Set<number>();
  for (const entry of raw.inrPresets) {
    const amount = (entry as { amount?: unknown } | null)?.amount;
    if (!isWholeRupeeAmount(amount)) {
      return `Each amount option must be a whole number of rupees from ₹${MIN_INR_DEPOSIT} to ₹${MAX_INR_DEPOSIT.toLocaleString("en-IN")}.`;
    }
    if (typeof (entry as { visible?: unknown }).visible !== "boolean") {
      return "Choose whether each amount option is shown.";
    }
    if (seen.has(amount)) return `₹${amount.toLocaleString("en-IN")} is listed twice.`;
    seen.add(amount);
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Customer input                                                              */
/* -------------------------------------------------------------------------- */

/**
 * A customer's INR amount: up to two decimals, within the limits. Returns the
 * normalised string the server stores, or null.
 */
export function parseInrAmount(input: unknown): string | null {
  const raw = typeof input === "string" ? input.trim() : typeof input === "number" ? String(input) : "";
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(raw)) return null;
  const value = Number(raw);
  if (!(value >= MIN_INR_DEPOSIT && value <= MAX_INR_DEPOSIT)) return null;
  return raw.replace(/^0+(?=\d)/, "");
}

/**
 * A payment reference as banks print it: UPI UTRs are 12 digits, IMPS/NEFT
 * references are up to 22 letters and digits. Spaces and dashes people copy
 * along with it are dropped; anything else is refused rather than stored.
 * Returns the upper-cased reference, or null.
 */
export function parseUtr(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const compact = input.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{6,30}$/.test(compact) ? compact : null;
}

/**
 * The INR amount to suggest for a USDT shortfall (an investment the balance
 * cannot cover yet): converted at the deposit rate and rounded UP to the whole
 * rupee, so the suggestion always covers the shortfall. Null when unusable.
 */
export function inrForUsdtShortfall(usdt: number, depositRate: number): number | null {
  if (!(Number.isFinite(usdt) && usdt > 0 && Number.isFinite(depositRate) && depositRate > 0)) {
    return null;
  }
  // Cents first so float noise (e.g. 49.8 × 100.4) cannot add a whole rupee.
  const paise = Math.round(usdt * depositRate * 100);
  const rupees = Math.ceil(paise / 100);
  return Math.min(Math.max(rupees, MIN_INR_DEPOSIT), MAX_INR_DEPOSIT);
}

/* -------------------------------------------------------------------------- */
/* Payment methods                                                             */
/* -------------------------------------------------------------------------- */

export const INR_PAYMENT_METHOD_TYPES = ["qr", "upi", "upi_qr", "bank"] as const;
export type InrPaymentMethodType = (typeof INR_PAYMENT_METHOD_TYPES)[number];

export const INR_PAYMENT_METHOD_TYPE_LABELS: Record<InrPaymentMethodType, string> = {
  qr: "QR code",
  upi: "UPI ID",
  upi_qr: "UPI ID + QR code",
  bank: "Bank transfer",
};

export function methodNeedsQr(type: InrPaymentMethodType): boolean {
  return type === "qr" || type === "upi_qr";
}
export function methodNeedsUpi(type: InrPaymentMethodType): boolean {
  return type === "upi" || type === "upi_qr";
}

/** What an operator enters for a payment method; the QR is a storage key. */
export interface InrPaymentMethodInput {
  label: string;
  type: InrPaymentMethodType;
  upiId?: string | null;
  accountHolderName?: string | null;
  bankName?: string | null;
  accountNumber?: string | null;
  ifsc?: string | null;
  branch?: string | null;
  instructions?: string | null;
}

export interface NormalisedInrPaymentMethod {
  label: string;
  type: InrPaymentMethodType;
  upiId: string | null;
  accountHolderName: string | null;
  bankName: string | null;
  accountNumber: string | null;
  ifsc: string | null;
  branch: string | null;
  instructions: string | null;
}

const UPI_ID = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCOUNT_NUMBER = /^\d{6,20}$/;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

/**
 * Validates an operator's payment method and keeps only the fields its type
 * uses, so a bank method can never carry a stale UPI ID or vice versa.
 */
export function normaliseInrPaymentMethod(
  input: InrPaymentMethodInput,
): { ok: true; value: NormalisedInrPaymentMethod } | { ok: false; message: string } {
  const type = input?.type;
  if (!INR_PAYMENT_METHOD_TYPES.includes(type)) {
    return { ok: false, message: "Choose a payment method type." };
  }
  const label = text(input.label);
  if (label.length < 2 || label.length > 60) {
    return { ok: false, message: "Give the method a name of 2–60 characters." };
  }
  const instructions = text(input.instructions);
  if (instructions.length > 300) {
    return { ok: false, message: "Keep the instructions to 300 characters." };
  }

  const value: NormalisedInrPaymentMethod = {
    label,
    type,
    upiId: null,
    accountHolderName: null,
    bankName: null,
    accountNumber: null,
    ifsc: null,
    branch: null,
    instructions: instructions || null,
  };

  if (methodNeedsUpi(type)) {
    const upi = text(input.upiId).replace(/\s/g, "");
    if (!UPI_ID.test(upi)) {
      return { ok: false, message: "Enter a valid UPI ID, for example name@bank." };
    }
    value.upiId = upi;
  }

  if (type === "bank") {
    const holder = text(input.accountHolderName);
    const bank = text(input.bankName);
    const account = text(input.accountNumber).replace(/\s/g, "");
    const ifsc = text(input.ifsc).replace(/\s/g, "").toUpperCase();
    const branch = text(input.branch);
    if (holder.length < 2 || holder.length > 100) {
      return { ok: false, message: "Enter the account holder's name." };
    }
    if (bank.length < 2 || bank.length > 100) return { ok: false, message: "Enter the bank name." };
    if (!ACCOUNT_NUMBER.test(account)) {
      return { ok: false, message: "Enter an account number of 6–20 digits." };
    }
    if (!IFSC.test(ifsc)) {
      return { ok: false, message: "Enter a valid IFSC code, for example SBIN0001234." };
    }
    if (branch.length > 100) return { ok: false, message: "Keep the branch to 100 characters." };
    value.accountHolderName = holder;
    value.bankName = bank;
    value.accountNumber = account;
    value.ifsc = ifsc;
    value.branch = branch || null;
  }

  return { ok: true, value };
}

/* -------------------------------------------------------------------------- */
/* Request lifecycle                                                           */
/* -------------------------------------------------------------------------- */

export const INR_DEPOSIT_STATUSES = [
  "awaiting_payment",
  "pending_verification",
  "credited",
  "rejected",
  "cancelled",
] as const;
export type InrDepositStatus = (typeof INR_DEPOSIT_STATUSES)[number];

import {
  MOCK_RATE_LABEL,
  MOCK_USDT_INR_PAYOUT_RATE,
  MOCK_USDT_INR_RATE,
} from "@/constants/app";
import type { CustomerCurrencyMode } from "@/lib/deposit-options";

/**
 * Single source of truth for currency conversion and formatting.
 *
 * No component performs its own conversion arithmetic — everything goes
 * through these helpers so the mock rate can be swapped for a live rates API
 * by changing `getUsdtInrRate()` alone.
 */

export interface FxRate {
  /** How many INR one USDT is worth. */
  rate: number;
  /** Human label clarifying that this is not a live market quote. */
  label: string;
  /** ISO timestamp the rate was captured. */
  asOf: string;
}

/** Fixed timestamp; avoids hydration mismatches from `new Date()`. */
const RATE_AS_OF = "2026-10-02T06:00:00.000Z";

/*
 * The active rates. Set from the administrator's settings by the layouts
 * (`setFxRates`), never by a component: the value is platform-wide, so one
 * module-level pair is correct on the server and in the browser. Until a
 * layout sets it, the initial values apply.
 */
let active = {
  depositRate: MOCK_USDT_INR_RATE,
  withdrawalRate: MOCK_USDT_INR_PAYOUT_RATE,
  label: MOCK_RATE_LABEL,
};

/** Adopts the configured rates. Unusable numbers are ignored, never applied. */
export function setFxRates(next: {
  depositRate: number;
  withdrawalRate: number;
  label?: string;
}) {
  if (Number.isFinite(next.depositRate) && next.depositRate > 0) {
    active = { ...active, depositRate: next.depositRate };
  }
  if (Number.isFinite(next.withdrawalRate) && next.withdrawalRate > 0) {
    active = { ...active, withdrawalRate: next.withdrawalRate };
  }
  if (next.label) active = { ...active, label: next.label };
}

/**
 * The USDT→INR rate for deposits and for every INR figure the application
 * shows. Administrator-configured (Admin → Settings).
 */
export function getUsdtInrRate(): FxRate {
  return { rate: active.depositRate, label: active.label, asOf: RATE_AS_OF };
}

/*
 * How the customer application shows amounts — USDT with the INR equivalent,
 * or INR only — decided by which deposit currencies are on
 * (`customerCurrencyModeFor`). Platform-wide and identical for every visitor,
 * set beside the rates by `RatesBoundary`, so one module-level value is
 * correct for the same reason the rates are. Only `CurrencyDisplay`,
 * `StatTile` and `formatAmount` read it, and the CRM uses none of them, so the
 * console always shows USDT whatever this is.
 */
let customerMode: CustomerCurrencyMode = "usdt_inr";

export function setCustomerCurrencyMode(mode: CustomerCurrencyMode) {
  if (mode === "inr" || mode === "usdt_inr") customerMode = mode;
}

export function getCustomerCurrencyMode(): CustomerCurrencyMode {
  return customerMode;
}

/** The rate an INR withdrawal is quoted at. Administrator-configured. */
export function getUsdtInrPayoutRate(): FxRate {
  return { rate: active.withdrawalRate, label: "Withdrawal rate", asOf: RATE_AS_OF };
}

export function usdtToInr(usdt: number, rate: number = getUsdtInrRate().rate) {
  return usdt * rate;
}

export function inrToUsdt(inr: number, rate: number = getUsdtInrRate().rate) {
  return rate === 0 ? 0 : inr / rate;
}

/* -------------------------------------------------------------------------- */
/* Formatting                                                                  */
/* -------------------------------------------------------------------------- */

const usdtFormatter = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdtCompactFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});

const inrFormatter = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 0,
});

const inrPreciseFormatter = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export interface FormatOptions {
  /** Append the ` USDT` suffix. Default `true`. */
  withSymbol?: boolean;
  /** Use compact notation (1.2K) for large values. Default `false`. */
  compact?: boolean;
  /** Force a leading `+` for positive values. Default `false`. */
  signed?: boolean;
}

export function formatUsdt(value: number, options: FormatOptions = {}) {
  const { withSymbol = true, compact = false, signed = false } = options;
  const formatter = compact ? usdtCompactFormatter : usdtFormatter;
  const sign = signed && value > 0 ? "+" : "";
  return `${sign}${formatter.format(value)}${withSymbol ? " USDT" : ""}`;
}

export interface InrFormatOptions {
  /** Prefix with `≈` to signal an approximate conversion. Default `true`. */
  approximate?: boolean;
  /** Show paise. Default `false` (whole rupees read better on mobile). */
  precise?: boolean;
  signed?: boolean;
}

export function formatInr(value: number, options: InrFormatOptions = {}) {
  const { approximate = true, precise = false, signed = false } = options;
  const formatter = precise ? inrPreciseFormatter : inrFormatter;
  const sign = signed && value > 0 ? "+" : "";
  return `${approximate ? "≈ " : ""}${sign}₹${formatter.format(value)}`;
}

/**
 * A USDT amount the way the customer application shows it: `1,250.00 USDT`,
 * or — when only INR deposits are on — `₹1,25,500.00` at the deposit rate.
 * Balances are held in USDT either way; this changes the words, not the money.
 */
export function formatAmount(usdt: number, options: FormatOptions = {}) {
  if (customerMode !== "inr") return formatUsdt(usdt, options);
  return formatInr(usdtToInr(usdt), {
    approximate: false,
    precise: true,
    signed: options.signed,
  });
}

/** The unit an amount input takes in the customer application. */
export function customerAmountUnit(): "INR" | "USDT" {
  return customerMode === "inr" ? "INR" : "USDT";
}

/**
 * What a customer typed into an amount field, as the USDT string the server
 * is sent. In INR-only mode the field takes rupees: converted at the deposit
 * rate and truncated to 6 decimals, so it never asks for more than the rupees
 * typed. "" stays "" (nothing entered); anything malformed becomes "invalid",
 * which no server action accepts. In USDT mode the input passes through.
 */
export function customerInputToUsdt(input: string): string {
  if (customerMode !== "inr") return input;
  const trimmed = input.trim();
  if (trimmed === "") return "";
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return "invalid";
  return (Math.floor((Number(trimmed) / active.depositRate) * 1e6) / 1e6).toFixed(6);
}

/**
 * A USDT amount as an amount field shows it — rupees rounded DOWN to the
 * paisa in INR-only mode, so a "Max" button never asks for more than exists.
 */
export function usdtToCustomerInput(usdt: number): string {
  if (customerMode !== "inr") return String(usdt);
  return (Math.floor(usdt * active.depositRate * 100) / 100).toFixed(2);
}

/** Convenience: format a USDT amount directly as its INR equivalent. */
export function formatUsdtAsInr(usdt: number, options: InrFormatOptions = {}) {
  return formatInr(usdtToInr(usdt), options);
}

export function formatPercent(value: number, fractionDigits = 2) {
  return `${value.toFixed(fractionDigits)}%`;
}

/** Compact USDT string for dense contexts such as chart axes. */
export function formatUsdtCompact(value: number) {
  return usdtCompactFormatter.format(value);
}

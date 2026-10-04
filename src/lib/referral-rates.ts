/**
 * Referral commission by DEPTH (client decision, 2026-10).
 *
 * VIP 1, 2 and 3 are not account levels. They describe how far a referred
 * person is from the beneficiary: someone you referred is your VIP 1, their
 * referral your VIP 2, one further your VIP 3. Deeper levels earn nothing.
 * How many people anyone referred never changes a rate.
 *
 * The three percentages live in `platform_settings.referrals.depthRatesPercent`
 * (Admin → Settings → Referrals). `accrueReferralCommission` reads them inside
 * the allocation's transaction; the referral pages read them for display. The
 * base is the referred person's allocation amount. A commission entry stores
 * its own amount, so changing a rate never touches one already accrued.
 *
 * Pure and shared, so the CRM form, the save action and the accrual apply the
 * same rule (`referral-rates.test.ts`).
 */

export const REFERRAL_DEPTHS = 3;

export type ReferralDepthRates = [number, number, number];

/** The launch rates: VIP 1 8%, VIP 2 5%, VIP 3 2%. */
export const DEFAULT_REFERRAL_DEPTH_RATES: ReferralDepthRates = [8, 5, 2];

/** A typo guard, not a business rule. */
export const MAX_REFERRAL_RATE_PERCENT = 50;

function usableRate(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_REFERRAL_RATE_PERCENT
  );
}

/**
 * The stored rates, or the launch rates when the setting is missing or
 * unusable — never a zero nobody chose, so an unconfigured row keeps paying.
 */
export function resolveReferralDepthRates(stored: unknown): ReferralDepthRates {
  if (
    Array.isArray(stored) &&
    stored.length === REFERRAL_DEPTHS &&
    stored.every(usableRate)
  ) {
    return [stored[0], stored[1], stored[2]];
  }
  return [...DEFAULT_REFERRAL_DEPTH_RATES];
}

/** Why `rates` cannot be saved, or null. At most two decimal places each. */
export function referralDepthRatesRefusal(rates: unknown): string | null {
  if (!Array.isArray(rates) || rates.length !== REFERRAL_DEPTHS) {
    return "Enter a commission rate for VIP 1, VIP 2 and VIP 3.";
  }
  for (let index = 0; index < REFERRAL_DEPTHS; index += 1) {
    const rate = rates[index];
    if (!usableRate(rate)) {
      return `VIP ${index + 1} commission must be between 0% and ${MAX_REFERRAL_RATE_PERCENT}%.`;
    }
    if (Math.round(rate * 100) !== rate * 100) {
      return `VIP ${index + 1} commission can have at most two decimal places.`;
    }
  }
  return null;
}

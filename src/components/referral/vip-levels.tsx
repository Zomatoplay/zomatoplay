import { Crown } from "lucide-react";

import { cn } from "@/lib/utils";
import type { ReferralDepthRates } from "@/lib/referral-rates";
import type { Referral } from "@/types";

/**
 * VIP levels by referral DEPTH, from this account's point of view.
 *
 * A person you referred is VIP 1; someone they referred is VIP 2; one level
 * further is VIP 3, and so on. It never depends on how many people anyone
 * referred or how much they invested — 500 direct referrals are 500 × VIP 1.
 *
 * Commission is paid on VIP 1, 2 and 3 allocations at the depth rates an
 * operator sets (`@/lib/referral-rates`, the same values the accrual reads);
 * deeper levels earn none.
 */
export function VipLevels({
  referrals,
  rates,
  className,
}: {
  referrals: Referral[];
  /** Commission percent for VIP 1, VIP 2 and VIP 3. */
  rates: ReferralDepthRates;
  className?: string;
}) {
  const counts = new Map<number, number>();
  for (const referral of referrals) {
    counts.set(referral.depth, (counts.get(referral.depth) ?? 0) + 1);
  }
  const deepest = Math.max(3, ...counts.keys());
  const levels = Array.from({ length: deepest }, (_, index) => index + 1);

  function commissionFor(depth: number): string {
    const rate = rates[depth - 1];
    return rate !== undefined && rate > 0 ? `You earn ${rate}%` : "No commission";
  }

  return (
    <div className={cn("space-y-3", className)}>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {levels.map((depth) => (
          <li key={depth} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand/15 text-brand">
                <Crown className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-semibold tracking-tight">VIP {depth}</h3>
                <p className="text-xs text-muted-foreground">
                  {depth === 1
                    ? "People you referred"
                    : depth === 2
                      ? "Referred by your VIP 1"
                      : `Referred by your VIP ${depth - 1}`}
                </p>
              </div>
            </div>
            <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-border/60 pt-3">
              <span className="tabular text-xl font-semibold">{counts.get(depth) ?? 0}</span>
              <span className="tabular text-xs text-muted-foreground">{commissionFor(depth)}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className="px-1 text-[11px] leading-relaxed text-muted-foreground">
        Commission is a share of the amount they invest in a plan. VIP level
        is how far someone is from you, never how many people they referred.
      </p>
    </div>
  );
}

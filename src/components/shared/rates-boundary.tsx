import { FxRatesProvider } from "@/components/shared/fx-rates-provider";
import { DEFAULT_PLATFORM_FINANCE, type PlatformFinance } from "@/lib/platform-finance";
import type { CustomerCurrencyMode } from "@/lib/deposit-options";
import {
  applyCustomerCurrencyMode,
  applyPlatformRates,
} from "@/server/services/catalogue.service";

/** Longest the rates may hold the content back before the initial ones are used. */
const RATES_DEADLINE_MS = 2000;

/**
 * Resolves the administrator's rates before anything below formats an INR
 * figure, on the server (module setting) and in the browser (provider). Render
 * it inside a `Suspense` so the shell paints first; the read is cached across
 * requests, so this is normally instant.
 *
 * A slow or failed read never breaks a page: after `RATES_DEADLINE_MS` or on an
 * error the initial rates apply. The failure is not cached, so the next request
 * retries.
 */
export async function RatesBoundary({ children }: { children: React.ReactNode }) {
  let finance: PlatformFinance = DEFAULT_PLATFORM_FINANCE;
  // USDT with INR beside it unless the deposit settings say INR only; a failed
  // or slow read keeps that default rather than hiding USDT on a guess.
  let mode: CustomerCurrencyMode = "usdt_inr";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    [finance, mode] = await Promise.race([
      // One wave: both reads come from the cross-request catalogue cache.
      Promise.all([applyPlatformRates(), applyCustomerCurrencyMode()]),
      new Promise<[PlatformFinance, CustomerCurrencyMode]>((resolve) => {
        timer = setTimeout(
          () => resolve([DEFAULT_PLATFORM_FINANCE, "usdt_inr"]),
          RATES_DEADLINE_MS,
        );
      }),
    ]);
  } catch {
    // Initial rates stand; the infrastructure fault is recorded where it happens.
  } finally {
    clearTimeout(timer);
  }
  return (
    <FxRatesProvider
      depositRate={finance.depositRate}
      withdrawalRate={finance.withdrawalRate}
      label={finance.rateLabel}
      mode={mode}
    >
      {children}
    </FxRatesProvider>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";

import { PageContainer } from "@/components/navigation/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { Card } from "@/components/ui/card";
import { DepositFlow } from "@/components/wallet/deposit-flow";
import { InrDepositFlow } from "@/components/wallet/inr-deposit-flow";
import { customerCurrencyModeFor, inrForUsdtShortfall } from "@/lib/deposit-options";
import { generateQrSvg } from "@/lib/qr";
import { cn } from "@/lib/utils";
import { requireCurrentUserIdForPage } from "@/server/current-user";
import {
  getDepositNetworks,
  getDepositOptions,
  getPlatformFinance,
  getSupportTelegramUrl,
} from "@/server/services/catalogue.service";
import { listOwnDepositRequests } from "@/server/services/deposit-requests.service";
import { getActiveDepositAddress } from "@/server/services/deposit-settings.service";
import {
  listEnabledInrPaymentMethods,
  listOwnInrDepositRequests,
} from "@/server/services/inr-deposits.service";
import { getPublicDepositNetwork } from "@/server/services/tron.service";
import { isInrImageStorageAvailable } from "@/server/storage/inr-deposit-store";
import { APP_NAME } from "@/constants/app";

export const metadata: Metadata = {
  title: "Add funds",
  description: `Add funds to your ${APP_NAME} balance.`,
};

type Method = "usdt" | "inr";

/**
 * Add funds: USDT (one configured address + a deposit request + a transaction
 * hash) and/or INR (an operator-configured UPI / bank method + a UTR and
 * screenshot, verified by a person).
 *
 * Which of the two a customer sees is the operator's switch (Admin → Settings
 * → Deposit methods), with one exception that keeps money from being
 * stranded: a request the customer already has open stays reachable even when
 * its currency has since been switched off, so they can finish it. Starting a
 * new one is refused on the server either way.
 *
 * `?method=usdt|inr` selects between them (a real URL, so Back and a shared
 * link work) and `?amount=` carries the USDT an investment still needs: USDT
 * prefills it, INR converts it at the deposit rate and rounds up to the rupee.
 * Everything else is resolved server-side, in one wave (CLAUDE.md §16.1a).
 */
export default async function DepositPage({
  searchParams,
}: {
  searchParams: Promise<{ method?: string; amount?: string }>;
}) {
  const userId = await requireCurrentUserIdForPage();
  const params = await searchParams;
  const network = getPublicDepositNetwork();

  const [options, finance, active, requests, networks, supportTelegramUrl, inrMethods, inrRecent] =
    await Promise.all([
      getDepositOptions(),
      getPlatformFinance(),
      getActiveDepositAddress(),
      listOwnDepositRequests(userId, 3),
      getDepositNetworks(),
      getSupportTelegramUrl(),
      listEnabledInrPaymentMethods(),
      listOwnInrDepositRequests(userId, 6),
    ]);

  const current =
    requests.find((request) =>
      ["awaiting_payment", "verifying", "needs_review"].includes(request.status),
    ) ?? null;
  const inrCurrent = inrRecent.find((request) => request.status === "awaiting_payment") ?? null;

  const usdtAvailable = (options.usdtEnabled && active !== null) || current !== null;
  const inrAvailable = options.inrEnabled || inrCurrent !== null;
  const available: Method[] = [
    ...(usdtAvailable ? (["usdt"] as const) : []),
    ...(inrAvailable ? (["inr"] as const) : []),
  ];

  const requested = params.method === "inr" || params.method === "usdt" ? params.method : null;
  const method: Method | null =
    requested && available.includes(requested)
      ? requested
      : inrCurrent && inrAvailable
        ? "inr"
        : available[0] ?? null;

  // A USDT figure from an investment's shortfall. Display input only: it
  // prefills a field the customer can change, and the server validates it.
  const shortfall = /^\d{1,9}(\.\d{1,6})?$/.test(params.amount ?? "") ? Number(params.amount) : null;
  const usdtPrefill = shortfall && shortfall > 0 ? (Math.ceil(shortfall * 100) / 100).toFixed(2) : undefined;
  const inrPrefill = shortfall ? inrForUsdtShortfall(shortfall, finance.depositRate) : null;

  const qrSvg = method === "usdt" && current ? await generateQrSvg(current.receivingAddress) : null;
  const minimumDeposit = networks.find((entry) => entry.id === "trc20")?.minDeposit ?? 10;

  return (
    <>
      <PageHeader title="Add funds" backHref="/wallet" />
      <PageContainer className="space-y-5">
        {available.length > 1 && method ? (
          <MethodSwitch selected={method} amount={params.amount} />
        ) : null}

        {method === "usdt" ? (
          <DepositFlow
            isTestnet={network.isTestnet}
            minimumDeposit={minimumDeposit}
            initialRequest={current}
            initialQrSvg={qrSvg}
            supportTelegramUrl={supportTelegramUrl}
            initialAmount={usdtPrefill}
          />
        ) : method === "inr" ? (
          <InrDepositFlow
            methods={options.inrEnabled ? inrMethods : []}
            presets={options.inrPresets}
            initialRequest={inrCurrent}
            recent={inrRecent}
            suggestedAmount={inrPrefill}
            showUsdt={customerCurrencyModeFor(options) === "usdt_inr"}
            screenshotAvailable={isInrImageStorageAvailable()}
          />
        ) : (
          <Card className="p-5">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-semibold">Deposits are not available right now</h2>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  No deposit method is available at the moment. Please try again later or contact
                  support.
                </p>
              </div>
            </div>
          </Card>
        )}
      </PageContainer>
    </>
  );
}

/** USDT or INR — links, so the choice is the URL and survives a reload. */
function MethodSwitch({ selected, amount }: { selected: Method; amount?: string }) {
  const href = (method: Method) =>
    `/wallet/deposit?method=${method}${amount ? `&amount=${encodeURIComponent(amount)}` : ""}`;
  const options: { method: Method; label: string; hint: string }[] = [
    { method: "usdt", label: "USDT", hint: "TRC-20 crypto" },
    { method: "inr", label: "INR", hint: "UPI / bank" },
  ];
  return (
    <nav aria-label="Deposit currency" className="grid grid-cols-2 gap-1 rounded-2xl bg-secondary p-1">
      {options.map((option) => {
        const active = option.method === selected;
        return (
          <Link
            key={option.method}
            href={href(option.method)}
            replace
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-h-11 flex-col items-center justify-center rounded-xl px-2 py-1.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="text-sm font-semibold">{option.label}</span>
            <span className="text-[11px] leading-tight">{option.hint}</span>
          </Link>
        );
      })}
    </nav>
  );
}

"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock,
  ImageIcon,
  Loader2,
  Plus,
  QrCode as QrIcon,
  Smartphone,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { CopyField } from "@/components/shared/copy-field";
import { InfoRow } from "@/components/shared/info-row";
import { StatusBadge } from "@/components/shared/status-badge";
import { LeaveGuard } from "@/components/wallet/leave-guard";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatInr, formatUsdt, getUsdtInrRate, inrToUsdt } from "@/lib/currency";
import {
  INR_PAYMENT_METHOD_TYPE_LABELS,
  parseInrAmount,
  parseUtr,
  type InrAmountPreset,
} from "@/lib/deposit-options";
import { prepareKycImage } from "@/lib/image-compress";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/utils/format";
import type {
  InrDepositRequestView,
  InrPaymentMethodView,
} from "@/server/services/inr-deposits.service";
import {
  cancelInrDepositRequestAction,
  createInrDepositRequestAction,
  createInrScreenshotUploadAction,
  submitInrPaymentAction,
} from "@/app/(app)/wallet/deposit/inr-actions";

/**
 * Add funds in INR: amount → payment method → pay → UTR + screenshot →
 * pending verification → an operator credits it.
 *
 * NOTHING HERE SAYS "PAID" OR "CREDITED" BEFORE THE SERVER DOES
 * --------------------------------------------------------------
 * Submitting a UTR and a screenshot moves the request to "Pending
 * verification" and adds nothing to the wallet. Only an operator's approval
 * credits it (`approveInrDeposit`); this screen renders the status the server
 * holds and nothing more.
 *
 * LEAVING
 * -------
 * While a request waits for payment, leaving asks first, with three choices:
 * stay, keep the request for later (nothing changes; reopening Add funds
 * resumes it), or cancel it. "I'll add later" is the explicit keep. Nothing is
 * cancelled without the person choosing it.
 */

const rupees = (value: number) =>
  formatInr(value, { approximate: false, precise: !Number.isInteger(value) });

export function InrDepositFlow({
  methods,
  presets,
  initialRequest,
  recent,
  suggestedAmount,
  showUsdt,
  screenshotAvailable,
}: {
  methods: InrPaymentMethodView[];
  presets: InrAmountPreset[];
  /** The caller's request still waiting for payment, if any. */
  initialRequest: InrDepositRequestView | null;
  recent: InrDepositRequestView[];
  /** Whole rupees, from an investment the balance cannot cover yet. */
  suggestedAmount: number | null;
  /** Whether to mention the USDT this converts to (off in INR-only mode). */
  showUsdt: boolean;
  /** Image storage configured: the screenshot is then required. */
  screenshotAvailable: boolean;
}) {
  const [request, setRequest] = useState<InrDepositRequestView | null>(initialRequest);
  const [amount, setAmount] = useState<string>(suggestedAmount ? String(suggestedAmount) : "");
  const [stage, setStage] = useState<"amount" | "method">("amount");

  if (request) {
    return (
      <div className="space-y-5">
        <RequestStep
          key={request.id}
          request={request}
          showUsdt={showUsdt}
          screenshotAvailable={screenshotAvailable}
          onChange={setRequest}
          onNew={() => {
            setRequest(null);
            setStage("amount");
          }}
        />
        <RecentInrDeposits recent={recent} currentId={request.id} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {stage === "amount" ? (
        <AmountStep
          presets={presets}
          amount={amount}
          onAmount={setAmount}
          showUsdt={showUsdt}
          fromInvestment={suggestedAmount !== null}
          noMethods={methods.length === 0}
          onContinue={() => setStage("method")}
        />
      ) : (
        <MethodStep
          methods={methods}
          amount={amount}
          onBack={() => setStage("amount")}
          onCreated={setRequest}
        />
      )}
      <RecentInrDeposits recent={recent} currentId={null} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function AmountStep({
  presets,
  amount,
  onAmount,
  showUsdt,
  fromInvestment,
  noMethods,
  onContinue,
}: {
  presets: InrAmountPreset[];
  amount: string;
  onAmount: (value: string) => void;
  showUsdt: boolean;
  fromInvestment: boolean;
  noMethods: boolean;
  onContinue: () => void;
}) {
  const visible = presets.filter((preset) => preset.visible);
  const parsed = parseInrAmount(amount);
  const rate = getUsdtInrRate().rate;

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed && !noMethods) onContinue();
      }}
    >
      <div>
        <h2 className="text-base font-semibold tracking-tight">Deposit INR</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Pay by UPI or bank transfer. Our team verifies each payment before it is added.
        </p>
      </div>

      {visible.length > 0 ? (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Choose an amount</legend>
          <div className="grid grid-cols-3 gap-2">
            {visible.map((preset) => {
              const selected = parsed !== null && Number(parsed) === preset.amount;
              return (
                <button
                  key={preset.amount}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onAmount(String(preset.amount))}
                  className={cn(
                    "tabular min-h-11 rounded-xl border px-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-brand bg-brand-soft text-foreground"
                      : "border-border hover:bg-secondary/60",
                  )}
                >
                  {rupees(preset.amount)}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="inr-amount">Enter amount (₹)</Label>
        <Input
          id="inr-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="e.g. 1500"
          className="h-11 text-base tabular"
          value={amount}
          onChange={(event) => onAmount(event.target.value.replace(/[^\d.]/g, ""))}
          aria-invalid={amount !== "" && !parsed ? true : undefined}
          aria-describedby="inr-amount-help"
        />
        <p
          id="inr-amount-help"
          className={cn(
            "text-xs leading-relaxed",
            amount !== "" && !parsed ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {amount !== "" && !parsed
            ? "Enter an amount from ₹1 to ₹10,00,000, with up to two decimals."
            : fromInvestment
              ? "Filled in with what your investment still needs. You can change it."
              : "Or type any amount."}
        </p>
      </div>

      {showUsdt && parsed ? (
        <div className="divide-y divide-border rounded-2xl border border-border bg-card px-4">
          <InfoRow label="Rate" value={`1 USDT = ₹${rate.toFixed(2)}`} />
          <InfoRow label="You receive about" value={formatUsdt(inrToUsdt(Number(parsed)))} />
        </div>
      ) : null}

      {noMethods ? (
        <p className="rounded-xl border border-warning/30 bg-warning/8 p-3 text-sm leading-relaxed text-muted-foreground">
          No INR payment method is available right now. Please try again later.
        </p>
      ) : null}

      <Button type="submit" variant="brand" size="lg" block disabled={!parsed || noMethods}>
        Continue
        <ChevronRight className="size-4" aria-hidden />
      </Button>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

function methodSummary(method: Pick<InrPaymentMethodView, "type" | "upiId" | "bankName" | "accountNumber">) {
  if (method.type === "bank") {
    return `${method.bankName ?? "Bank"} · ••${(method.accountNumber ?? "").slice(-4)}`;
  }
  return method.upiId ?? "Scan the QR code";
}

const METHOD_ICONS = { qr: QrIcon, upi: Smartphone, upi_qr: QrIcon, bank: Building2 } as const;

function MethodStep({
  methods,
  amount,
  onBack,
  onCreated,
}: {
  methods: InrPaymentMethodView[];
  amount: string;
  onBack: () => void;
  onCreated: (request: InrDepositRequestView) => void;
}) {
  const [selected, setSelected] = useState<string | null>(methods.length === 1 ? methods[0].id : null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await createInrDepositRequestAction({ amountInr: amount, methodId: selected });
      if (!result.ok || !result.request) {
        setError(result.message ?? "Could not start the deposit. Try again.");
        return;
      }
      onCreated(result.request);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="icon" onClick={onBack} aria-label="Change the amount">
          <ArrowLeft className="size-4" aria-hidden />
        </Button>
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">How will you pay?</h2>
          <p className="tabular text-sm text-muted-foreground">
            Amount: {rupees(Number(parseInrAmount(amount) ?? 0))}
          </p>
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="sr-only">Payment method</legend>
        {methods.map((method) => {
          const Icon = METHOD_ICONS[method.type];
          const active = selected === method.id;
          return (
            <button
              key={method.id}
              type="button"
              aria-pressed={active}
              onClick={() => setSelected(method.id)}
              className={cn(
                "flex min-h-14 w-full items-center gap-3 rounded-2xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "border-brand bg-brand-soft" : "border-border bg-card hover:bg-secondary/60",
              )}
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-secondary">
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{method.label}</span>
                <span className="block break-all text-xs text-muted-foreground">
                  {INR_PAYMENT_METHOD_TYPE_LABELS[method.type]} · {methodSummary(method)}
                </span>
              </span>
              {active ? <CheckCircle2 className="size-5 shrink-0 text-brand" aria-hidden /> : null}
            </button>
          );
        })}
      </fieldset>

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <Button type="submit" variant="brand" size="lg" block disabled={!selected || pending}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {pending ? "Preparing payment details…" : "Show payment details"}
      </Button>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

function RequestStep({
  request,
  showUsdt,
  screenshotAvailable,
  onChange,
  onNew,
}: {
  request: InrDepositRequestView;
  showUsdt: boolean;
  screenshotAvailable: boolean;
  onChange: (request: InrDepositRequestView) => void;
  onNew: () => void;
}) {
  const router = useRouter();
  const [proving, setProving] = useState(false);
  // Set just before "I'll add later" navigates, so the guard does not ask.
  const [keeping, setKeeping] = useState(false);
  const awaiting = request.status === "awaiting_payment";

  if (request.status === "pending_verification") {
    return <Submitted request={request} onNew={onNew} />;
  }

  return (
    <div className="space-y-4">
      <LeaveGuard
        active={awaiting && !keeping}
        title="Cancel this deposit request?"
        description={
          <>
            Request <span className="font-mono">{request.id}</span> for {rupees(request.amountInr)} is
            waiting for your payment. Keep it to finish later from Add funds, or cancel it. If you
            have already paid, keep it and submit your payment details.
          </>
        }
        keepLabel="Keep it for later"
        leaveLabel="Cancel request"
        leavingLabel="Cancelling…"
        onLeave={async () => {
          const result = await cancelInrDepositRequestAction({ requestId: request.id }).catch(() => null);
          if (result?.message) toast.message(result.message);
        }}
      />

      <Card className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">Pay exactly</p>
            <p className="tabular text-3xl font-semibold tracking-tight">{rupees(request.amountInr)}</p>
          </div>
          <StatusBadge kind="inrDeposit" status={request.status} />
        </div>

        <PaymentDetails request={request} />

        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 border-t border-border pt-3 text-xs">
          <dt className="text-muted-foreground">Request ID</dt>
          <dd className="text-right font-mono font-medium">{request.id}</dd>
          {showUsdt ? (
            <>
              <dt className="text-muted-foreground">Rate</dt>
              <dd className="tabular text-right font-medium">1 USDT = ₹{request.rate.toFixed(2)}</dd>
              <dt className="text-muted-foreground">Credited after approval</dt>
              <dd className="tabular text-right font-medium">{formatUsdt(request.creditUsdt)}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Created</dt>
          <dd className="tabular text-right font-medium">{formatDateTime(request.createdAt)}</dd>
        </dl>
      </Card>

      {awaiting && proving ? (
        <ProofForm
          request={request}
          screenshotAvailable={screenshotAvailable}
          onCancel={() => setProving(false)}
          onSubmitted={(next) => {
            onChange(next);
            toast.success("Payment details submitted");
            router.refresh();
          }}
        />
      ) : awaiting ? (
        <div className="space-y-2">
          <Button variant="brand" size="lg" block onClick={() => setProving(true)}>
            <CheckCircle2 className="size-4" aria-hidden />I have made payment
          </Button>
          <Button
            variant="outline"
            size="lg"
            block
            onClick={() => {
              setKeeping(true);
              toast.message("Saved for later", {
                description: `Open Add funds to finish ${request.id}.`,
              });
              router.push("/wallet");
            }}
          >
            <Clock className="size-4" aria-hidden />
            I&rsquo;ll add later
          </Button>
        </div>
      ) : (
        <ClosedRequest request={request} onNew={onNew} />
      )}
    </div>
  );
}

function PaymentDetails({ request }: { request: InrDepositRequestView }) {
  const method = request.method;
  return (
    <div className="space-y-3 border-t border-border pt-4">
      <p className="text-sm font-semibold">
        {method.label}{" "}
        <span className="font-normal text-muted-foreground">
          · {INR_PAYMENT_METHOD_TYPE_LABELS[method.type]}
        </span>
      </p>
      {method.hasQr ? (
        <div className="flex justify-center">
          {/* Served from our origin after an ownership check (`/api/inr-qr`);
              a private, per-request image next/image has nothing to optimise. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/inr-qr?request=${encodeURIComponent(request.id)}`}
            alt={`QR code for paying ${method.label}`}
            className="size-56 max-w-full rounded-2xl border border-border bg-white object-contain p-2"
          />
        </div>
      ) : null}
      {method.upiId ? (
        <CopyField label="UPI ID" value={method.upiId} successMessage="UPI ID copied" />
      ) : null}
      {method.type === "bank" ? (
        <div className="space-y-2">
          {method.accountHolderName ? (
            <CopyField label="Account holder" value={method.accountHolderName} successMessage="Name copied" />
          ) : null}
          {method.accountNumber ? (
            <CopyField label="Account number" value={method.accountNumber} successMessage="Account number copied" />
          ) : null}
          {method.ifsc ? <CopyField label="IFSC" value={method.ifsc} successMessage="IFSC copied" /> : null}
          <div className="divide-y divide-border rounded-2xl border border-border px-4">
            {method.bankName ? <InfoRow label="Bank" value={method.bankName} /> : null}
            {method.branch ? <InfoRow label="Branch" value={method.branch} /> : null}
          </div>
        </div>
      ) : null}
      {method.instructions ? (
        <p className="rounded-xl bg-secondary/60 p-3 text-xs leading-relaxed text-muted-foreground">
          {method.instructions}
        </p>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function ProofForm({
  request,
  screenshotAvailable,
  onCancel,
  onSubmitted,
}: {
  request: InrDepositRequestView;
  screenshotAvailable: boolean;
  onCancel: () => void;
  onSubmitted: (request: InrDepositRequestView) => void;
}) {
  const [utr, setUtr] = useState("");
  const [file, setFile] = useState<{ file: File; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  const utrValid = parseUtr(utr) !== null;
  const ready = utrValid && (!screenshotAvailable || file !== null);

  function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    setError(null);
    if (!chosen) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(chosen.type)) {
      setError("Choose a JPEG, PNG or WebP image.");
      event.target.value = "";
      return;
    }
    if (file) URL.revokeObjectURL(file.url);
    setFile({ file: chosen, url: URL.createObjectURL(chosen) });
  }

  function clearFile() {
    if (file) URL.revokeObjectURL(file.url);
    setFile(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || pending) return;
    setError(null);
    startTransition(async () => {
      let screenshotKey: string | null = null;
      if (file) {
        try {
          const prepared = await prepareKycImage(file.file, file.file.name, "document");
          const target = await createInrScreenshotUploadAction({
            requestId: request.id,
            contentType: prepared.contentType,
            byteSize: prepared.blob.size,
          });
          if (!target.ok || !target.upload) {
            setError(target.message ?? "The screenshot could not be uploaded. Try again.");
            return;
          }
          const response = await fetch(target.upload.url, {
            method: "PUT",
            headers: target.upload.headers,
            body: prepared.blob,
          });
          if (!response.ok) {
            setError("The screenshot could not be uploaded. Try again.");
            return;
          }
          screenshotKey = target.upload.key;
        } catch {
          setError("The screenshot could not be uploaded. Check your connection and try again.");
          return;
        }
      }
      const result = await submitInrPaymentAction({ requestId: request.id, utr, screenshotKey });
      if (!result.ok || !result.request) {
        setError(result.message ?? "Your payment details were not submitted. Try again.");
        return;
      }
      if (file) URL.revokeObjectURL(file.url);
      onSubmitted(result.request);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div>
        <h3 className="text-base font-semibold tracking-tight">Payment details</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          From your UPI app or bank, after paying {rupees(request.amountInr)}.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="inr-utr">UTR / transaction reference number</Label>
        <Input
          id="inr-utr"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="e.g. 412345678901"
          className="h-11 font-mono text-base"
          value={utr}
          onChange={(event) => setUtr(event.target.value.slice(0, 40))}
          aria-invalid={utr !== "" && !utrValid ? true : undefined}
          aria-describedby="inr-utr-help"
        />
        <p
          id="inr-utr-help"
          className={cn("text-xs", utr !== "" && !utrValid ? "text-destructive" : "text-muted-foreground")}
        >
          {utr !== "" && !utrValid
            ? "6–30 letters and digits, as shown in your payment app."
            : "UPI shows a 12-digit UTR. Bank transfers show a reference number."}
        </p>
      </div>

      {screenshotAvailable ? (
        <div className="space-y-1.5">
          <Label htmlFor="inr-screenshot">Payment screenshot</Label>
          {file ? (
            <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-2.5">
              {/* A local blob: URL — nothing to optimise. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={file.url} alt="Your payment screenshot" className="size-14 shrink-0 rounded-lg object-cover" />
              <p className="min-w-0 flex-1 break-all text-xs text-muted-foreground">{file.file.name}</p>
              <Button type="button" variant="ghost" size="icon" onClick={clearFile} aria-label="Remove screenshot">
                <X className="size-4" aria-hidden />
              </Button>
            </div>
          ) : (
            <label
              htmlFor="inr-screenshot"
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-border px-3.5 py-2.5 text-sm text-muted-foreground hover:bg-secondary/60 focus-within:outline-2 focus-within:outline-ring"
            >
              <ImageIcon className="size-4 shrink-0" aria-hidden />
              Upload screenshot
            </label>
          )}
          <input
            ref={inputRef}
            id="inr-screenshot"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={onFile}
          />
        </div>
      ) : (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Screenshot upload is not available right now; the UTR is enough to submit.
        </p>
      )}

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <div className="space-y-2">
        <Button type="submit" variant="brand" size="lg" block disabled={!ready || pending}>
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {pending ? "Submitting…" : "Submit payment details"}
        </Button>
        <Button type="button" variant="ghost" size="lg" block onClick={onCancel} disabled={pending}>
          Back
        </Button>
      </div>
    </form>
  );
}

function Submitted({ request, onNew }: { request: InrDepositRequestView; onNew: () => void }) {
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-5" role="status">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight">Payment details submitted</h2>
          <StatusBadge kind="inrDeposit" status={request.status} />
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">
          We&rsquo;ll check your payment of{" "}
          <span className="tabular font-medium text-foreground">{rupees(request.amountInr)}</span> and add it
          to your wallet once it is verified. Nothing has been credited yet.
        </p>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 border-t border-border pt-3 text-xs">
          <dt className="text-muted-foreground">Request ID</dt>
          <dd className="text-right font-mono font-medium">{request.id}</dd>
          <dt className="text-muted-foreground">UTR</dt>
          <dd className="break-all text-right font-mono font-medium">{request.utr}</dd>
          <dt className="text-muted-foreground">Paid via</dt>
          <dd className="text-right font-medium">{request.method.label}</dd>
          {request.submittedAt ? (
            <>
              <dt className="text-muted-foreground">Submitted</dt>
              <dd className="tabular text-right font-medium">{formatDateTime(request.submittedAt)}</dd>
            </>
          ) : null}
        </dl>
      </Card>
      <Button variant="outline" size="lg" block onClick={onNew}>
        <Plus className="size-4" aria-hidden />
        New deposit
      </Button>
    </div>
  );
}

function ClosedRequest({ request, onNew }: { request: InrDepositRequestView; onNew: () => void }) {
  return (
    <div className="space-y-3">
      {request.status === "rejected" && request.rejectionReason ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm leading-relaxed">
          Not credited: {request.rejectionReason}
        </p>
      ) : null}
      <Button variant="outline" size="lg" block onClick={onNew}>
        <Plus className="size-4" aria-hidden />
        New deposit
      </Button>
    </div>
  );
}

/** The customer's recent INR deposits and where each one stands. */
function RecentInrDeposits({
  recent,
  currentId,
}: {
  recent: InrDepositRequestView[];
  currentId: string | null;
}) {
  const rows = recent.filter((row) => row.id !== currentId);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="inr-recent-heading" className="space-y-2">
      <h2 id="inr-recent-heading" className="text-sm font-semibold">
        Your INR deposits
      </h2>
      <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
        {rows.map((row) => (
          <li key={row.id} className="space-y-1 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="tabular text-sm font-semibold">{rupees(row.amountInr)}</span>
              <StatusBadge kind="inrDeposit" status={row.status} />
            </div>
            <p className="text-xs text-muted-foreground">
              <span className="font-mono">{row.id}</span> · {row.method.label} · {formatDateTime(row.createdAt)}
            </p>
            {row.status === "rejected" && row.rejectionReason ? (
              <p className="text-xs text-destructive">Reason: {row.rejectionReason}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

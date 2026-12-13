"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Building2, ImageIcon, Loader2, Pencil, Plus, QrCode, Smartphone } from "lucide-react";
import { toast } from "sonner";

import { AdminSection } from "@/components/admin/layout/admin-shell";
import { useAdminAction } from "@/components/admin/shared/use-admin-action";
import { EmptyState } from "@/components/shared/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { canManage } from "@/lib/admin-permissions";
import { useAdminStore } from "@/lib/admin-store";
import {
  INR_PAYMENT_METHOD_TYPES,
  INR_PAYMENT_METHOD_TYPE_LABELS,
  methodNeedsQr,
  methodNeedsUpi,
  normaliseInrPaymentMethod,
  type InrPaymentMethodInput,
  type InrPaymentMethodType,
} from "@/lib/deposit-options";
import { prepareKycImage } from "@/lib/image-compress";
import { cn } from "@/lib/utils";
import { formatDateTimeUtc } from "@/utils/format";
import type { AdminInrPaymentMethod } from "@/server/services/inr-deposits.service";
import {
  createInrQrUploadAction,
  saveInrPaymentMethodAction,
  setInrPaymentMethodEnabledAction,
} from "@/app/admin/actions";

/**
 * INR payment methods: add, edit, enable and disable. Every save is validated
 * on the server per type and audited; a method is never deleted (requests
 * name it), only disabled. Customers see enabled methods only, and a request
 * already made keeps the details it was shown even if the method changes.
 */

const TYPE_ICONS = { qr: QrCode, upi: Smartphone, upi_qr: QrCode, bank: Building2 } as const;

export function InrPaymentMethodsView({
  methods,
  qrUploadAvailable,
}: {
  methods: AdminInrPaymentMethod[];
  qrUploadAvailable: boolean;
}) {
  const store = useAdminStore();
  const { run, pending } = useAdminAction();
  const allowed = canManage(store.session, "deposits");
  const [editing, setEditing] = useState<AdminInrPaymentMethod | "new" | null>(null);

  return (
    <AdminSection className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
          Enabled methods are offered to customers on Add funds → INR when INR deposits are on
          (Settings → Deposit methods). Only enter details of accounts the business controls.
        </p>
        <Button variant="brand" size="sm" disabled={!allowed} onClick={() => setEditing("new")}>
          <Plus className="size-4" aria-hidden />
          Add payment method
        </Button>
      </div>

      {!qrUploadAvailable ? (
        <p className="rounded-xl border border-warning/30 bg-warning/8 p-3 text-xs leading-relaxed text-muted-foreground">
          Image storage is not configured on this deployment, so QR-code methods cannot be added and
          customers cannot attach payment screenshots. UPI ID and bank transfer methods work.
        </p>
      ) : null}

      {methods.length === 0 ? (
        <EmptyState
          icon={QrCode}
          title="No INR payment methods yet"
          description="Add a UPI ID, a QR code or a bank account before turning INR deposits on."
        />
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {methods.map((method) => {
            const Icon = TYPE_ICONS[method.type];
            return (
              <li key={method.id}>
                <Card className={cn("space-y-3 p-4", !method.enabled && "opacity-75")}>
                  <div className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-secondary">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold">{method.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {INR_PAYMENT_METHOD_TYPE_LABELS[method.type]}
                      </p>
                    </div>
                    <Badge variant={method.enabled ? "positive" : "outline"}>
                      {method.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                  </div>

                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    {method.upiId ? (
                      <>
                        <dt className="text-muted-foreground">UPI ID</dt>
                        <dd className="break-all font-mono">{method.upiId}</dd>
                      </>
                    ) : null}
                    {method.type === "bank" ? (
                      <>
                        <dt className="text-muted-foreground">Holder</dt>
                        <dd className="break-words">{method.accountHolderName}</dd>
                        <dt className="text-muted-foreground">Bank</dt>
                        <dd className="break-words">
                          {method.bankName}
                          {method.branch ? ` · ${method.branch}` : ""}
                        </dd>
                        <dt className="text-muted-foreground">Account</dt>
                        <dd className="break-all font-mono">{method.accountNumber}</dd>
                        <dt className="text-muted-foreground">IFSC</dt>
                        <dd className="font-mono">{method.ifsc}</dd>
                      </>
                    ) : null}
                    {method.instructions ? (
                      <>
                        <dt className="text-muted-foreground">Note</dt>
                        <dd className="break-words">{method.instructions}</dd>
                      </>
                    ) : null}
                    <dt className="text-muted-foreground">Updated</dt>
                    <dd>
                      {formatDateTimeUtc(method.updatedAt)} by {method.updatedByName}
                    </dd>
                  </dl>

                  {method.hasQr ? (
                    // Read through our own origin after a `deposits: view` check.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/inr-qr?method=${encodeURIComponent(method.id)}&v=${encodeURIComponent(method.updatedAt)}`}
                      alt={`QR code for ${method.label}`}
                      className="size-32 rounded-xl border border-border bg-white object-contain p-1.5"
                    />
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <label className="flex items-center gap-2 text-sm" htmlFor={`method-enabled-${method.id}`}>
                      <Switch
                        id={`method-enabled-${method.id}`}
                        checked={method.enabled}
                        disabled={!allowed || pending}
                        onCheckedChange={(enabled) =>
                          run(() => setInrPaymentMethodEnabledAction({ id: method.id, enabled }))
                        }
                      />
                      Offered to customers
                    </label>
                    <Button variant="outline" size="sm" disabled={!allowed} onClick={() => setEditing(method)}>
                      <Pencil className="size-3.5" aria-hidden />
                      Edit
                    </Button>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <Sheet open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <SheetContent>
          {editing !== null ? (
            <MethodForm
              key={editing === "new" ? "new" : editing.id}
              method={editing === "new" ? null : editing}
              qrUploadAvailable={qrUploadAvailable}
              onDone={() => setEditing(null)}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </AdminSection>
  );
}

function MethodForm({
  method,
  qrUploadAvailable,
  onDone,
}: {
  method: AdminInrPaymentMethod | null;
  qrUploadAvailable: boolean;
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<InrPaymentMethodInput>({
    label: method?.label ?? "",
    type: method?.type ?? (qrUploadAvailable ? "upi_qr" : "upi"),
    upiId: method?.upiId ?? "",
    accountHolderName: method?.accountHolderName ?? "",
    bankName: method?.bankName ?? "",
    accountNumber: method?.accountNumber ?? "",
    ifsc: method?.ifsc ?? "",
    branch: method?.branch ?? "",
    instructions: method?.instructions ?? "",
  });
  const [qr, setQr] = useState<{ file: File; url: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const needsQr = methodNeedsQr(draft.type);
  const hasExistingQr = Boolean(method?.hasQr) && method?.type !== undefined && methodNeedsQr(method.type);
  const check = normaliseInrPaymentMethod(draft);
  const qrMissing = needsQr && !qr && !hasExistingQr;
  const set = (changes: Partial<InrPaymentMethodInput>) => setDraft((current) => ({ ...current, ...changes }));

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (!check.ok) return setError(check.message);
    if (qrMissing) return setError("Upload the QR code image for this method.");
    setError(null);
    startTransition(async () => {
      let qrKey: string | null = null;
      if (needsQr && qr) {
        try {
          const prepared = await prepareKycImage(qr.file, qr.file.name, "document");
          const target = await createInrQrUploadAction({
            contentType: prepared.contentType,
            byteSize: prepared.blob.size,
          });
          if (!target.ok || !target.upload) return setError(target.message);
          const response = await fetch(target.upload.url, {
            method: "PUT",
            headers: target.upload.headers,
            body: prepared.blob,
          });
          if (!response.ok) return setError("The QR image could not be uploaded. Try again.");
          qrKey = target.upload.key;
        } catch {
          return setError("The QR image could not be uploaded. Check your connection and try again.");
        }
      }
      const result = await saveInrPaymentMethodAction({ id: method?.id ?? null, method: draft, qrKey });
      if (!result.ok) return setError(result.message);
      toast.success(result.message);
      router.refresh();
      onDone();
    });
  }

  const types = INR_PAYMENT_METHOD_TYPES.filter((type) => qrUploadAvailable || !methodNeedsQr(type) || type === method?.type);

  return (
    <form onSubmit={save} className="flex min-h-0 flex-1 flex-col" noValidate>
      <SheetHeader>
        <SheetTitle>{method ? "Edit payment method" : "Add payment method"}</SheetTitle>
        <SheetDescription>
          Customers see exactly these details. Requests already made keep the details they were shown.
        </SheetDescription>
      </SheetHeader>
      <SheetBody className="space-y-4">
        <Field id="method-label" label="Name shown to customers" value={draft.label} placeholder="e.g. Main UPI QR" onChange={(label) => set({ label })} />

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Type</legend>
          <div className="grid grid-cols-2 gap-2">
            {types.map((type) => (
              <button
                key={type}
                type="button"
                aria-pressed={draft.type === type}
                onClick={() => set({ type: type as InrPaymentMethodType })}
                className={cn(
                  "min-h-11 rounded-xl border px-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  draft.type === type ? "border-brand bg-brand-soft font-medium" : "border-border hover:bg-secondary/60",
                )}
              >
                {INR_PAYMENT_METHOD_TYPE_LABELS[type]}
              </button>
            ))}
          </div>
        </fieldset>

        {methodNeedsUpi(draft.type) ? (
          <Field id="method-upi" label="UPI ID" value={draft.upiId ?? ""} placeholder="business@bank" mono onChange={(upiId) => set({ upiId })} />
        ) : null}

        {needsQr ? (
          <div className="space-y-1.5">
            <Label htmlFor="method-qr">QR code image</Label>
            {qr ? (
              // A local blob: URL — nothing to optimise.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr.url} alt="New QR code" className="size-32 rounded-xl border border-border bg-white object-contain p-1.5" />
            ) : hasExistingQr && method ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/inr-qr?method=${encodeURIComponent(method.id)}&v=${encodeURIComponent(method.updatedAt)}`}
                alt="Current QR code"
                className="size-32 rounded-xl border border-border bg-white object-contain p-1.5"
              />
            ) : null}
            <label
              htmlFor="method-qr"
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-border px-3.5 py-2.5 text-sm text-muted-foreground hover:bg-secondary/60 focus-within:outline-2 focus-within:outline-ring"
            >
              <ImageIcon className="size-4 shrink-0" aria-hidden />
              {qr || hasExistingQr ? "Replace QR image" : "Upload QR image"}
            </label>
            <input
              ref={fileRef}
              id="method-qr"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
                  setError("Use a JPEG, PNG or WebP image.");
                  event.target.value = "";
                  return;
                }
                if (qr) URL.revokeObjectURL(qr.url);
                setQr({ file, url: URL.createObjectURL(file) });
              }}
            />
          </div>
        ) : null}

        {draft.type === "bank" ? (
          <>
            <Field id="method-holder" label="Account holder name" value={draft.accountHolderName ?? ""} onChange={(accountHolderName) => set({ accountHolderName })} />
            <Field id="method-bank" label="Bank name" value={draft.bankName ?? ""} onChange={(bankName) => set({ bankName })} />
            <Field id="method-account" label="Account number" value={draft.accountNumber ?? ""} mono inputMode="numeric" onChange={(accountNumber) => set({ accountNumber: accountNumber.replace(/\D/g, "") })} />
            <Field id="method-ifsc" label="IFSC code" value={draft.ifsc ?? ""} mono onChange={(ifsc) => set({ ifsc: ifsc.toUpperCase() })} />
            <Field id="method-branch" label="Branch (optional)" value={draft.branch ?? ""} onChange={(branch) => set({ branch })} />
          </>
        ) : null}

        <Field
          id="method-instructions"
          label="Note for customers (optional)"
          value={draft.instructions ?? ""}
          placeholder="e.g. Use IMPS for instant credit."
          onChange={(instructions) => set({ instructions })}
        />

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </SheetBody>
      <SheetFooter>
        <Button type="submit" variant="brand" size="lg" block disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {pending ? "Saving…" : method ? "Save changes" : "Add payment method"}
        </Button>
        <Button type="button" variant="ghost" size="lg" block disabled={pending} onClick={onDone}>
          Cancel
        </Button>
      </SheetFooter>
    </form>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  placeholder,
  mono,
  inputMode,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        autoComplete="off"
        spellCheck={false}
        inputMode={inputMode}
        placeholder={placeholder}
        className={cn("text-base", mono && "font-mono")}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

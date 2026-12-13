"use client";

import { useState } from "react";
import Link from "next/link";
import { Eye, EyeOff, Plus, Save, Trash2 } from "lucide-react";

import { DetailCard } from "@/components/admin/shared/detail-list";
import { useAdminAction } from "@/components/admin/shared/use-admin-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { canManage } from "@/lib/admin-permissions";
import { useAdminStore } from "@/lib/admin-store";
import {
  MAX_INR_PRESETS,
  customerCurrencyModeFor,
  depositOptionsRefusal,
  type DepositOptions,
} from "@/lib/deposit-options";

import { updateDepositOptionsAction } from "@/app/admin/actions";

/**
 * Deposit methods: the USDT and INR switches and the INR amount presets.
 *
 * Its own card and its own save (`updateDepositOptionsAction`), like Customer
 * support: the value lives under `platform_settings.deposits.options`, a key
 * the general settings form never writes, so saving that form can neither
 * reset these switches nor smuggle in an unvalidated preset. The check here
 * only shapes the message; the server validates again and audits the change.
 */
export function DepositOptionsCard({ current }: { current: DepositOptions }) {
  const store = useAdminStore();
  const { run, pending } = useAdminAction();
  const allowed = canManage(store.session, "settings");

  const [usdtEnabled, setUsdtEnabled] = useState(current.usdtEnabled);
  const [inrEnabled, setInrEnabled] = useState(current.inrEnabled);
  // Amounts are edited as text so a half-typed value is not snapped away.
  const [presets, setPresets] = useState(
    current.inrPresets.map((preset) => ({ amount: String(preset.amount), visible: preset.visible })),
  );

  const draft = {
    usdtEnabled,
    inrEnabled,
    inrPresets: presets.map((preset) => ({
      amount: /^\d+$/.test(preset.amount.trim()) ? Number(preset.amount) : Number.NaN,
      visible: preset.visible,
    })),
  };
  const refusal = depositOptionsRefusal(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(current);
  const mode = customerCurrencyModeFor({ ...current, usdtEnabled, inrEnabled });

  return (
    <DetailCard
      title="Deposit methods"
      description="Which currencies customers can add funds in, and the INR amounts offered."
    >
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!allowed || refusal || !dirty) return;
          run(() => updateDepositOptionsAction({ options: draft }));
        }}
      >
        <div className="space-y-4">
          <SwitchRow
            id="deposit-usdt"
            label="USDT deposits (TRC-20)"
            hint="Off hides USDT on Add funds and refuses new USDT requests. Open requests and past deposits are untouched."
            checked={usdtEnabled}
            disabled={!allowed || pending}
            onChange={setUsdtEnabled}
          />
          <SwitchRow
            id="deposit-inr"
            label="INR deposits (UPI / bank)"
            hint="Customers pay to an enabled INR payment method and submit a UTR and screenshot; an operator approves each one."
            checked={inrEnabled}
            disabled={!allowed || pending}
            onChange={setInrEnabled}
          />
          <p className="rounded-lg bg-secondary/60 p-2.5 text-xs leading-relaxed text-muted-foreground">
            {!usdtEnabled && !inrEnabled
              ? "Both off: customers see that deposits are unavailable. "
              : null}
            Customers will see amounts in{" "}
            <strong className="font-medium text-foreground">
              {mode === "inr" ? "INR only" : "USDT with the INR equivalent"}
            </strong>
            . Balances are always held in USDT and INR deposits convert at the USDT deposit rate.
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">INR amount options</legend>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Shown as quick choices above the custom amount field. Hidden options are kept but not shown.
          </p>
          <ul className="space-y-2">
            {presets.map((preset, index) => (
              <li key={index} className="flex items-center gap-2">
                <Label htmlFor={`inr-preset-${index}`} className="sr-only">
                  Amount option {index + 1} in rupees
                </Label>
                <div className="relative min-w-0 flex-1">
                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
                    ₹
                  </span>
                  <Input
                    id={`inr-preset-${index}`}
                    inputMode="numeric"
                    autoComplete="off"
                    className="tabular pl-7"
                    value={preset.amount}
                    disabled={!allowed || pending}
                    onChange={(event) => {
                      const amount = event.target.value.replace(/\D/g, "").slice(0, 7);
                      setPresets((list) => list.map((p, i) => (i === index ? { ...p, amount } : p)));
                    }}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  disabled={!allowed || pending}
                  aria-pressed={preset.visible}
                  aria-label={preset.visible ? `Hide ₹${preset.amount} from customers` : `Show ₹${preset.amount} to customers`}
                  onClick={() =>
                    setPresets((list) => list.map((p, i) => (i === index ? { ...p, visible: !p.visible } : p)))
                  }
                >
                  {preset.visible ? <Eye className="size-4" aria-hidden /> : <EyeOff className="size-4 text-muted-foreground" aria-hidden />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={!allowed || pending}
                  aria-label={`Remove ₹${preset.amount}`}
                  onClick={() => setPresets((list) => list.filter((_, i) => i !== index))}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!allowed || pending || presets.length >= MAX_INR_PRESETS}
            onClick={() => setPresets((list) => [...list, { amount: "", visible: true }])}
          >
            <Plus className="size-4" aria-hidden />
            Add amount
          </Button>
        </fieldset>

        {refusal && dirty ? (
          <p className="text-xs text-destructive" role="alert">
            {refusal}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/admin/deposits/inr-methods"
            className="text-xs text-brand underline-offset-2 hover:underline"
          >
            Manage INR payment methods
          </Link>
          <Button type="submit" variant="brand" size="sm" disabled={!allowed || pending || !!refusal || !dirty}>
            <Save className="size-4" aria-hidden />
            Save deposit methods
          </Button>
        </div>
      </form>
    </DetailCard>
  );
}

function SwitchRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor={id} className="font-normal">
          {label}
        </Label>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} className="shrink-0" />
    </div>
  );
}

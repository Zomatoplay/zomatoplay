"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ImageIcon, IndianRupee, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AdminSection } from "@/components/admin/layout/admin-shell";
import { AdminStatCard, AdminStatGrid } from "@/components/admin/shared/admin-stat-card";
import { ConfirmActionDialog } from "@/components/admin/shared/confirm-action-dialog";
import {
  DataCard,
  DataCardRow,
  DataTable,
  PrimaryCell,
  type DataTableColumn,
} from "@/components/admin/shared/data-table";
import { DetailList, DetailRow } from "@/components/admin/shared/detail-list";
import type { FilterOption } from "@/components/admin/shared/filter-bar";
import {
  AdminListBody,
  AdminListControls,
  AdminListPager,
  useAdminListNavigation,
} from "@/components/admin/shared/admin-list-controls";
import { useAdminAction } from "@/components/admin/shared/use-admin-action";
import { EmptyState } from "@/components/shared/empty-state";
import { PrototypeNote } from "@/components/shared/notices";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { ADMIN_LIST_SPECS } from "@/constants/admin";
import { canManage } from "@/lib/admin-permissions";
import { useAdminStore } from "@/lib/admin-store";
import { formatInr, formatUsdt } from "@/lib/currency";
import { INR_PAYMENT_METHOD_TYPE_LABELS } from "@/lib/deposit-options";
import type { AdminListPage, AdminListQuery } from "@/types/admin";
import type {
  AdminInrDeposit,
  AdminInrDepositsSummary,
} from "@/server/services/inr-deposits.service";
import {
  approveInrDepositAction,
  rejectInrDepositAction,
  signInrScreenshotAction,
} from "@/app/admin/actions";
import { formatDateTime } from "@/utils/format";

/**
 * The INR deposit review queue.
 *
 * Every row is a customer's CLAIM — a UTR and a screenshot — not proof. The
 * operator checks the business account statement, then approves (credits the
 * USDT quoted on the request, once) or rejects with a reason the customer
 * sees. Nothing on this screen verifies a payment automatically.
 */

const SPEC = ADMIN_LIST_SPECS.inrDeposits;

const STATUS_LABELS: Record<string, string> = {
  all: "All",
  pending_verification: "Pending verification",
  awaiting_payment: "Waiting for payment",
  credited: "Credited",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

const SORT_OPTIONS: FilterOption<string>[] = [
  { value: "recent", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "amount", label: "Largest amount" },
];

const REJECTION_PRESETS = [
  "No matching payment found in the account.",
  "The amount received does not match the request.",
  "The UTR does not match any payment received.",
  "The screenshot is unclear or does not show the payment.",
];

const rupees = (value: number) => formatInr(value, { approximate: false, precise: true });

export function InrDepositsBrowser({
  page,
  query,
}: {
  page: AdminListPage<AdminInrDeposit> & { summary: AdminInrDepositsSummary };
  query: AdminListQuery;
}) {
  const store = useAdminStore();
  const { run } = useAdminAction();
  const nav = useAdminListNavigation(query, SPEC);
  const [approving, setApproving] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const allowed = canManage(store.session, "deposits");
  const { result, statusCounts, summary } = page;
  const rows = result.rows;

  const options: FilterOption<string>[] = SPEC.statuses.map((value) => ({
    value,
    label: STATUS_LABELS[value] ?? value,
    count: statusCounts[value] ?? 0,
  }));

  const approveTarget = rows.find((row) => row.id === approving);
  const rejectTarget = rows.find((row) => row.id === rejecting);
  const decidable = (row: AdminInrDeposit) => row.status === "pending_verification";
  const rejectable = (row: AdminInrDeposit) =>
    row.status === "pending_verification" || row.status === "awaiting_payment";

  async function openScreenshot(requestId: string) {
    setOpening(requestId);
    try {
      const response = await signInrScreenshotAction({ requestId });
      if (!response.ok || !response.url) {
        toast.error(response.message);
        return;
      }
      window.open(response.url, "_blank", "noopener,noreferrer");
    } catch {
      toast.error("The screenshot could not be opened.");
    } finally {
      setOpening(null);
    }
  }

  const screenshotButton = (row: AdminInrDeposit) =>
    row.hasScreenshot ? (
      <Button
        variant="outline"
        size="sm"
        disabled={opening === row.id}
        onClick={() => void openScreenshot(row.id)}
      >
        {opening === row.id ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ImageIcon className="size-3.5" aria-hidden />}
        View
      </Button>
    ) : (
      <span className="text-xs text-muted-foreground">{row.submittedAt ? "Not provided" : "—"}</span>
    );

  const utrCell = (row: AdminInrDeposit) =>
    row.utr ? (
      <span className="flex flex-col gap-0.5">
        <span className="break-all font-mono text-xs">{row.utr}</span>
        {row.duplicateUtrCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-warning">
            <AlertTriangle className="size-3" aria-hidden />
            Also on {row.duplicateUtrCount} other request{row.duplicateUtrCount === 1 ? "" : "s"}
          </span>
        ) : null}
      </span>
    ) : (
      <span className="text-xs text-muted-foreground">—</span>
    );

  const actions = (row: AdminInrDeposit, block = false) =>
    decidable(row) || rejectable(row) ? (
      <span className={block ? "flex gap-2" : "flex justify-end gap-1.5"}>
        {decidable(row) ? (
          <Button
            variant="brand"
            size="sm"
            className={block ? "flex-1" : undefined}
            disabled={!allowed}
            onClick={() => setApproving(row.id)}
          >
            Approve
          </Button>
        ) : null}
        <Button
          variant={block ? "outline" : "ghost"}
          size="sm"
          className={block ? "flex-1" : undefined}
          disabled={!allowed}
          onClick={() => setRejecting(row.id)}
        >
          Reject
        </Button>
      </span>
    ) : block ? null : (
      <span className="text-xs text-muted-foreground">—</span>
    );

  const columns: DataTableColumn<AdminInrDeposit>[] = [
    {
      id: "id",
      header: "Request",
      cell: (row) => <PrimaryCell title={<span className="font-mono">{row.id}</span>} subtitle={formatDateTime(row.createdAt)} />,
    },
    {
      id: "user",
      header: "Customer",
      cell: (row) => (
        <Link
          href={`/admin/users/${row.userId}`}
          className="block rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <PrimaryCell title={row.userName} subtitle={row.userDisplayId} />
        </Link>
      ),
    },
    {
      id: "amount",
      header: "INR",
      numeric: true,
      cell: (row) => <span className="font-medium">{rupees(row.amountInr)}</span>,
    },
    {
      id: "credit",
      header: "Credits",
      numeric: true,
      hideBelow: "xl",
      cell: (row) => (
        <span className="flex flex-col text-xs">
          <span>{formatUsdt(row.creditUsdt)}</span>
          <span className="text-muted-foreground">at ₹{row.rate.toFixed(2)}</span>
        </span>
      ),
    },
    {
      id: "method",
      header: "Method",
      hideBelow: "lg",
      cell: (row) => (
        <span className="flex flex-col text-xs">
          <span>{row.method.label}</span>
          <span className="text-muted-foreground">{INR_PAYMENT_METHOD_TYPE_LABELS[row.method.type]}</span>
        </span>
      ),
    },
    { id: "utr", header: "UTR", cell: utrCell },
    { id: "screenshot", header: "Screenshot", hideBelow: "lg", cell: screenshotButton },
    {
      id: "submitted",
      header: "Submitted",
      hideBelow: "xl",
      cell: (row) => (
        <span className="text-xs text-muted-foreground">
          {row.submittedAt ? formatDateTime(row.submittedAt) : "—"}
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => <StatusBadge kind="inrDeposit" status={row.status} />,
    },
    { id: "actions", header: "Actions", srOnlyHeader: true, numeric: true, cell: (row) => actions(row) },
  ];

  return (
    <AdminSection className="space-y-4">
      <PrototypeNote>
        No payment gateway is connected. Approve only after you have seen the payment arrive in the
        business account — a UTR or screenshot alone is not proof. Approval credits the USDT quoted on
        the request, once.
      </PrototypeNote>

      <AdminStatGrid className="md:grid-cols-2 xl:grid-cols-2">
        <AdminStatCard
          label="Pending verification"
          value={summary.pendingCount}
          icon={IndianRupee}
          tone={summary.pendingCount > 0 ? "warning" : "default"}
          hint={`${rupees(summary.pendingInr)} reported paid`}
        />
        <AdminStatCard
          label="Credited to date"
          value={rupees(summary.creditedInr)}
          tone="positive"
          hint="INR deposits approved"
        />
      </AdminStatGrid>
      <p className="-mt-2 text-xs text-muted-foreground">
        <Link href="/admin/deposits/inr-methods" className="text-brand underline-offset-2 hover:underline">
          Manage INR payment methods
        </Link>
      </p>

      <AdminListControls
        nav={nav}
        query={query}
        spec={SPEC}
        searchLabel="Search INR deposits"
        searchPlaceholder="Request ID, UTR, customer name, email or member ID"
        statusOptions={options}
        sortOptions={SORT_OPTIONS}
        statusLabel="Filter by INR deposit status"
      />

      <AdminListBody nav={nav}>
        <DataTable
          rows={rows}
          columns={columns}
          getRowKey={(row) => row.id}
          caption="INR deposits with amount, method, UTR, screenshot and status"
          empty={
            <EmptyState
              icon={IndianRupee}
              title="No matching INR deposits"
              description="No INR deposit matches the current search and filters."
            />
          }
          renderCard={(row) => (
            <DataCard>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-medium">{row.id}</p>
                  <Link href={`/admin/users/${row.userId}`} className="truncate text-xs text-brand">
                    {row.userName} · {row.userDisplayId}
                  </Link>
                </div>
                <StatusBadge kind="inrDeposit" status={row.status} />
              </div>
              <DataCardRow label="Amount">
                <span className="tabular font-medium">{rupees(row.amountInr)}</span>
              </DataCardRow>
              <DataCardRow label="Credits">
                <span className="tabular">
                  {formatUsdt(row.creditUsdt)} at ₹{row.rate.toFixed(2)}
                </span>
              </DataCardRow>
              <DataCardRow label="Method">{row.method.label}</DataCardRow>
              <DataCardRow label="UTR">{utrCell(row)}</DataCardRow>
              <DataCardRow label="Screenshot">{screenshotButton(row)}</DataCardRow>
              <DataCardRow label="Submitted">
                {row.submittedAt ? formatDateTime(row.submittedAt) : "—"}
              </DataCardRow>
              {row.rejectionReason ? <DataCardRow label="Reason">{row.rejectionReason}</DataCardRow> : null}
              {actions(row, true)}
            </DataCard>
          )}
        />
      </AdminListBody>

      <AdminListPager nav={nav} result={result} label="INR deposits" />

      <ConfirmActionDialog
        open={approving !== null}
        onOpenChange={(open) => !open && setApproving(null)}
        title="Approve and credit this deposit?"
        description={
          approveTarget ? (
            <>
              Confirm that{" "}
              <strong className="font-medium text-foreground">{rupees(approveTarget.amountInr)}</strong>{" "}
              with UTR <span className="font-mono">{approveTarget.utr}</span> has arrived in the account for{" "}
              {approveTarget.method.label}. This credits {approveTarget.userName}&rsquo;s wallet and cannot be
              undone here.
            </>
          ) : null
        }
        confirmLabel="Approve and credit"
        reason={{ label: "Note", placeholder: "Bank reference or anything worth recording" }}
        onConfirm={(note) => {
          if (!approving) return;
          run(() => approveInrDepositAction({ requestId: approving, note }));
          setApproving(null);
        }}
      >
        {approveTarget ? <CreditBreakdown row={approveTarget} /> : null}
      </ConfirmActionDialog>

      <ConfirmActionDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title="Reject this deposit?"
        description={
          rejectTarget ? (
            <>
              {rejectTarget.id} ({rupees(rejectTarget.amountInr)}) will be closed and nothing credited.{" "}
              {rejectTarget.userName} sees the reason.
            </>
          ) : null
        }
        confirmLabel="Reject deposit"
        destructive
        reason={{ label: "Reason for rejection", required: true, presets: REJECTION_PRESETS }}
        onConfirm={(reason) => {
          if (!rejecting) return;
          run(() => rejectInrDepositAction({ requestId: rejecting, reason }));
          setRejecting(null);
        }}
      />
    </AdminSection>
  );
}

/** What approval will do, so nothing is recomputed by hand. */
function CreditBreakdown({ row }: { row: AdminInrDeposit }) {
  return (
    <div className="rounded-xl border border-border bg-secondary/40 p-3">
      <DetailList columns={false} className="divide-y-0">
        <DetailRow label="Customer paid">
          <span className="tabular">{rupees(row.amountInr)}</span>
        </DetailRow>
        <DetailRow label="Quoted deposit rate">
          <span className="tabular">1 USDT = ₹{row.rate.toFixed(2)}</span>
        </DetailRow>
        <DetailRow label="Credited to wallet">
          <span className="tabular text-base font-semibold">{formatUsdt(row.creditUsdt)}</span>
        </DetailRow>
        {row.duplicateUtrCount > 0 ? (
          <DetailRow label="Warning">
            <span className="text-warning">
              This UTR is on {row.duplicateUtrCount} other request{row.duplicateUtrCount === 1 ? "" : "s"}.
            </span>
          </DetailRow>
        ) : null}
      </DetailList>
    </div>
  );
}

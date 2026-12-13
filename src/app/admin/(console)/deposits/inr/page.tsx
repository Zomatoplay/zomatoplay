import { Suspense } from "react";

import { AdminHeader } from "@/components/admin/layout/admin-header";
import { AdminPage } from "@/components/admin/layout/admin-shell";
import { AdminListSkeleton } from "@/components/admin/shared/admin-skeleton";
import { PermissionGate } from "@/components/admin/shared/permission-gate";
import { InrDepositsBrowser } from "@/components/admin/money/inr-deposits-view";
import { ADMIN_LIST_SPECS } from "@/constants/admin";
import { parseAdminListQuery, type RawSearchParams } from "@/lib/admin-list-query";
import { getAdminInrDepositsPage } from "@/server/services/inr-deposits.service";

export const metadata = { title: "INR deposits" };

/**
 * INR deposits waiting for a person: customers' UTRs and screenshots, checked
 * against the business account and approved (credited once) or rejected.
 * Paged in Postgres with the URL as state (§15.5a); the header and the gate
 * render before the rows stream.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const query = parseAdminListQuery(await searchParams, ADMIN_LIST_SPECS.inrDeposits);

  return (
    <>
      <AdminHeader
        title="INR deposits"
        description="UPI and bank payments customers reported. Verify each against the business account before approving."
      />
      <AdminPage>
        <PermissionGate permission="deposits">
          <Suspense
            key={`${query.page}|${query.search}|${query.status}|${query.sort}`}
            fallback={<AdminListSkeleton label="Loading INR deposits" />}
          >
            <InrDepositsList query={query} />
          </Suspense>
        </PermissionGate>
      </AdminPage>
    </>
  );
}

async function InrDepositsList({ query }: { query: ReturnType<typeof parseAdminListQuery> }) {
  const page = await getAdminInrDepositsPage(query);
  return <InrDepositsBrowser page={page} query={query} />;
}

import { AdminHeader } from "@/components/admin/layout/admin-header";
import { AdminPage } from "@/components/admin/layout/admin-shell";
import { PermissionGate } from "@/components/admin/shared/permission-gate";
import { InrPaymentMethodsView } from "@/components/admin/money/inr-payment-methods-view";
import { listInrPaymentMethodsForAdmin } from "@/server/services/inr-deposits.service";
import { isInrImageStorageAvailable } from "@/server/storage/inr-deposit-store";

export const metadata = { title: "INR payment methods" };

/**
 * Where customers send INR: UPI IDs, QR codes and bank accounts an operator
 * entered. Read in the page, not the layout (§4.2), so a save followed by
 * `router.refresh()` shows the new list at once.
 */
export default async function Page() {
  const methods = await listInrPaymentMethodsForAdmin();

  return (
    <>
      <AdminHeader
        title="INR payment methods"
        description="The UPI IDs, QR codes and bank accounts customers can pay INR deposits to."
      />
      <AdminPage>
        <PermissionGate permission="deposits">
          <InrPaymentMethodsView methods={methods} qrUploadAvailable={isInrImageStorageAvailable()} />
        </PermissionGate>
      </AdminPage>
    </>
  );
}

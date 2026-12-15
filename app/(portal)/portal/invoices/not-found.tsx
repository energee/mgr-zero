// An invoice link that is malformed, missing or another customer's leads back
// to Invoices; every other portal address uses app/(portal)/not-found.tsx.
import { NotFoundView } from "@/components/mgr/views/not-found";

export const metadata = { title: "Not found" };

export default function PortalInvoiceNotFound() {
  return (
    <NotFoundView
      message="There is nothing at this address for your account. It may have been removed, or the link may be wrong."
      backLabel="Back to Invoices"
      backHref="/portal/invoices"
    />
  );
}

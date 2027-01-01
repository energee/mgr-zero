import { isUuid } from "@/lib/uuid";
import { qboCompanyName, toQboSyncViewProps, type QboHealth, type QboSyncStatus } from "@/lib/mgr/accounting-view";
import { numberedHistoryPage, pageNumber, pageSize, type NumberedHistoryPage, type HistoryRow } from "@/lib/mgr/history-page";
import { InvoicesView } from "@/components/mgr/views/invoices";
import { invoicesHref, invoiceStatusOptions, toInvoiceListRow, type InvoiceFilter, type InvoiceListRecord } from "@/lib/mgr/invoices-view";
import { getActiveBrewery } from "@/lib/brewery";
import { connectionStateLabel } from "@/lib/mgr/labels";
import { buildContext } from "@/lib/commands/context";
import { optionalPageQuery, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { QboSyncButton } from "@/app/(app)/settings/accounting/qbo-controls";
import { navTitle } from "@/lib/mgr/nav";
import { isQboConfigured } from "@/lib/qbo";
import { canRun } from "@/lib/commands/registry";
import { breweryDate } from "@/lib/date-format";
import { RecordPaymentForm } from "./[id]/payment-form";
import { unpaidInvoices } from "./invoice-data";

export const metadata = { title: navTitle("/invoices") };

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<{ page?: string | string[]; limit?: string | string[]; status?: string | string[]; customerId?: string | string[] }> }) {
  const [params, brewery] = await Promise.all([searchParams, getActiveBrewery()]);
  const currentPage = pageNumber(params.page);
  const limit = pageSize(params.limit);
  const status: InvoiceFilter | undefined = params.status === "unpaid" || params.status === "overdue" || params.status === "unsent" ? params.status : undefined;
  // ?customerId=<uuid> narrows list_invoices to one customer (#1585); a malformed one lists every customer.
  const customerId = typeof params.customerId === "string" && isUuid(params.customerId) ? params.customerId : undefined;
  const ctx = await buildContext(brewery.id);
  const canManage = brewery.roles.includes("admin") || brewery.roles.includes("sales");
  const [records, health, syncStatus, customer] = await Promise.all([
    runCommand("list_invoices", { page: currentPage, limit, status, customerId }, ctx) as Promise<NumberedHistoryPage<InvoiceListRecord & HistoryRow>>,
    canManage ? runCommand("get_qbo_connection", {}, ctx) as Promise<QboHealth> : null,
    canManage ? runCommand("get_qbo_sync_status", {}, ctx) as Promise<QboSyncStatus> : null,
    // The filter names its customer even when no invoice matches, as Orders does.
    customerId ? optionalPageQuery<{ customer: { name: string } }>("get_customer", { customerId }, ctx) : undefined,
  ]);
  const page = numberedHistoryPage(records, "/invoices", currentPage, limit, { customerId, status });
  const owed = canManage && (status === "unpaid" || status === "overdue")
    ? await unpaidInvoices(ctx, customerId, status, currentPage === 1 ? records : undefined) : undefined;
  const today = breweryDate(brewery.timeZone);
  return <InvoicesView pagination={page.pagination} backHref="/more" status={status} owed={owed} statusOptions={invoiceStatusOptions(true, customerId)}
    customer={customer && { name: customer.customer.name, clearHref: invoicesHref(undefined, status) }} recordPayment={canRun(ctx, "record_invoice_payment")
    ? row => <RecordPaymentForm invoiceId={row.id} balanceCents={row.paymentBalanceCents!} invoiceLabel={`${row.document.number} · ${row.customer}`} today={today} quickbooksConnected={Boolean(health?.connected)} />
    : null} rows={page.rows.map(invoice => ({
    ...toInvoiceListRow(invoice, brewery.roles, Boolean(health?.connected), brewery.timeZone), href: `/invoices/${invoice.id}`,
  }))} connection={health ? {
    connected: health.connected, detail: health.connected ? `Connected · ${qboCompanyName(health) ?? "verified company"}` : connectionStateLabel(health.state),
    configured: isQboConfigured(), reconnect: Boolean(health.connectionId),
    canConnect: brewery.roles.includes("admin"), connectHref: "/settings/accounting",
  } : undefined} sync={<QboSyncButton status={syncStatus ? toQboSyncViewProps(syncStatus, brewery.timeZone) : undefined} />} />;
}

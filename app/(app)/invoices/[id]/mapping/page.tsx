import { cache } from "react";
import { redirect } from "next/navigation";
import { E } from "@/components/mgr/e";
import { QboMappingsView, type MappingRow } from "@/components/mgr/views/qbo-mapping";
import { getActiveBrewery } from "@/lib/brewery";
import { deniedHref } from "@/lib/mgr/denied";
import { getInvoicePageData } from "../../invoice-data";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { QboMappingForm } from "@/app/(app)/settings/accounting/qbo-controls";
import { navTitle } from "@/lib/mgr/nav";
import { invoiceMappingRows, invoiceTitle } from "@/lib/mgr/invoice-view";
import { qboCompanyName, type QboHealth } from "@/lib/mgr/accounting-view";

const getMappingPageData = cache(async function getMappingPageData(id: string) {
  const brewery = await getActiveBrewery();
  if (!brewery.roles.includes("admin") && !brewery.roles.includes("sales")) redirect(deniedHref("Fix mapping", ["admin", "sales"]));
  return getInvoicePageData(id);
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getMappingPageData(id);
  return { title: navTitle("/invoices") };
}

type Snapshot = { invoice: Parameters<typeof invoiceTitle>[0] & { id: string; qbo_sync_status: string; customers: { id: string; name: string; qbo_customer_id: string | null; qbo_realm_id: string | null } | null }; lines: { kind: string }[]; hasPendingPush: boolean; pushNeverSent: boolean };
export default async function InvoiceMappingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, snapshot: data } = await getMappingPageData(id);
  const snapshot = data as Snapshot;
  const health = await runCommand("get_qbo_connection", {}, ctx) as QboHealth;
  const customer = snapshot.invoice.customers;
  const requirements = health.connected && health.realmId && !snapshot.hasPendingPush
    ? invoiceMappingRows(customer, snapshot.lines, health.realmId, health, brewery.roles.includes("admin")) : [];
  const rows: MappingRow[] = requirements.map(row => {
    if (row.key === "customer") return {
      id: row.key, label: customer?.name ?? row.title, kind: "customer", detail: row.detail,
      action: customer ? <QboMappingForm context="invoice" kind="customer" localId={customer.id} label={customer.name} currentId={null} /> : null,
    };
    let kind: MappingRow["kind"] = "beer_sales";
    if (row.key === "deposit") kind = "deposit";
    if (row.key === "one_way_fee") kind = "one_way_fee";
    return { id: row.key, label: row.title, kind, detail: row.detail,
      action: row.unavailable ? null : E.act("Open Accounting mappings", "attention", "/settings/accounting/mappings"),
    };
  });
  // A rejected push can require changing a saved customer, not just filling a blank.
  if (customer && health.connected && !snapshot.hasPendingPush && !requirements.some(row => row.key === "customer")) {
    rows.unshift({ id: "customer", label: customer.name, kind: "customer", currentId: customer.qbo_customer_id,
      action: <QboMappingForm context="invoice" kind="customer" localId={customer.id} label={customer.name} currentId={customer.qbo_customer_id} />,
    });
  }
  let empty = "No missing mappings for this document.";
  if (snapshot.hasPendingPush) empty = "MGR does not know whether the last push reached QuickBooks. Go back and retry it first.";
  if (snapshot.pushNeverSent) empty = "The waiting push keeps the mapping it started with. Go back and retry it first. If that reports a conflict, an Admin can start over.";
  if (!health.connected) empty = "Connect QuickBooks to review mappings for this document.";
  return <>
    <QboMappingsView title="Fix QuickBooks mapping" backLabel={invoiceTitle(snapshot.invoice)} backHref={`/invoices/${id}`} context="invoice" connected={health.connected} company={qboCompanyName(health)} sections={[{ empty, rows }]} />
    {health.connected && !snapshot.hasPendingPush && snapshot.invoice.qbo_sync_status === "push_failed" && !requirements.length && <>
      {E.info("QuickBooks can still refuse a saved mapping. Check the customer above, and have an Admin check the saved items in Accounting, before you push again.")}
      {brewery.roles.includes("admin") && E.nav("Review saved item mappings", "Verify the items for this QuickBooks company", "", undefined, "/settings/accounting/mappings")}
    </>}
  </>;
}

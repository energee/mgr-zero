import { QboMappingsView } from "@/components/mgr/views/qbo-mapping";
import { qboCompanyName, qboMappingScopeOptions, type QboMappingScope, type QboHealth } from "@/lib/mgr/accounting-view";
import { requireAdminContext } from "@/lib/brewery";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { QboMappingForm } from "../qbo-controls";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/settings/accounting/mappings") };

type Customer = { id: string; name: string; qbo_customer_id: string | null; qbo_realm_id: string | null };
type Vendor = { id: string; name: string; qbo_vendor_id: string | null; qbo_realm_id: string | null };
/** The Unmapped count includes one Beer Sales setting, never one per beer. */
export default async function QuickBooksMappingsPage({ searchParams }: { searchParams: Promise<{ show?: string | string[] }> }) {
  const [{ ctx }, params] = await Promise.all([requireAdminContext("Map to QuickBooks"), searchParams]);
  const scope: QboMappingScope = params.show === "unmapped" ? "unmapped" : "all";
  const lists = (input: { unmapped?: true }) => Promise.all([
    runCommand("list_customers", input, ctx) as Promise<Customer[]>,
    runCommand("list_vendors", input, ctx) as Promise<Vendor[]>,
  ]);
  const unmappedLists = lists({ unmapped: true });
  const [health, unmapped, [customers, vendors]] = await Promise.all([
    runCommand("get_qbo_connection", {}, ctx) as Promise<QboHealth>,
    unmappedLists,
    scope === "all" ? lists({}) : unmappedLists,
  ]);
  const company = `${qboCompanyName(health) ?? "QuickBooks company"} · Company ID ${health.realmId ?? "not available"}`;
  const brewerywide = [
    { title: "Beer sales", rows: [{ id: "beer_sales", label: "Beer Sales", kind: "beer_sales" as const, currentId: health.beerSalesItemId, detail: "One active non-inventory item for all beer invoices and credits", action: <QboMappingForm kind="beer_sales" label="Beer Sales" currentId={health.beerSalesItemId} connectionId={health.connectionId} company={company} /> }] },
    { title: "Receipt Bills", rows: [{ id: "purchase_account", label: "Purchase account", kind: "purchase_account" as const, currentId: health.purchaseAccountId, detail: "One brewery-wide QuickBooks account for receipt Bills", action: <QboMappingForm kind="purchase_account" label="receipt Bill purchase account" currentId={health.purchaseAccountId} /> }] },
    { title: "Returnable-keg deposits", rows: [{ id: "deposit", label: "Deposit and refund item", kind: "deposit" as const, currentId: health.depositItemId, detail: "One verified QuickBooks item for frozen keg charges and refunds", action: <QboMappingForm kind="deposit" label="returnable-keg deposits" currentId={health.depositItemId} /> }] },
    { title: "One-way kegs", rows: [{ id: "one_way_fee", label: "One-way keg fee item", kind: "one_way_fee" as const, currentId: health.oneWayFeeItemId, detail: "One verified QuickBooks item for the non-refundable one-way keg fee", action: <QboMappingForm kind="one_way_fee" label="one-way keg fees" currentId={health.oneWayFeeItemId} /> }] },
  ];
  const unmappedBrewerywide = brewerywide.filter(section => !section.rows[0].currentId);
  const unmappedCount = unmapped.reduce((sum, rows) => sum + rows.length, unmappedBrewerywide.length);
  const empty = (noun: string, one: string) => scope === "all" ? `No ${noun} yet` : `Every ${one} is mapped`;
  return <QboMappingsView title="QuickBooks mappings" backLabel="Accounting" backHref="/settings/accounting" connected={health.connected} company={company}
    scope={{ value: scope, options: qboMappingScopeOptions(unmappedCount, true) }} sections={[
    ...(scope === "all" ? brewerywide : unmappedBrewerywide),
    { title: "Customers", empty: empty("customers", "customer"), rows: customers.map(row => {
      const currentId = row.qbo_realm_id === health.realmId ? row.qbo_customer_id : null;
      return { id: row.id, label: row.name, kind: "customer", currentId, action: <QboMappingForm kind="customer" localId={row.id} label={row.name} currentId={currentId} /> };
    }) },
    { title: "Vendors", empty: empty("vendors", "vendor"), rows: vendors.map(row => {
      const currentId = row.qbo_realm_id === health.realmId ? row.qbo_vendor_id : null;
      return { id: row.id, label: row.name, kind: "vendor", currentId, action: <QboMappingForm kind="vendor" localId={row.id} label={row.name} currentId={currentId} /> };
    }) },
  ]} />;
}

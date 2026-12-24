// app/(app)/purchase-orders/page.tsx — Work › POs: open purchase orders
// (list_purchase_orders; the Status pick's ?all=1 adds received and cancelled), each row naming
// its next action — Mark sent on a draft, Receive on a sent one — and opening
// its own page. New PO is new-po-form.tsx → create_purchase_order.
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ScopePick } from "@/components/mgr/scope-pick";
import { PurchaseOrdersView } from "@/components/mgr/views/purchase-orders";
import { workHrefsFor } from "@/components/mgr/work-tabs";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { purchaseOrderRow, toPurchaseOrdersViewProps } from "@/lib/mgr/purchase-orders-view";
import "@/lib/commands/all";
import { breweryDate } from "@/lib/date-format";
import { poNo } from "@/lib/mgr/doc-no";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/purchase-orders") };


type Po = { id: string; po_no: number; status: string; expected_on: string | null; ordered_on: string | null; closed_at: string | null; vendor_name: string | null; lines_open: number };

export default async function PurchaseOrdersPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const { all } = await searchParams;
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const pos = await runCommand("list_purchase_orders", { includeClosed: all === "1" }, ctx) as Po[];
  const today = breweryDate(brewery.timeZone);

  return (
    <PurchaseOrdersView
      model={toPurchaseOrdersViewProps({
        title: "Purchase orders",
        includeClosed: all === "1",
        rows: pos.map(po => ({ ...purchaseOrderRow(po, today), title: `${poNo(po.po_no)} · ${po.vendor_name ?? "—"}` })),
      })}
      createAction={<Button size="sm" asChild><Link href="/purchase-orders/new">New PO</Link></Button>}
      workHrefs={workHrefsFor(brewery.roles)}
      filter={<ScopePick label="Status" value={all === "1" ? "all" : "open"} options={[
        { value: "open", label: "Open", href: "/purchase-orders" },
        { value: "all", label: "All", href: "/purchase-orders?all=1" },
      ]} />}
    />
  );
}

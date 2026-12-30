// app/(app)/purchase-orders/[id]/edit/page.tsx — Edit PO (#1584): a draft
// purchase order opens the shared New PO form on its saved vendor, expected
// date and lines, and saves through update_purchase_order. A sent or closed
// order returns to its page before the pickers load. The brewery's label
// prices (get_brewery) feed the form's label break note.
import { cache } from "react";
import { redirect } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { orNotFound } from "@/lib/mgr/not-found";
import { breweryDate } from "@/lib/date-format";
import { poNo } from "@/lib/mgr/doc-no";
import { dollarsInput } from "@/lib/mgr/money";
import type { LabelPrices, PoContract } from "@/lib/mgr/new-po-view";
import { NewPoForm, type PoMaterial } from "../../new-po-form";
import "@/lib/commands/all";

type Po = {
  id: string; po_no: number; vendor_id: string; status: string; expected_on: string | null;
  lines: { material_id: string; qty_ordered: number; unit_cost_cents: number | null; expected_lot_code: string | null; contract_id: string | null }[];
};
type Vendor = { id: string; name: string; active: boolean; lead_time_days: number | null; contracts: PoContract[] };

const getEditPoData = cache(async function getEditPoData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "update_purchase_order", "Edit PO");
  const po = await orNotFound(runPageQuery("get_purchase_order", { poId: id }, ctx)) as Po;
  return { brewery, ctx, po, title: `Edit ${poNo(po.po_no)}` };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { title } = await getEditPoData(id);
  return { title };
}

export default async function EditPurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, po, title } = await getEditPoData(id);
  if (po.status !== "draft") redirect(`/purchase-orders/${po.id}`);
  const [vendors, allMaterials, brewerySettings] = await Promise.all([
    runPageQuery("list_vendors_and_contracts", {}, ctx) as Promise<Vendor[]>,
    runPageQuery("list_materials", { includeInactive: true }, ctx) as Promise<(PoMaterial & { active: boolean })[]>,
    runPageQuery("get_brewery", {}, ctx) as Promise<LabelPrices>,
  ]);
  // Only the three label prices reach the client form, not the whole brewery row.
  const { label_price_per_1000_cents, label_break_qty, label_break_price_per_1000_cents } = brewerySettings;
  const labelPrices = { label_price_per_1000_cents, label_break_qty, label_break_price_per_1000_cents };
  // The draft's own vendor stays choosable even if it was since made inactive.
  const choosable = vendors.filter(vendor => vendor.active || vendor.id === po.vendor_id);
  // So do its own materials, marked inactive as the contract form marks them (contractMaterialOptions).
  const onDraft = new Set(po.lines.map(line => line.material_id));
  const materials = allMaterials.filter(material => material.active || onDraft.has(material.id))
    .map(material => material.active ? material : { ...material, name: `${material.name} · inactive` });
  return <NewPoForm vendors={choosable.map(({ id, name, lead_time_days }) => ({ id, name, lead_time_days }))}
    contracts={vendors.flatMap(vendor => vendor.contracts)} materials={materials} today={breweryDate(brewery.timeZone)} labelPrices={labelPrices}
    draft={{
      id: po.id, title, vendorId: po.vendor_id, expectedOn: po.expected_on ?? "",
      lines: po.lines.map(line => ({ materialId: line.material_id, qty: String(line.qty_ordered), cost: dollarsInput(line.unit_cost_cents), lot: line.expected_lot_code ?? "", contractId: line.contract_id })),
    }} />;
}

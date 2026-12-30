// app/(app)/purchase-orders/new/page.tsx — New PO. Planning's Order link names a
// vendor, material and quantity in the address, which the form starts with (#2519).
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { NewPoForm, type PoMaterial } from "../new-po-form";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { breweryDate } from "@/lib/date-format";
import type { PoContract } from "@/lib/mgr/new-po-view";

export const metadata = { title: navTitle("/purchase-orders/new") };

type Param = string | string[] | undefined;
const single = (value: Param) => typeof value === "string" ? value : undefined;

export default async function NewPurchaseOrderPage({ searchParams }: { searchParams: Promise<{ vendor?: Param; material?: Param; qty?: Param }> }) {
  const [params, brewery] = await Promise.all([searchParams, getActiveBrewery()]);
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "create_purchase_order", "New PO");
  // Vendors with their contracts: a line prefills its cost from the one contract in force (#1507).
  const [vendors, materials] = await Promise.all([
    runPageQuery("list_vendors_and_contracts", {}, ctx) as Promise<{ id: string; name: string; active: boolean; lead_time_days: number | null; contracts: PoContract[] }[]>,
    runPageQuery("list_materials", {}, ctx) as Promise<PoMaterial[]>,
  ]);
  const start = { vendor: single(params.vendor), material: single(params.material), qty: single(params.qty) };
  // The router keeps the form when only the address changes; the key opens it afresh on another shortage.
  return <NewPoForm key={JSON.stringify(start)} start={start} vendors={vendors.filter(vendor => vendor.active).map(({ id, name, lead_time_days }) => ({ id, name, lead_time_days }))} contracts={vendors.flatMap(vendor => vendor.contracts)} materials={materials} today={breweryDate(brewery.timeZone)} />;
}

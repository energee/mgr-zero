import { RefusedReturnStatusView } from "@/components/mgr/views/refused-return";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery } from "@/lib/mgr/page-query";
import { canRun } from "@/lib/commands/registry";
import { orNotFound } from "@/lib/mgr/not-found";
import type { ReturnSource } from "@/lib/commands/orders";
import "@/lib/commands/all";
import { RefusedReturnForm } from "./return-form";
import { navTitle } from "@/lib/mgr/nav";
import { cache } from "react";
import { refusedReturnPolicy } from "@/lib/mgr/fulfillment-workflow";

const getReturnData = cache(async function getReturnData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const stop = await orNotFound(runPageQuery("get_delivery_stop", { deliveryId: id }, ctx, "this refused return")) as {
    delivery: { routes: { id: string } }; invoice: { id: string } | null;
  };
  return { ctx, stop };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getReturnData(id);
  return { title: navTitle("/work/deliveries") };
}

type Outstanding = { order_line_id: string; sku_id: string; sku_name: string; outstanding_qty: number; customer_name: string; needs_credit: boolean };
export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, stop } = await getReturnData(id);
  const lines = await runPageQuery("list_refused_returns", { deliveryId: id }, ctx, "this refused return") as Outstanding[];
  const policy = refusedReturnPolicy(lines);
  const backHref = `/work/deliveries/${id}`;
  if (!policy.outstanding) return <RefusedReturnStatusView backHref={backHref} />;
  if (policy.credit) return <RefusedReturnStatusView invoiceNow backHref={backHref} returnHref={stop.invoice && canRun(ctx, "return_shipment") ? `/invoices/${stop.invoice.id}/return?refusedDeliveryId=${id}` : null} />;
  if (!canRun(ctx, "check_in_refused_return")) return <RefusedReturnStatusView checkInRequired backHref={backHref} />;
  const [sources, locations, bins] = await Promise.all([
    runPageQuery("get_invoice_return_sources", { deliveryId: id }, ctx) as Promise<ReturnSource[]>,
    runPageQuery("list_locations", {}, ctx) as Promise<{ id: string; name: string }[]>,
    runPageQuery("list_bins", {}, ctx) as Promise<{ id: string; name: string; location_id: string }[]>,
  ]);
  // Refused beer usually returns to where it shipped from; preselect that location when every source agrees.
  const shippedFrom = [...new Set(sources.map((s) => s.location_id))];
  return <RefusedReturnForm deliveryId={id} routeId={stop.delivery.routes.id} model={{ title: `Check in · ${lines[0].customer_name}`, backHref, locationId: shippedFrom.length === 1 ? shippedFrom[0] : "",
    locations: locations.map((l) => ({ value: l.id, label: l.name })), bins: bins.map((b) => ({ value: b.id, label: b.name, locationId: b.location_id })),
    lines: lines.map((l) => ({ id: l.order_line_id, name: l.sku_name, outstanding: Number(l.outstanding_qty), sources: sources.filter((s) => s.sku_id === l.sku_id).map((s) => ({ id: s.id, label: `${s.lots?.code ?? "No lot"} · ${s.bins?.name ?? "Bin"}`, returnable: s.qty_returnable, packageType: s.package_type })) })),
  }} />;
}

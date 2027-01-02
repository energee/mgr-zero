import { cache } from "react";
import { redirect } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { getOrderPageData, getOrderShipSources } from "../../order-data";
import { KeptEntries } from "@/components/mgr/kept-entries";
import { ShipForm, type ShippingSnapshot } from "../ship-form";
import { ShipmentDoneView } from "@/components/mgr/views/shipment-done";
import { toShipmentDoneViewProps } from "@/lib/mgr/shipment-done-view";
import type { KegShortage } from "@/lib/mgr/keg-fleet-view";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { stepRedirect, type OrderStatus } from "@/lib/mgr/order-status";

type Snapshot = { order: ShippingSnapshot["order"] & { status: OrderStatus; needs_restock: boolean }; lines: ShippingSnapshot["lines"]; events: { event: string; payload: { warnings?: KegShortage[] } }[]; shipment: { id: string; invoice_timing: "now" | "on_delivery"; deliveries: unknown[]; invoices: { id: string; invoice_no: number | null }[] } | null };

const getShipPageData = cache(async function getShipPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "ship_order");
  const { snapshot } = await getOrderPageData(id);
  return { ctx, brewery, snapshot: snapshot as Snapshot };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { snapshot: { order, shipment } } = await getShipPageData(id);
  if (order.kind !== "wholesale") redirect(`/orders/${order.id}`);
  if (!(order.status === "shipped" && shipment)) {
    const away = stepRedirect("ship_order", order);
    if (away) redirect(away);
    await getOrderShipSources(id);
  }
  return { title: navTitle("/orders") };
}

export default async function ShipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, brewery, snapshot } = await getShipPageData(id);
  const { order, lines, events, shipment } = snapshot;
  const canReturn = canRun(ctx, "return_shipment");
  const locations = await runPageQuery("list_locations", {}, ctx) as ShippingSnapshot["locations"];
  if (order.kind !== "wholesale") redirect(`/orders/${order.id}`);
  if (order.status === "shipped" && shipment) {
    const shipped = events.find(event => event.event === "shipped")?.payload;
    // The shipment's own invoice (at most one: invoices.shipment_id is unique),
    // as the order page reads it; an imported historical order has no shipped event to name it.
    const invoice = shipment.invoices[0] ?? null;
    // A delivery order on no route yet offers Add to route; a pickup never goes on one.
    const routeHref = !order.pickup && shipment.deliveries.length === 0 ? `/routes/new?add=${shipment.id}` : undefined;
    return <ShipmentDoneView model={toShipmentDoneViewProps({ order, lines, canReturn, warnings: shipped?.warnings, invoice, invoiceTiming: shipment.invoice_timing, invoiceHref: invoice ? `/invoices/${invoice.id}` : undefined, routeHref, backHref: `/orders/${order.id}` })} />;
  }
  const away = stepRedirect("ship_order", order);
  if (away) redirect(away);
  const available = await getOrderShipSources(id);
  // The order page offers Cancel on a customer's order to whoever may sell (order-detail.tsx).
  return <KeptEntries form="ship" recordId={order.id}><ShipForm snapshot={{ order, lines, locations, backHref: `/orders/${order.id}` }} available={available} timeZone={brewery.timeZone} canCancel={canRun(ctx, "confirm_order")} canReturn={canReturn} /></KeptEntries>;
}

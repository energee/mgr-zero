import { cache } from "react";
import { redirect } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { getOrderPageData, getOrderShipSources } from "../../order-data";
import { KeptEntries } from "@/components/mgr/kept-entries";
import { ShipForm, type ShippingSnapshot } from "../ship-form";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { stepRedirect, type OrderStatus } from "@/lib/mgr/order-status";

const getCompletePageData = cache(async function getCompletePageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "ship_order");
  const [{ snapshot }, available] = await Promise.all([getOrderPageData(id), getOrderShipSources(id)]);
  return { ctx, brewery, snapshot, available };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getCompletePageData(id);
  return { title: navTitle("/orders") };
}

export default async function CompleteTransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, brewery, snapshot, available } = await getCompletePageData(id);
  const { order, lines } = snapshot as { order: ShippingSnapshot["order"] & { status: OrderStatus; needs_restock: boolean }; lines: ShippingSnapshot["lines"] };
  const locations = await runPageQuery("list_locations", {}, ctx) as ShippingSnapshot["locations"];
  if (order.kind !== "taproom_transfer") redirect(`/orders/${order.id}`);
  const away = stepRedirect("ship_order", order);
  if (away) redirect(away);
  return <KeptEntries form="ship" recordId={order.id}><ShipForm snapshot={{ order, lines, locations, backHref: `/orders/${order.id}` }} available={available} timeZone={brewery.timeZone} canCancel={canRun(ctx, "cancel_order")} /></KeptEntries>;
}

// Authorized saved-draft route: non-drafts return to detail before edit options load.
import { cache } from "react";
import { redirect } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { getOrderPageData } from "../../order-data";
import { toSkuOptions } from "@/lib/order-form-rules";
import { docNo, orderParty } from "@/lib/mgr/doc-no";
import { breweryDate } from "@/lib/date-format";
import { KeptEntries } from "@/components/mgr/kept-entries";
import { EditDraftForm } from "../edit-draft-form";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { stepRedirect, type OrderStatus } from "@/lib/mgr/order-status";

const getEditPageData = cache(async function getEditPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "update_draft_order", "Edit draft");
  return getOrderPageData(id);
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getEditPageData(id);
  return { title: navTitle("/orders") };
}

type Draft = { id: string; order_no: number | null; status: OrderStatus; kind: "wholesale" | "taproom_transfer"; customer_id: string | null; sale_channel_id: string | null; ship_to_id: string | null; requested_ship_date: string | null; po_number: string | null; pickup: boolean; customers: { name: string } | null; to_location: { name: string } | null };
type Line = { id: string; sku_id: string; qty_ordered: number; skus: { name: string } | null };
type Sku = { id: string; name: string; brands: { name: string; alias: string | null } | null; formats: { name: string } | null };

export default async function EditDraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, snapshot } = await getEditPageData(id);
  const { order, lines } = snapshot as { order: Draft; lines: Line[] };
  const away = stepRedirect("update_draft_order", order);
  if (away) redirect(away);
  const customer = order.customer_id ? await runPageQuery("get_customer", { customerId: order.customer_id }, ctx) as { customer: { sale_channel_id: string }; shipTos: { id: string; label: string }[] } : null;
  const skuRows = await runPageQuery("list_skus", { active: true, ...(order.kind === "wholesale" && order.sale_channel_id ? { saleChannelId: order.sale_channel_id } : {}) }, ctx) as Sku[];
  const skus = toSkuOptions(skuRows);
  return <KeptEntries form="edit-draft" recordId={order.id}><EditDraftForm orderId={order.id} expectedLines={Object.fromEntries(lines.map(line => [line.id, Number(line.qty_ordered)]))} model={{ title: docNo("ORD", order.order_no, "Order"), kind: order.kind,
    customer: orderParty(order), shipToId: order.ship_to_id ?? "", shipTos: customer?.shipTos ?? [],
    requestedShipDate: order.requested_ship_date ?? "", today: breweryDate(brewery.timeZone), poNumber: order.po_number ?? "", pickup: order.pickup, skus,
    lines: lines.map(line => ({ skuId: line.sku_id, qty: String(line.qty_ordered) })), backHref: `/orders/${order.id}` }} /></KeptEntries>;
}

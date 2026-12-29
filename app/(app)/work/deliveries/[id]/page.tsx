// app/(app)/work/deliveries/[id]/page.tsx — Confirm delivery: one stop, its
// shipped lines and invoice timing (or, for a transfer stop, the destination
// and picked lines). The shared surface confirms delivery/refusal or leaves an
// unattempted stop for later through delivered-form.tsx's command adapter,
// which returns to the route. Received by starts from the ship-to's earlier
// signers. Today's delivery_next row and the route's Deliver land here.
import { ConfirmDeliveryView, type DeliveryReadout } from "@/components/mgr/views/confirm-delivery";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { recordEmptiesHref } from "@/lib/mgr/record-empties-link";
import { refusedReturnHref } from "@/lib/mgr/refused-return-link";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { docNo } from "@/lib/mgr/doc-no";
import { orNotFound } from "@/lib/mgr/not-found";
import { deliveryOutcomeLabel, type DeliveryOutcome } from "@/lib/mgr/order-status";
import { deliveryBlock } from "@/lib/mgr/fulfillment-workflow";
import type { ShipToSnapshot } from "@/lib/mgr/ship-to-view";
import { DeliveredForm } from "./delivered-form";
import { cache } from "react";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { title } = await getDeliveryData(id);
  return { title };
}

type Stop = {
  delivery: {
    id: string; stop_no: number; delivered_at: string | null; signed_by: string | null; outcome: DeliveryOutcome | null;
    routes: { id: string; name: string | null; delivery_date: string; driver_user_id: string | null; departed_at: string | null } | null;
    shipments: { invoice_timing: "now" | "on_delivery"; orders: { order_no: number | null; note: string | null; customers: { id: string; name: string } | null; ship_tos: ShipToSnapshot | null } } | null;
    stock_transfers: { id: string; transfer_no: number | null; status: string; to_location: { name: string } | null } | null;
  };
  /** name is "Brand · Format" for an order line, alias its brand's alias (get_delivery_stop). */
  lines: { id: string; name: string; alias?: string; qty: number; refused?: number }[];
  invoice: { id: string; invoice_no: number | null } | null;
  signers: string[];
};
const getDeliveryData = cache(async function getDeliveryData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const stop = await orNotFound(runCommand("get_delivery_stop", { deliveryId: id }, ctx) as Promise<Stop>);
  return { ctx, stop, title: `${stop.delivery.routes?.name ?? "Route"} · Stop ${stop.delivery.stop_no}` };
});


export default async function DeliveryStopPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, stop: { delivery, lines, invoice, signers }, title } = await getDeliveryData(id);
  const order = delivery.shipments?.orders;
  const transfer = delivery.stock_transfers;
  const timing = transfer ? "None · stock transfer" : delivery.shipments?.invoice_timing === "on_delivery" ? "On delivery · saved" : "At ship";
  const heading = transfer
    ? `${docNo("TRF", transfer.transfer_no, "Transfer")} · ${transfer.to_location?.name ?? "destination"}`
    : (order?.customers?.name ?? "Customer");
  const blockedBy = deliveryBlock(delivery, ctx);
  let readout: DeliveryReadout | undefined;
  if (delivery.delivered_at) {
    readout = {
      kind: "delivered", receivedBy: delivery.signed_by ?? "", outcome: deliveryOutcomeLabel(delivery.outcome),
      transfer: Boolean(transfer), billedAtShip: delivery.shipments?.invoice_timing === "now", transferStatus: transfer?.status, transferHref: transfer ? `/transfers/${transfer.id}` : undefined,
      invoice: invoice || delivery.outcome !== "refused" ? docNo("INV", invoice?.invoice_no ?? null, "Delivered") : null,
      refused: Boolean(delivery.outcome && delivery.outcome !== "delivered"),
      checkInHref: refusedReturnHref(ctx, delivery.id, delivery.shipments?.invoice_timing) ?? null,
      emptiesHref: recordEmptiesHref(ctx, order?.customers?.id, `/work/deliveries/${delivery.id}`),
    };
  } else if (blockedBy === "route_not_departed") {
    readout = { kind: "not_departed" };
  } else if (blockedBy === "warehouse_role_required") {
    readout = { kind: "no_permission" };
  } else if (blockedBy === "not_assigned_driver") {
    readout = { kind: "not_assigned" };
  }
  return (
    <ConfirmDeliveryView
      model={{
        backTo: delivery.routes?.name ?? "Route",
        backHref: delivery.routes ? `/routes/${delivery.routes.id}` : "/routes",
        title,
        heading,
        shipTo: transfer ? undefined : order?.ship_tos ?? null,
        note: order?.note?.trim() || undefined,
        invoiceTiming: timing,
        lines: lines.map((l) => {
          const refused = transfer && delivery.outcome === "refused" ? l.qty : (l.refused ?? 0);
          return { key: l.id, title: l.name, alias: l.alias, qty: delivery.delivered_at ? `${l.qty - refused} accepted · ${refused} refused` : String(l.qty) };
        }),
      }}
      readout={readout}
      action={!readout && delivery.routes && <DeliveredForm routeId={delivery.routes.id} deliveryId={delivery.id} transfer={Boolean(transfer)} signers={signers} lines={lines.map((l) => ({ key: l.id, title: l.name, qty: String(l.qty) }))} />}
    />
  );
}

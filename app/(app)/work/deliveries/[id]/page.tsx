// app/(app)/work/deliveries/[id]/page.tsx — Confirm delivery: one stop, its
// shipped lines and invoice timing (or, for a transfer stop, the destination
// and picked lines). The shared surface confirms delivery/refusal or leaves an
// unattempted stop for later through delivered-form.tsx's command adapter,
// which returns to the route. Received by starts from the ship-to's earlier
// signers. Today's delivery_next row and the route's Deliver land here. On a
// finished stop an Admin corrects beer marked refused by mistake
// (correct-refusal-form.tsx) while it is still outstanding.
import { ConfirmDeliveryView, type DeliveryReadout } from "@/components/mgr/views/confirm-delivery";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { formatDateTime } from "@/lib/date-format";
import { fromTicks, toTicks } from "@/lib/mgr/quantity-input";
import { recordEmptiesHref } from "@/lib/mgr/record-empties-link";
import { refusedReturnHref } from "@/lib/mgr/refused-return-link";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { docNo } from "@/lib/mgr/doc-no";
import { orNotFound } from "@/lib/mgr/not-found";
import { deliveryOutcomeLabel, type DeliveryOutcome } from "@/lib/mgr/order-status";
import { deliveryBlock } from "@/lib/mgr/fulfillment-workflow";
import type { RecordedRefusalReason } from "@/lib/mgr/enums";
import { refusalCorrectionNote } from "@/lib/mgr/confirm-delivery-view";
import { andList } from "@/lib/mgr/submit-reason";
import type { ShipToSnapshot } from "@/lib/mgr/ship-to-view";
import { CorrectRefusalForm } from "./correct-refusal-form";
import { DeliveredForm } from "./delivered-form";
import { cache } from "react";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { title } = await getDeliveryData(id);
  return { title };
}

type Stop = {
  delivery: {
    id: string; stop_no: number; delivered_at: string | null; signed_by: string | null; outcome: DeliveryOutcome | null; needs_credit: boolean;
    refusal_reason: RecordedRefusalReason | null; refusal_note: string | null;
    routes: { id: string; name: string | null; delivery_date: string; driver_user_id: string | null; departed_at: string | null } | null;
    shipments: { invoice_timing: "now" | "on_delivery"; orders: { order_no: number | null; note: string | null; customers: { id: string; name: string } | null; ship_tos: ShipToSnapshot | null } } | null;
    stock_transfers: { id: string; transfer_no: number | null; status: string; to_location: { name: string } | null } | null;
  };
  /** name is "Brand · Format" for an order line, alias its brand's alias (get_delivery_stop); corrected is how much
   *  of the refusal was really delivered. */
  lines: { id: string; name: string; alias?: string; qty: number; refused?: number; corrected?: number }[];
  corrections: { id: string; created_at: string; reason: string; lines: { order_line_id: string; qty: number }[] }[];
  invoice: { id: string; invoice_no: number | null } | null;
  signers: string[];
};
const getDeliveryData = cache(async function getDeliveryData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const stop = await orNotFound(runCommand("get_delivery_stop", { deliveryId: id }, ctx, "this delivery stop") as Promise<Stop>);
  return { brewery, ctx, stop, title: `${stop.delivery.routes?.name ?? "Route"} · Stop ${stop.delivery.stop_no}` };
});


export default async function DeliveryStopPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, stop: { delivery, lines, corrections, invoice, signers }, title } = await getDeliveryData(id);
  const order = delivery.shipments?.orders;
  const transfer = delivery.stock_transfers;
  const timing = transfer ? "None · stock transfer" : delivery.shipments?.invoice_timing === "on_delivery" ? "On delivery · saved" : "At ship";
  const document = transfer ? docNo("TRF", transfer.transfer_no, "Transfer") : docNo("ORD", order?.order_no ?? null, "Order");
  const destination = transfer ? transfer.to_location?.name ?? "destination" : order?.customers?.name ?? "Customer";
  const heading = `${document} · ${destination}`;
  const blockedBy = deliveryBlock(delivery, ctx);
  const names = new Map(lines.map((l) => [l.id, l.name]));
  const stillRefused = (l: Stop["lines"][number]) => fromTicks(toTicks(l.refused ?? 0) - toTicks(l.corrected ?? 0));
  const hasRefusal = delivery.delivered_at && delivery.shipments && lines.some(l => stillRefused(l) > 0);
  const returnHref = hasRefusal ? refusedReturnHref(ctx, delivery.id, delivery.needs_credit) : undefined;
  const canCorrect = hasRefusal && canRun(ctx, "correct_refused_delivery");
  const outstanding = returnHref || canCorrect
    ? await runCommand("list_refused_returns", { deliveryId: delivery.id }, ctx) as { order_line_id: string; outstanding_qty: number }[] : [];
  let readout: DeliveryReadout | undefined;
  if (delivery.delivered_at) {
    readout = {
      kind: "delivered", receivedBy: delivery.signed_by ?? "", outcome: deliveryOutcomeLabel(delivery.outcome),
      transfer: Boolean(transfer), transferStatus: transfer?.status, transferHref: transfer ? `/transfers/${transfer.id}` : undefined,
      invoice: invoice || delivery.outcome !== "refused" ? docNo("INV", invoice?.invoice_no ?? null, "Delivered") : null,
      refusalReason: delivery.refusal_reason, refusalNote: delivery.refusal_note,
      corrections: corrections.map((c) => ({
        key: c.id, when: formatDateTime(c.created_at, brewery.timeZone),
        text: `${andList(c.lines.map((l) => `${l.qty} × ${names.get(l.order_line_id) ?? "Beer"}`))} was delivered: ${c.reason}`,
      })),
      checkInHref: outstanding.length ? returnHref : undefined,
      emptiesHref: recordEmptiesHref(ctx, order?.customers?.id, `/work/deliveries/${delivery.id}`),
    };
  } else if (blockedBy === "route_not_departed") {
    readout = { kind: "not_departed" };
  } else if (blockedBy === "warehouse_role_required") {
    readout = { kind: "no_permission" };
  } else if (blockedBy === "not_assigned_driver") {
    readout = { kind: "not_assigned" };
  }
  const stopLines = lines.map(l => {
    const row = { key: l.id, title: l.name, alias: l.alias, qty: String(l.qty) };
    if (delivery.delivered_at) {
      const refused = transfer && delivery.outcome === "refused" ? l.qty : stillRefused(l);
      const accepted = fromTicks(toTicks(l.qty) - toTicks(refused));
      row.qty = `${accepted} accepted · ${refused} refused`;
    }
    return row;
  });
  return (
    <ConfirmDeliveryView
      model={{
        backTo: delivery.routes?.name ?? "Route",
        backHref: delivery.routes ? `/routes/${delivery.routes.id}` : "/routes",
        title,
        heading,
        shipTo: transfer ? undefined : order?.ship_tos ?? null,
        note: order?.note?.trim() || undefined,
        invoiceTiming: timing, transfer: Boolean(transfer), lines: stopLines,
      }}
      readout={readout}
      correction={canCorrect && outstanding.length > 0 && <CorrectRefusalForm deliveryId={delivery.id} billingNote={refusalCorrectionNote(delivery.shipments?.invoice_timing === "now", delivery.needs_credit)}
        lines={outstanding.map((l) => ({ key: l.order_line_id, title: names.get(l.order_line_id) ?? "Beer", qty: String(l.outstanding_qty) }))} />}
      action={!readout && delivery.routes && <DeliveredForm key={delivery.id} routeId={delivery.routes.id} deliveryId={delivery.id}
        heading={heading} document={document}
        transfer={Boolean(transfer)} invoicedAtShip={delivery.shipments?.invoice_timing === "now"} signers={signers} lines={stopLines} />}
    />
  );
}

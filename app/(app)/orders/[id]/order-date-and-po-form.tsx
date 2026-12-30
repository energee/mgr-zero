// app/(app)/orders/[id]/order-date-and-po-form.tsx — Edit beside Order details:
// the requested ship date, customer PO, ship-to and note of an order placed but not
// shipped (set_order_date_and_po). A draft changes them in Edit draft instead.
"use client";

import { E } from "@/components/mgr/e";
import { CommandForm, CommandFormFooter, CommandFormMessage, editTrigger } from "@/components/mgr/command-form";
import { useCommandForm, useFields } from "@/lib/commands/use-command-form";
import { pastShipDateWarning } from "@/lib/mgr/new-order-view";
import { changedOrderDetails } from "@/lib/mgr/order-view";
import { shipToLine, type ShipToAddressParts } from "@/lib/mgr/ship-to-view";

export function OrderDateAndPoForm({ orderId, requestedShipDate, poNumber, shipToId, shipTos, wholesale, note, today }: {
  orderId: string;
  requestedShipDate: string | null;
  poNumber: string | null;
  note: string | null;
  shipToId: string | null;
  /** The customer's ship-tos. */
  shipTos: (ShipToAddressParts & { id: string; label: string })[];
  /** A taproom transfer has no customer, so no customer PO or ship-to. */
  wholesale: boolean;
  /** Today in the brewery's zone, for the past-date warning. */
  today: string;
}) {
  const date = requestedShipDate ?? "", po = poNumber ?? "", shipTo = shipToId ?? "";
  const fields = useFields({ date, po, shipTo, note: note ?? "", openedDate: date, openedPo: po, openedShipTo: shipTo, openedNote: note ?? "" });
  const form = useCommandForm("set_order_date_and_po", {
    // The prefix keeps this apart from Submit, which saves under the bare order id.
    target: `order-date-and-po:${orderId}`,
    build: () => ({ orderId, ...changedOrderDetails(fields.v) }),
    reset: fields.reset,
  });
  const warning = pastShipDateWarning(fields.v.date, today);
  return (
    <CommandForm open={form.open} onOpenChange={form.setOpen} title="Edit order details" trigger={editTrigger("order details")}>
      <form onSubmit={form.submit} className="flex flex-col gap-3">
        {wholesale && E.pick("Ship-to", fields.v.shipTo, shipTos.map((s) => ({ value: s.id, label: shipToLine(s) })), { onChange: fields.set("shipTo") })}
        {fields.v.shipTo !== fields.v.openedShipTo && E.note("Check the sales tax when you push the invoice. Automatic calculation uses the new address.")}
        {E.edit("Requested ship date", fields.v.date, "date", undefined, { onChange: fields.set("date") })}
        {warning && E.note(warning)}
        {wholesale && E.edit("Customer PO", fields.v.po, "text", undefined, { onChange: fields.set("po") })}
        {E.edit("Note", fields.v.note, "text", undefined, { onChange: fields.set("note") })}
        <CommandFormMessage error={form.error} />
        <CommandFormFooter>{E.submit("Save", { submitting: form.submitting })}</CommandFormFooter>
      </form>
    </CommandForm>
  );
}

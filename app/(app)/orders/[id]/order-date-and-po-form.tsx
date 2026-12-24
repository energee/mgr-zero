// app/(app)/orders/[id]/order-date-and-po-form.tsx — Edit beside Order details:
// the requested ship date and customer PO of an order placed but not shipped
// (set_order_date_and_po). A draft changes both in Edit draft instead.
"use client";

import { E } from "@/components/mgr/e";
import { CommandForm, CommandFormFooter, CommandFormMessage, editTrigger } from "@/components/mgr/command-form";
import { useCommandForm, useFields } from "@/lib/commands/use-command-form";
import { pastShipDateWarning } from "@/lib/mgr/new-order-view";
import { changedDateAndPo } from "@/lib/mgr/order-view";

export function OrderDateAndPoForm({ orderId, requestedShipDate, poNumber, wholesale, today }: {
  orderId: string;
  requestedShipDate: string | null;
  poNumber: string | null;
  /** A taproom transfer has no customer, so no customer PO. */
  wholesale: boolean;
  /** Today in the brewery's zone, for the past-date warning. */
  today: string;
}) {
  const fields = useFields({ date: requestedShipDate ?? "", po: poNumber ?? "" });
  const form = useCommandForm("set_order_date_and_po", {
    build: () => ({ orderId, ...changedDateAndPo({ requested_ship_date: requestedShipDate, po_number: poNumber }, fields.v) }),
    reset: fields.reset,
  });
  const warning = pastShipDateWarning(fields.v.date, today);
  const edits = wholesale ? "ship date and PO" : "ship date";
  return (
    <CommandForm open={form.open} onOpenChange={form.setOpen} title={`Edit ${edits}`} trigger={editTrigger(edits)}>
      <form onSubmit={form.submit} className="flex flex-col gap-3">
        {E.edit("Requested ship date", fields.v.date, "date", undefined, { onChange: fields.set("date") })}
        {warning && E.note(warning)}
        {wholesale && E.edit("Customer PO", fields.v.po, "text", undefined, { onChange: fields.set("po") })}
        <CommandFormMessage error={form.error} />
        <CommandFormFooter>{E.submit("Save", { submitting: form.submitting })}</CommandFormFooter>
      </form>
    </CommandForm>
  );
}

// app/(app)/orders/[id]/confirm/confirm-buttons.tsx — the live half of the
// Confirm order review. Each line's quantity is the shared number field, and
// the stock and ATP judgments follow the edited quantities: over stock is a
// warning beside the line, while a zero, negative or blank quantity shows its
// correction under the field and holds Save lines. While a quantity
// differs from the order, the verbs are a required Reason and Save lines
// (adjust_order_lines, which leaves a submitted order unallocated), or Discard
// changes; otherwise they are confirm_order, sent with the lines shown so that
// a coworker's later change is refused (#2755), in the footer that sticks to the
// bottom of the phone's scroll (BrewFooter), and cancel_order, below it as the
// order page's quiet Cancel order (#1503). A clean confirm lands on the order;
// one that returns ATP warnings stays to show them (atp-warnings.tsx) under
// "Order confirmed.", with the quantities read-only, until "Back to order",
// which opens the order too — it skips the post-confirm refresh, which would
// re-render page.tsx and redirect the now-confirmed order away before the
// warnings are read. Cancel order is the shared cancel-order-dialog.tsx.
"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { BrewFooter } from "@/components/mgr/views/brew-prep";
import { ConfirmOrderView } from "@/components/mgr/views/confirm-order";
import { CancelOrderButton, OrderCancelRow } from "@/components/mgr/views/order";
import { toConfirmOrderViewProps, type ConfirmOrderSnapshot } from "@/lib/mgr/confirm-order-view";
import { AtpWarnings, atpWarnings, type AtpWarning } from "../atp-warnings";
import { CancelOrderDialog } from "../cancel-order-dialog";
import { reviewedQuantities, SaveLinesActions, useLineQuantities } from "../order-lines-form";

/** page.tsx keys this on the saved quantities, so a save remounts it with fresh state. */
export function ConfirmOrderForm({ snapshot }: { snapshot: ConfirmOrderSnapshot }) {
  const router = useRouter();
  const orderId = snapshot.order.id;
  const edit = useLineQuantities(orderId, snapshot.lines);
  const { action, qtys, changed } = edit;
  const [warnings, setWarnings] = useState<AtpWarning[] | null>(null);
  const model = toConfirmOrderViewProps({
    ...snapshot,
    order: warnings ? { ...snapshot.order, status: "confirmed" } : snapshot.order,
    // Keep invalid notation invalid after conversion (Number("1e2") is 100).
    lines: snapshot.lines.map((l) => ({ ...l, qty_ordered: edit.qtyErrors[l.id] ? NaN : Number(qtys[l.id]) })),
  });
  let footer: ReactNode;
  if (warnings) footer = (
    <div className="flex flex-col gap-2">
      <AtpWarnings warnings={warnings} skuNames={new Map(snapshot.lines.map((l) => [l.sku_id, l.skus?.name ?? l.sku_id]))} saved="Order confirmed." />
      <div className="grid grid-cols-1 gap-2 md:flex md:justify-end">
        <Button onClick={() => { router.push(`/orders/${orderId}`); router.refresh(); }}>Back to order</Button>
      </div>
    </div>
  );
  else if (changed) footer = <div className="flex flex-col gap-2"><SaveLinesActions edit={edit} /></div>;
  else footer = (
    <>
      <BrewFooter>
        <CommandFormMessage error={action.error} />
        <Button type="button" disabled={action.busy} onClick={() => void action.run("confirm_order", { orderId, expectedLines: reviewedQuantities(snapshot.lines) }, (data) => {
          const next = atpWarnings(data);
          if (next.length > 0) return setWarnings(next);
          // A clean confirm lands on the order, whose next step is Pick (#1503).
          router.push(`/orders/${orderId}`);
          router.refresh();
        }, { refresh: false })}>{action.busy ? "Confirming…" : "Confirm order"}</Button>
      </BrewFooter>
      <OrderCancelRow>
        <CancelOrderDialog orderId={orderId} action={action} trigger={<CancelOrderButton disabled={action.busy} />} onCancelled={() => router.push("/orders")} />
      </OrderCancelRow>
    </>
  );
  // The form submits only Save lines; Reason is required while it shows.
  return <form className="contents" noValidate onSubmit={edit.onSubmit}>
    <ConfirmOrderView model={model} readOnly={Boolean(warnings)} quantities={qtys} quantityErrors={edit.qtyErrors} onQuantity={warnings ? undefined : edit.setQty}
      reason={edit.reason} reasonError={edit.reasonError} onReason={changed && !warnings ? edit.setReason : undefined} footer={footer} />
  </form>;
}

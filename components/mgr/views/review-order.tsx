// Shared quote review; Cart owns submission and invalidates quotes on edits.
// The actions (ReviewOrderFooter) are drawn by the surface's pinned footer, so
// Place order stays in view however long the review is.
"use client";
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { OrderQuantity } from "./new-order";
import { PalletFitBlock } from "./pallet-fit";
import { BrandedName } from "./branded-name";
import type { ReviewOrderViewModel } from "@/lib/mgr/review-order-view";

/** Back to edit, then the verb that places the order (or every order of a split cart). The caller pins it (E.pin). */
export function ReviewOrderFooter({ label, onBack, onPlace, disabled = false, submitting = false }: {
  label: string; onBack?: () => void; onPlace?: () => void; disabled?: boolean; submitting?: boolean;
}) {
  return <>
    <Button type="button" variant="ghost" disabled={submitting} onClick={onBack}>Back to edit</Button>
    <Button type="button" className="h-auto whitespace-normal py-2" disabled={disabled} onClick={onPlace}>{label}</Button>
  </>;
}

/** `onChangeDetails` opens Delivery details: the PO, like the ship-to and date, is frozen in the quote, so changing it leaves Review. */
export function ReviewOrderView({ model, onQuantity, onChangeDetails, messages, locked = false }: {
  model: ReviewOrderViewModel; onQuantity?: (id: string, value: string) => void;
  onChangeDetails?: () => void; messages?: ReactNode; locked?: boolean;
}) {
  return (
    <>
      <fieldset disabled={locked} className="contents">{model.lines.map((line) => (
        <Fragment key={line.key}>
          {E.row(<BrandedName name={line.name} alias={line.alias} />, line.price, <OrderQuantity label={line.qtyLabel} contextualLabels value={line.qty} step="1" onChange={onQuantity && (value => onQuantity(line.key, value))} />)}
        </Fragment>
      ))}</fieldset>
      {model.deposits?.map(deposit => <Fragment key={deposit.key}>{E.fld(deposit.name, `${deposit.detail} · ${deposit.amount}`)}</Fragment>)}
      {model.oneWayFees?.map(fee => <Fragment key={fee.key}>{E.fld(fee.name, `${fee.detail} · ${fee.amount}`)}</Fragment>)}
      {model.depositDetail && model.depositAmount
        ? E.row("Keg deposit", model.depositDetail, model.depositAmount)
        : null}
      {E.fld("Subtotal", model.subtotal)}
      {E.fld("Tax", model.tax)}
      {model.estimatedTotal && E.fld("Estimated total", model.estimatedTotal)}
      {E.fld("Ship-to", model.shipTo)}
      {E.fld("Requested date", model.requestedDate)}
      {E.row("Ships from", model.source)}
      {E.row("Your PO number", model.po, <Button type="button" variant="ghost" disabled={locked} onClick={onChangeDetails} aria-label="Change delivery details">Change</Button>)}
      {model.note && E.fld("Note", model.note)}
      {model.palletFit?.length ? <div className="py-2"><PalletFitBlock groups={model.palletFit} /></div> : null}
      {E.info(model.info)}
      {messages}
    </>
  );
}

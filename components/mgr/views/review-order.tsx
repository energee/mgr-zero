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
          {E.row(<BrandedName name={line.name} alias={line.alias} />, line.price, <OrderQuantity label={line.qtyLabel} value={line.qty} step="1" onChange={onQuantity && (value => onQuantity(line.key, value))} />)}
        </Fragment>
      ))}</fieldset>
      <section aria-label="Delivery" className="flex min-w-0 flex-col gap-2 border-t py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Delivery</h2>
          <Button type="button" variant="ghost" disabled={locked} onClick={onChangeDetails}>Edit delivery</Button>
        </div>
        <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm">
          <div className="col-span-2"><dt className="text-muted-foreground">Ship-to</dt><dd className="break-words">{model.shipTo}</dd></div>
          <div><dt className="text-muted-foreground">Requested date</dt><dd>{model.requestedDate}</dd></div>
          <div><dt className="text-muted-foreground">Ships from</dt><dd>{model.source}</dd></div>
          <div className="col-span-2"><dt className="text-muted-foreground">Your PO number</dt><dd className="break-words">{model.po}</dd></div>
          {model.note ? <div className="col-span-2"><dt className="text-muted-foreground">Note</dt><dd className="break-words">{model.note}</dd></div> : null}
        </dl>
      </section>
      <section aria-label="Order total" className="flex flex-col border-t py-3">
        <h2 className="text-sm font-medium">Order total</h2>
        {E.fld("Items subtotal", model.subtotal)}
        {model.deposits?.map(deposit => <Fragment key={deposit.key}>{E.fld(deposit.name, `${deposit.detail} · ${deposit.amount}`)}</Fragment>)}
        {model.oneWayFees?.map(fee => <Fragment key={fee.key}>{E.fld(fee.name, `${fee.detail} · ${fee.amount}`)}</Fragment>)}
        {model.depositDetail && model.depositAmount ? E.fld("Keg deposit", model.depositAmount) : null}
        {model.amountBeforeTax ? E.fld("Before tax", model.amountBeforeTax) : null}
        {E.fld("Tax", model.tax)}
        {model.estimatedTotal && E.fld("Estimated total", model.estimatedTotal)}
        {E.info(model.info)}
      </section>
      {messages}
      {model.palletFit?.length ? <details className="py-2">
        <summary className="cursor-pointer text-sm font-medium">Loading guide · optional</summary>
        <div className="pt-3"><PalletFitBlock groups={model.palletFit} /></div>
      </details> : null}
    </>
  );
}

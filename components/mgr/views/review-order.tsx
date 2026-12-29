// Shared quote review; Cart owns submission and invalidates quotes on edits.
// The actions (ReviewOrderFooter) are drawn by the surface's pinned footer, so
// Place order stays in view however long the review is.
"use client";
import { Fragment, useId, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { OrderQuantity } from "./new-order";
import { PalletFitBlock } from "./pallet-fit";
import { BrandedName } from "./branded-name";
import type { ReviewOrderViewModel } from "@/lib/mgr/review-order-view";
import { cartQtyError } from "@/lib/portal-cart";
import { numberNotationError } from "@/lib/mgr/quantity-input";

type QuantityEdit = { id: string; value: string };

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
export function ReviewOrderView({ model, quantityEdit, onEditQuantity, onQuantity, onChangeDetails, messages, locked = false }: {
  model: ReviewOrderViewModel; onQuantity?: (id: string, value: string) => void;
  quantityEdit?: QuantityEdit | null; onEditQuantity?: (edit: QuantityEdit | null) => void;
  onChangeDetails?: () => void; messages?: ReactNode; locked?: boolean;
}) {
  const quantityId = useId();
  return (
    <>
      <fieldset disabled={locked} className="contents">{model.lines.map(line => {
        const edit = quantityEdit?.id === line.key ? quantityEdit : null;
        const error = edit && (edit.value === "" ? "Enter a quantity or use zero to remove." : numberNotationError(edit.value) ?? cartQtyError(edit.value));
        return <form key={line.key} noValidate onSubmit={event => {
          event.preventDefault();
          if (edit && !error) onQuantity?.(line.key, edit.value);
        }}>
          {E.row(<BrandedName name={line.name} alias={line.alias} />, line.price,
            <OrderQuantity id={`${quantityId}-${line.key}`} label={line.qtyLabel} value={edit?.value ?? line.qty} step="1" error={error ?? undefined}
              readOnly={Boolean(quantityEdit && !edit)}
              onChange={onEditQuantity && (value => onEditQuantity({ id: line.key, value }))} />)}
          {/* Keep the stepper under the same fingertip when the first tap reveals the actions. */}
          <div className="flex justify-end gap-2 pb-2 aria-hidden:invisible" aria-hidden={!edit}>
            <Button type="button" variant="ghost" disabled={!edit} onClick={() => onEditQuantity?.(null)}>Cancel change</Button>
            <Button type="submit" disabled={!edit || Boolean(error)}>Apply quantity</Button>
          </div>
        </form>;
      })}</fieldset>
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
        {model.deposits.map(deposit => <Fragment key={deposit.key}>{E.fld(deposit.name, `${deposit.detail} · ${deposit.amount}`)}</Fragment>)}
        {model.oneWayFees.map(fee => <Fragment key={fee.key}>{E.fld(fee.name, `${fee.detail} · ${fee.amount}`)}</Fragment>)}
        {E.fld("Keg deposit", model.depositAmount)}
        {E.fld("Before tax", model.amountBeforeTax)}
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

// Order details, line editing, charges and history from toOrderViewProps.
// The live page supplies authorized LifecycleButtons and CancelOrderAction
// through `actions` and `footer`; no footer means no cancellation action.
// order-lines-form.tsx owns adding, removing and adjusting lines in place.
"use client";

import { plural } from "@/lib/mgr/plural";
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from "react";
import { OrderQuantity, OrderSkuPicker, PickupSwitch } from "./new-order";
import { E } from "@/components/mgr/e";
import { ORDER_CHANGE_REASON_OPTIONS } from "@/lib/mgr/labels";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { FactsGrid } from "@/components/mgr/views/facts-grid";
import { PriceSummary } from "@/components/mgr/views/price-summary";
import { PalletFitBlock } from "@/components/mgr/views/pallet-fit";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OrderLineView, OrderViewModel } from "@/lib/mgr/order-view";
import { BrandedName } from "@/components/mgr/views/branded-name";
import { cn } from "@/lib/utils";

/** Adding and removing lines in place. An added line's quantity lives in OrderView's `quantities`, by its key. */
export type OrderLineEdit = {
  /** The SKUs an added line picks from. */
  skus: { id: string; label: string }[];
  /** Lines added here and not saved yet: `detail` is orderLineDetail, `amount` what the line comes to. */
  added: { key: string; skuId: string; detail?: string; amount?: string }[];
  onAdd?: () => void;
  onSku?: (key: string, skuId: string) => void;
  /** Removes a saved or added line by key; the caller drops a saved one from the model's lines. */
  onRemove?: (key: string) => void;
};

const H2 = "text-base font-semibold";
const LEGEND = "text-xs text-muted-foreground";

/** The quiet destructive Cancel order button; the live page makes it the CancelOrderDialog trigger. */
export const CancelOrderButton = (props: ComponentProps<typeof Button>) => (
  <Button variant="ghost" size="sm" type="button" className="-mr-2.5 text-destructive hover:bg-destructive/10 hover:text-destructive" {...props}>Cancel order</Button>
);

/** The bottom row: the Cancel button (or the dialog opened from it), at the end. Its dialog asks for the reason.
 *  Ship links to it by id when there is nothing to ship. */
export function OrderCancelRow({ children }: { children: ReactNode }) {
  return <div id="cancel-order" className="flex justify-end border-t pt-4 print:hidden">{children}</div>;
}

/** Short reason and warning, in words, under a line's name. */
function LineNotes({ line }: { line: OrderLineView }) {
  return (
    <>
      {line.shortReason ? <p className="text-xs text-muted-foreground">Short: {line.shortReason}</p> : null}
      {line.warning ? <div className="mt-1">{E.status(line.warning, "w")}</div> : null}
    </>
  );
}

export function OrderView({
  model,
  actions,
  footer,
  lineEdit,
  complianceNote,
  quantities,
  quantityErrors,
  onQuantity,
  reason,
  reasonError,
  onReason,
  reasonCode,
  onReasonCode,
  lineActions,
  detailsEdit,
  pickup,
  onReorderRefused,
  reordering = false,
}: {
  model: OrderViewModel;
  /** The state's verbs, primary first; drawn in the header after Put back when beer is staged. */
  actions?: ReactNode;
  /** The caller's authorized bottom-row action, if any. */
  footer?: ReactNode;
  lineEdit?: OrderLineEdit;
  complianceNote?: string;
  /** Edited Ordered quantities by line key; a line not in it shows its ordered qty. */
  quantities?: Record<string, string>;
  /** Each edited quantity's correction (orderQtyError) by line key, drawn under its field. */
  quantityErrors?: Record<string, string>;
  onQuantity?: (key: string, value: string) => void;
  /** Shown, and required, with onReason: adjust_order_lines records it. */
  reason?: string;
  reasonError?: string;
  onReason?: (value: string) => void;
  /** A confirmed or picked order's change names one reason code; reason is then its Note. */
  reasonCode?: string;
  onReasonCode?: (value: string) => void;
  /** The stock read's state while a line is added, else what the last save said (its ATP warnings), drawn under the lines. */
  lineActions?: ReactNode;
  /** Opens Edit order details beside the heading when the caller may change the order. */
  detailsEdit?: ReactNode;
  /** Present only when staff may change fulfillment before shipping. */
  pickup?: { value: boolean; onChange?: (value: boolean) => void; busy?: boolean; error?: string | null };
  onReorderRefused?: () => void;
  reordering?: boolean;
}) {
  const orderedField = (line: { key: string; name: string; ordered?: string }) => onQuantity
    ? <div className="w-32 md:ml-auto pointer-coarse:w-38 print:[&_button]:hidden"><OrderQuantity label={`${line.name} ordered`} value={quantities?.[line.key] ?? line.ordered ?? ""} onChange={(value) => onQuantity(line.key, value)} error={quantityErrors?.[line.key]} /></div>
    : line.ordered;
  const added = lineEdit?.added ?? [];
  const focusPrefix = useId();
  const focusAddedLine = useRef(false);
  const lastAddedKey = added.at(-1)?.key;
  useEffect(() => {
    if (!focusAddedLine.current || !lastAddedKey) return;
    focusAddedLine.current = false;
    // Desktop and phone draw separate controls; focus only the visible one.
    for (const layout of ["desktop", "phone"]) {
      const picker = document.getElementById(`${focusPrefix}-${layout}-sku-${lastAddedKey}`);
      if (picker?.getClientRects().length) { picker.focus(); break; }
    }
  }, [focusPrefix, lastAddedKey]);
  const lineCount = model.lines.length + added.length;
  // The order keeps at least one line, so a lone line has no ✕.
  const remove = (key: string, name: string) => lineEdit && lineCount > 1
    ? <Button type="button" variant="ghost" size="sm" className="print:hidden" aria-label={`Remove ${name}`} title="Remove" onClick={() => lineEdit.onRemove?.(key)}>✕</Button>
    : null;
  const addedName = (index: number) => `Added line ${index + 1}`;
  const skuPicker = (line: OrderLineEdit["added"][number], index: number, layout: "desktop" | "phone") => <div>
    <OrderSkuPicker id={`${focusPrefix}-${layout}-sku-${line.key}`} label={`${addedName(index)} SKU`} value={line.skuId} options={lineEdit?.skus ?? []} onChange={lineEdit?.onSku && ((value) => lineEdit.onSku?.(line.key, value))} />
    {line.detail ? <p className="mt-1 text-xs text-muted-foreground">{line.detail}</p> : null}
  </div>;
  /** One labelled value of a line in the phone list. */
  const lineFact = (label: string, value: ReactNode) => <div key={label}>
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="mt-0.5 text-sm font-medium tabular-nums">{value}</dd>
  </div>;
  // Staged beer must go back before anything ships, so Put back leads (the
  // caller passes its fulfillment verbs as secondary then).
  const headerVerbs = (
    <>
      {model.putBackHref ? E.btn("Put back", "p", model.putBackHref) : null}
      {actions}
      {model.confirmHref ? E.btn("Review and confirm", "p", model.confirmHref) : null}
      {model.editHref ? E.btn("Edit draft", "g", model.editHref) : null}
      {model.canReorderRefused ? E.btn("Reorder refused beer", reordering ? "g disabled" : "g", undefined, onReorderRefused) : null}
    </>
  );
  return (
    <div className="flex flex-col gap-6 [overflow-wrap:anywhere] print:[&_button[data-help]]:hidden">
      <header className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
        <div className="min-w-0 print:[&_:is(a,button)]:hidden">
          {E.back("Orders", <span className="flex flex-wrap items-center gap-2">{model.title}{E.status(model.currentState, model.stateTone)}</span>, undefined, model.backHref)}
          <p className="mt-1.5 text-base font-semibold">{model.customer}</p>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {model.kind} · {model.next}
            {model.repickNote ? E.status("changed after pick", "w") : null}
          </p>
        </div>
        {/* Primary first, in both reading and tab order: it fills the phone row's width and leads the right-aligned desk row. */}
        <div className="flex flex-wrap gap-2 *:w-auto! [&>*:first-child]:flex-1 md:justify-end md:pt-5 md:[&>*:first-child]:flex-none print:hidden">
          {headerVerbs}
        </div>
      </header>

      {model.restockNote || model.repickNote || model.emailNote || complianceNote ? (
        <div className="flex flex-col gap-2">
          {model.restockNote ? E.note(model.restockNote) : null}
          {model.repickNote ? E.note(model.repickNote) : null}
          {model.emailNote ? E.note(model.emailNote) : null}
          {complianceNote ? E.note(complianceNote) : null}
        </div>
      ) : null}

      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_18rem] md:gap-8">
        <section aria-labelledby="order-details" className="min-w-0">
          <div className="flex items-center justify-between gap-3 print:[&_button]:hidden">
            <h2 id="order-details" className={H2}>Order details</h2>
            {detailsEdit}
          </div>
          <FactsGrid facts={model.facts} />
          {pickup ? (
            <div className="mt-4 print:hidden">
              <PickupSwitch on={pickup.value} onChange={pickup.onChange} disabled={pickup.busy} />
              <CommandFormMessage error={pickup.error} />
            </div>
          ) : null}
        </section>
        <PriceSummary model={model.summary} />
      </div>

      <section aria-labelledby="order-lines">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="order-lines" className={H2}>Ordered items</h2>
          <span className={LEGEND}>{plural(lineCount, "line")}</span>
        </div>
        <div className="mt-2 hidden md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">SKU</TableHead>
                {model.columns.map(([label]) => <TableHead key={label} className="text-right text-xs">{label}</TableHead>)}
                <TableHead className="text-right text-xs">Line amount</TableHead>
                {lineEdit ? <TableHead><span className="sr-only">Remove</span></TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {model.lines.map((line) => (
                <TableRow key={line.key}>
                  <TableCell className="py-3.5 whitespace-normal">
                    <span className="font-medium"><BrandedName name={line.name} alias={line.alias} /></span>
                    <LineNotes line={line} />
                  </TableCell>
                  {model.columns.map(([label, field]) => (
                    <TableCell key={label} className={cn("text-right tabular-nums", line[field] === "Not recorded" &&"text-xs text-muted-foreground")}>{field === "ordered" ? orderedField(line) : line[field]}</TableCell>
                  ))}
                  <TableCell className="text-right font-semibold tabular-nums">{line.amount}</TableCell>
                  {lineEdit ? <TableCell className="text-right">{remove(line.key, line.name)}</TableCell> : null}
                </TableRow>
              ))}
              {added.map((line, index) => (
                <TableRow key={line.key}>
                  <TableCell className="py-3.5 whitespace-normal">{skuPicker(line, index, "desktop")}</TableCell>
                  {model.columns.map(([label, field]) => (
                    <TableCell key={label} className="text-right tabular-nums">{field === "ordered" ? orderedField({ key: line.key, name: addedName(index) }) : null}</TableCell>
                  ))}
                  <TableCell className="text-right font-semibold tabular-nums">{line.amount}</TableCell>
                  <TableCell className="text-right">{remove(line.key, addedName(index))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <ul className="mt-1 divide-y md:hidden">
          {model.lines.map((line) => (
            <li key={line.key} className="py-4">
              <p className="text-sm font-semibold"><BrandedName name={line.name} alias={line.alias} /></p>
              <LineNotes line={line} />
              <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3">
                {[...model.columns, ["Line amount", "amount"] as const].map(([label, field]) => lineFact(label, field === "ordered" ? orderedField(line) : line[field]))}
              </dl>
              {lineEdit && lineCount > 1 ? <div className="mt-3 flex justify-end">{remove(line.key, line.name)}</div> : null}
            </li>
          ))}
          {added.map((line, index) => (
            <li key={line.key} className="flex flex-col gap-3 py-4">
              {skuPicker(line, index, "phone")}
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
                {lineFact("Ordered", orderedField({ key: line.key, name: addedName(index) }))}
                {line.amount ? lineFact("Line amount", line.amount) : null}
              </dl>
              <div className="flex justify-end">{remove(line.key, addedName(index))}</div>
            </li>
          ))}
        </ul>
        {lineEdit ? <Button type="button" variant="ghost" className="mt-3 w-fit print:hidden" onClick={() => { focusAddedLine.current = true; lineEdit.onAdd?.(); }}>Add line</Button> : null}
        {onReason || lineActions ? <div className="mt-3 flex flex-col gap-2">
          {onReason && onReasonCode ? E.pick("Reason", reasonCode ?? "", [{ value: "", label: "Choose a reason" }, ...ORDER_CHANGE_REASON_OPTIONS], {
            id: "line-change-code", onChange: onReasonCode, required: true, error: !reasonCode ? reasonError : undefined,
          }) : null}
          {onReason ? E.edit(onReasonCode ? "Note" : "Reason", reason ?? "", "text", undefined, {
            id: "line-change-reason", onChange: onReason, required: !onReasonCode || reasonCode === "other",
            error: !onReasonCode || reasonCode ? reasonError : undefined,
          }) : null}
          {lineActions}
        </div> : null}
      </section>

      {model.kegCharges.length ? (
        <section aria-labelledby="order-keg-charges" className="border-t pt-5">
          <h2 id="order-keg-charges" className={H2}>Keg charges</h2>
          <ul className="mt-1 divide-y">
            {model.kegCharges.map((charge) => (
              <li key={charge.key} className="flex items-start justify-between gap-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{charge.name}</p>
                  <p className="text-xs text-muted-foreground">{charge.detail}</p>
                </div>
                <span className="shrink-0 tabular-nums">{charge.amount}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {model.palletFit.length ? <div className="border-t pt-5"><PalletFitBlock groups={model.palletFit} headingClass={H2} /></div> : null}

      {model.costLine ? (
        <section aria-labelledby="order-cost" className="border-t pt-5">
          <h2 id="order-cost" className={H2}>Cost and margin</h2>
          {E.fld("Cost", model.costLine)}
        </section>
      ) : null}

      <section aria-labelledby="order-history" className="border-t pt-5">
        <div className="flex items-center gap-1"><h2 id="order-history" className={H2}>History</h2>{E.help(`Times are in brewery time, ${model.timeZone}.`, "About History")}</div>
        {model.events.length === 0 ? <div className="mt-2">{E.blank("No events yet")}</div> : (
          <ol className="mt-2 flex flex-col gap-3">
            {model.events.map((event) => (
              <li key={event.key} className="grid gap-0.5 text-sm md:grid-cols-[11rem_minmax(0,1fr)] md:gap-4">
                <span className="text-xs text-muted-foreground md:pt-0.5">{event.at}</span>
                <span>{event.event}{event.by ? ` by ${event.by}` : null}{event.detail ? <span className="text-muted-foreground"> · {event.detail}</span> : null}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {footer}
    </div>
  );
}

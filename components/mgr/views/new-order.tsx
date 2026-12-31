// components/mgr/views/new-order.tsx — shared New order sheet body, and the
// order line controls (SKU picker, quantity, Pickup, a line's errors) other
// order views reuse. A started line that cannot be saved marks its SKU or its
// quantity, with the message under that field after blur (#1121).
"use client";

import { useEffect, useId, useRef, useState, type FocusEventHandler, type ReactNode } from "react";
import { describedBy, E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { SearchPick } from "@/components/mgr/search-pick";
import { orderLineError, repeatedSkuError, type LineErrors } from "@/lib/order-form-rules";
import { useTouchedLines } from "@/lib/mgr/touched-lines";
import { DatePicker } from "@/components/mgr/date-picker";
import { pastShipDateWarning, type NewOrderViewModel, type OrderOption } from "@/lib/mgr/new-order-view";

export type NewOrderControls = {
  customer?: (value: string) => void; shipTo?: (value: string) => void;
  source?: (value: string) => void; destination?: (value: string) => void;
  kind?: (value: "wholesale" | "taproom_transfer") => void;
  requestedShip?: (value: string) => void; po?: (value: string) => void; note?: (value: string) => void;
  pickup?: (value: boolean) => void;
  lineSku?: (index: number, value: string) => void;
  lineQty?: (index: number, value: string) => void;
  addLine?: () => void; removeLine?: (index: number) => void;
  /** Save and submit: save the draft, submit it and open Review and confirm, in one press. */
  saveAndSubmit?: () => void;
};

function OrderPick({ label, value, options, onChange }: { label: string; value: string; options: OrderOption[]; onChange?: (value: string) => void }) {
  const id = useId();
  return E.pick(label, value, options.map(option => typeof option === "string" ? option : { value: option.id, label: option.label }), { id, onChange, placeholder: label });
}

// The adapter supplies options and request feedback. SearchPick keeps pending
// reads from looking empty and retained unavailable selections labelled.
// Called as a function so it still returns SearchPick's CommandForm element.
export function OrderSkuPicker({ options, catalogHref, emptyMessage = catalogHref ? <>No active SKUs yet. {E.link("Add a SKU", catalogHref)}</> : "No SKUs available for this order.", ...props }: { value: string; label: string; id?: string; options: { id: string; label: string }[]; onChange?: (id: string) => void; selectedLabel?: string; feedback?: ReactNode; optionsReady?: boolean; emptyMessage?: ReactNode; catalogHref?: string; errorId?: string; invalid?: boolean }) {
  return SearchPick({ ...props, emptyMessage, options: options.map(option => ({ value: option.id, label: option.label })), title: "Select SKU", placeholder: "Select SKU", searchPlaceholder: "Search SKUs", noMatchMessage: "No matching SKUs" });
}

/** A quantity owns its corrective message, so it stays under the input even
 *  when the parent row has a separate SKU picker. */
export function OrderQuantity({ value, label, onChange, onBlur, max, step = "any", required = false, invalid = false, readOnly, id, error }: { value: string | number; label: string; onChange?: (value: string) => void; onBlur?: FocusEventHandler<HTMLInputElement>; max?: number; step?: string; required?: boolean; invalid?: boolean; readOnly?: boolean; id?: string; error?: string }) {
  return E.edit(label, String(value), "number", undefined, { onChange, onBlur, min: 0, max, step, required, readOnly, id, error, "aria-invalid": invalid || undefined, hideLabel: true });
}

/** The SKU picker describes its correction below the row. Quantity errors
 *  belong inside OrderQuantity, directly under that control. */
export const lineErrorIds = (id: string, errors: LineErrors) => ({
  sku: errors.sku ? `${id}-sku-error` : undefined,
});

export function LineErrorMessages({ id, errors }: { id: string; errors: Pick<LineErrors, "sku"> }) {
  return errors.sku ? <FieldError id={lineErrorIds(id, errors).sku}>{errors.sku}</FieldError> : null;
}

/** A wholesale order the customer collects; it is never put on a route. Shared by New order, Edit draft and the Order page. */
export function PickupSwitch({ on, onChange, disabled = false }: { on: boolean; onChange?: (value: boolean) => void; disabled?: boolean }) {
  return <fieldset disabled={disabled}>{E.row("Pickup", "Invoiced when shipped, and never on a route", E.sw(on, "Pickup", onChange))}</fieldset>;
}

/** SKU request feedback is shared by the line list and its picker surface.
 *  `reason` (orderFormReadiness) withholds both saves and is printed beside them;
 *  `disabled` withholds them without one, while SKU options load or a setup hint shows. */
export function NewOrderView({ model, controls = {}, messages, feedback, skuFeedback, skuOptionsReady = true, skuEmptyMessage, footer, submitting = false, disabled = false, reason }: { model: NewOrderViewModel; controls?: NewOrderControls; messages?: ReactNode; feedback?: ReactNode; skuFeedback?: ReactNode; skuOptionsReady?: boolean; skuEmptyMessage?: ReactNode; footer?: ReactNode; submitting?: boolean; disabled?: boolean; reason?: string | null }) {
  const errorPrefix = useId();
  const [referencesOpen, setReferencesOpen] = useState(Boolean(model.po || model.note));
  const surface = useRef<HTMLDivElement>(null);
  const focusAddedLine = useRef(false);
  const lineCount = model.lines.length;
  useEffect(() => {
    if (!focusAddedLine.current) return;
    focusAddedLine.current = false;
    document.getElementById(`${errorPrefix}-line-${lineCount - 1}-sku`)?.focus();
  }, [errorPrefix, lineCount]);
  // Mobile keyboards can shrink the visual viewport without resizing the app shell.
  // Keep this form's footer in that visible area, outside its scrolling fields.
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = surface.current;
    if (!viewport || !element) return;
    const resize = () => {
      element.style.maxHeight = `${Math.max(0, viewport.height + viewport.offsetTop - element.getBoundingClientRect().top)}px`;
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
    };
  }, []);
  const touched = useTouchedLines(!controls.lineQty);
  const entered = model.lines.map(line => ({ skuId: line.skuId ?? line.name, qty: String(line.qty), whole: line.whole }));
  const lineErrors = entered.map((line, index): LineErrors => {
    if (!touched.shown(index)) return {};
    const repeated = repeatedSkuError(entered, index);
    return { ...orderLineError(line, index, entered.length), ...(repeated ? { sku: repeated } : {}) };
  });
  const skus = model.skus ?? model.lines.map(line => ({ id: line.name, label: line.name }));
  const source = model.sources.find(option => typeof option !== "string" && option.id === model.source);
  const sourceLabel = typeof source === "object" ? source.label : model.source;
  const dateWarning = pastShipDateWarning(model.requestedShip, model.today);
  return <div ref={surface} className="flex min-h-0 flex-1 flex-col gap-3">
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-3">
      {E.back("Orders", "New order", undefined, model.backHref)}
      {feedback}
      <details open={!model.source || undefined}>
        <summary className="min-h-6 cursor-pointer text-sm font-medium pointer-coarse:min-h-12">
          {model.kind === "taproom_transfer" ? "Taproom transfer" : "Wholesale"} · From {sourceLabel || "Choose source"} · Change
        </summary>
        <div className="pt-3">{E.cols(
          <OrderPick key="kind" label="Kind" value={model.kind ?? "wholesale"} options={[{ id: "wholesale", label: "Wholesale" }, { id: "taproom_transfer", label: "Taproom transfer" }]} onChange={controls.kind && (value => controls.kind?.(value as "wholesale" | "taproom_transfer"))} />,
          <OrderPick key="source" label="Source location" value={model.source} options={model.sources} onChange={controls.source} />,
        )}</div>
      </details>
      {model.kind === "taproom_transfer"
        ? <OrderPick label="To location" value={model.destination ?? ""} options={model.sources} onChange={controls.destination} />
        : <>
          {E.cols(
            E.searchPick("Customer", model.customer, model.customers.map(option => typeof option === "string" ? { value: option, label: option } : { value: option.id, label: option.label }), { id: `${errorPrefix}-customer`, onChange: controls.customer, empty: model.customersHref
              ? { text: "No customers yet.", label: "Add a customer", href: model.customersHref }
              : { text: "No customers yet. Ask an Admin or Pricing manager to add a customer." } }),
            E.pick("Ship-to", model.shipTo, [{ value: "", label: model.customer ? "Select ship-to" : "Choose customer first" }, ...model.shipTos.map(option => ({ value: typeof option === "string" ? option : option.id, label: typeof option === "string" ? option : option.label }))], { id: `${errorPrefix}-ship-to`, onChange: controls.shipTo, disabled: !model.customer, empty: model.customer ? { text: "No ship-tos yet.", label: "Add a ship-to", href: model.shipTosHref } : undefined }),
          )}
        </>}
      {E.group("Beer")}
      {skuFeedback}
      {model.lines.map((line, index) => {
        const errors = lineErrors[index];
        const ids = lineErrorIds(`${errorPrefix}-line-${index}`, errors);
        const unavailableId = line.skuError ? `${errorPrefix}-sku-${index}` : undefined;
        return <div key={index}>
          {E.row(
            <OrderSkuPicker id={`${errorPrefix}-line-${index}-sku`} label={`Line ${index + 1} SKU`} value={line.skuId ?? line.name} options={skus} catalogHref={model.catalogHref ?? "#"} selectedLabel={line.name} feedback={skuFeedback} optionsReady={skuOptionsReady} emptyMessage={skuEmptyMessage} errorId={describedBy(unavailableId, ids.sku)} invalid={Boolean(errors.sku)} onChange={controls.lineSku && (value => controls.lineSku?.(index, value))} />,
            "",
            <OrderQuantity label={`Line ${index + 1} quantity`} value={line.qty} id={`${errorPrefix}-line-${index}-qty`} error={errors.qty} onBlur={() => touched.touch(index)} onChange={controls.lineQty && (value => controls.lineQty?.(index, value))} />,
            "", undefined, E.polite(line.detail),
          )}
          <LineErrorMessages id={`${errorPrefix}-line-${index}`} errors={errors} />
          {line.skuError && <p id={unavailableId} role="alert" className="text-sm text-destructive">{line.skuError}</p>}
          {model.lines.length > 1 && <Button type="button" variant="ghost" size="sm" onClick={() => { controls.removeLine?.(index); touched.remove(index); }}>Remove</Button>}
        </div>;
      })}
      <Button type="button" variant="ghost" className="w-fit" onClick={controls.addLine && (() => { focusAddedLine.current = true; controls.addLine?.(); })}>Add line</Button>
      {E.group("Fulfillment")}
      {model.kind !== "taproom_transfer" && <PickupSwitch on={Boolean(model.pickup)} onChange={controls.pickup} />}
      <DatePicker label="Requested ship date" value={controls.requestedShip ? model.requestedShip : undefined} defaultValue={model.requestedShip} onChange={controls.requestedShip} />
      {dateWarning && E.note(dateWarning)}
      <details open={referencesOpen} onToggle={event => setReferencesOpen(event.currentTarget.open)}>
        <summary className="min-h-6 cursor-pointer text-sm font-medium pointer-coarse:min-h-12">
          {model.kind === "taproom_transfer" ? "Note" : "Customer PO and note"} · Optional
        </summary>
        <div className="flex flex-col gap-3 pt-3">
          {model.kind !== "taproom_transfer" && E.edit("Customer PO", model.po, "text", undefined, { onChange: controls.po })}
          {E.edit("Note", model.note ?? "", "text", undefined, { onChange: controls.note })}
        </div>
      </details>
    </div>
    {footer !== undefined ? <>{messages}{footer}</> : <div className="flex shrink-0 flex-col gap-2 border-t bg-background pt-3">
      {messages}
      {/* One reason line serves both verbs: they wait on the same fields. */}
      {E.pin(<>
        {model.itemsEstimate && E.fld("Items estimate", model.itemsEstimate)}
        {E.submit("Save draft", { id: `${errorPrefix}-save`, submitting, disabled, reason, variant: "secondary" })}
        {E.submit("Save and submit", { type: "button", onClick: controls.saveAndSubmit, submitting, disabled: disabled || Boolean(reason), "aria-describedby": reason ? `${errorPrefix}-save-reason` : undefined })}
      </>)}
    </div>}
  </div>;
}

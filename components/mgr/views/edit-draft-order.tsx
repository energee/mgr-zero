// Shared saved-draft editor; staff supplies authorized save effects. It reads like
// New order: the same section headings, field names, past-date warning, reasons beside Save draft,
// and price, stock and Items estimate (lib/mgr/new-order-view.ts).
// A line it cannot save marks its SKU or quantity after blur (#1121).
"use client";

import { useId, useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { Button } from "@/components/ui/button";
import { LineErrorMessages, lineErrorIds, OrderSkuPicker, OrderQuantity, PickupSwitch } from "./new-order";
import { draftLineErrors, isBlankLine, orderLineNeeds, type SkuOption } from "@/lib/order-form-rules";
import { itemsEstimate, orderLineDetail, pastShipDateWarning } from "@/lib/mgr/new-order-view";
import { submitReason } from "@/lib/mgr/submit-reason";
import { useTouchedLines } from "@/lib/mgr/touched-lines";

export type EditDraftOrderModel = {
  title: string;
  customer: string;
  kind: "wholesale" | "taproom_transfer";
  shipToId: string;
  shipTos: { id: string; label: string }[];
  requestedShipDate: string;
  /** Today in the brewery's time zone, YYYY-MM-DD; a date before it warns. */
  today?: string;
  poNumber: string;
  note: string;
  pickup: boolean;
  lines: { skuId: string; qty: string }[];
  skus: SkuOption[];
  backHref?: string;
};
export type DraftOrderChanges = {
  shipToId?: string;
  requestedShipDate: string | null;
  poNumber: string;
  note?: string;
  /** Sent only when changed here: the order page's own Pickup switch may have saved it since. */
  pickup?: boolean;
  lines: { skuId: string; qty: number }[];
};

export function EditDraftOrderView({ model, atp, feedback, onSave, busy = false, error }: {
  model: EditDraftOrderModel;
  /** get_atp, undefined until it loads. A draft reserves nothing, so the beer it asks for still counts as available. */
  atp?: { sku_id: string; qty: number }[];
  /** What became of the stock read. */
  feedback?: ReactNode;
  onSave?: (changes: DraftOrderChanges) => void;
  busy?: boolean;
  error?: string | null;
}) {
  const [shipToId, setShipToId] = useState(model.shipToId);
  const [requestedShipDate, setRequestedShipDate] = useState(model.requestedShipDate);
  const [poNumber, setPoNumber] = useState(model.poNumber);
  const [note, setNote] = useState(model.note);
  const [pickup, setPickup] = useState(model.pickup);
  const [lines, setLines] = useState(model.lines);
  const errorPrefix = useId();
  const touched = useTouchedLines(!onSave);
  const skuIds = model.skus.map(sku => sku.id);
  const lineErrors = draftLineErrors(lines, skuIds);
  const needs: string[] = [];
  if (model.kind === "wholesale" && !model.shipTos.some(shipTo => shipTo.id === shipToId)) needs.push("a ship-to");
  needs.push(...orderLineNeeds(lines, skuIds));
  // Saving sends every line, so unlike New order an empty one withholds it.
  if (lines.length > 1 && lines.some(isBlankLine)) needs.push("each empty line filled in or removed");
  const reason = submitReason(needs);
  const dateWarning = pastShipDateWarning(requestedShipDate, model.today);
  const priced = lines.map(line => {
    const sku = model.skus.find(option => option.id === line.skuId);
    // The save takes a fraction the draft already had for this beer, and no other.
    const kept = model.lines.some(saved => saved.skuId === line.skuId && Number(saved.qty) === Number(line.qty));
    return { ...line, unitPriceCents: sku?.unitPriceCents, whole: kept ? undefined : sku?.whole };
  });
  const estimate = itemsEstimate(priced);
  function updateLine(index: number, patch: Partial<EditDraftOrderModel["lines"][number]>) {
    setLines(previous => previous.map((line, i) => i === index ? { ...line, ...patch } : line));
  }
  return <form className="contents" onSubmit={event => {
    event.preventDefault();
    if (reason || busy) return;
    onSave?.({ shipToId: model.kind === "wholesale" ? shipToId : undefined, requestedShipDate: requestedShipDate || null, poNumber,
      note: note === model.note ? undefined : note, pickup: pickup === model.pickup ? undefined : pickup,
      lines: lines.map(line => ({ skuId: line.skuId, qty: Number(line.qty) })) });
  }}>
    {E.back("Order", "Edit draft", undefined, model.backHref)}
    {E.fld("Order", model.title)}
    {E.fld(model.kind === "wholesale" ? "Customer" : "Kind", model.customer)}
    {model.kind === "wholesale" && E.pick("Ship-to", shipToId, model.shipTos.map(option => ({ value: option.id, label: option.label })), { onChange: setShipToId, disabled: busy, required: true })}
    {E.group("Beer")}
    {feedback}
    {priced.map((line, index) => {
      const errors = touched.shown(index) ? lineErrors[index] : {};
      const ids = lineErrorIds(`${errorPrefix}-${index}`, errors);
      return <div key={index}>
      {E.row(<OrderSkuPicker label={`Line ${index + 1} SKU`} value={line.skuId} options={model.skus} invalid={Boolean(errors.sku)} errorId={ids.sku} onChange={value => updateLine(index, { skuId: value })} />,
        "", <OrderQuantity label={`Line ${index + 1} quantity`} value={line.qty} onChange={qty => updateLine(index, { qty })} onBlur={() => touched.touch(index)} required id={`${errorPrefix}-${index}-qty`} error={errors.qty} />,
        "", undefined, E.polite(skuIds.includes(line.skuId) && orderLineDetail(line.skuId, line.unitPriceCents, atp)))}
      <LineErrorMessages id={`${errorPrefix}-${index}`} errors={errors} />
      {lines.length > 1 && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setLines(previous => previous.filter((_, i) => i !== index)); touched.remove(index); }}>Remove</Button>}
    </div>;
    })}
    <Button type="button" variant="ghost" className="w-fit" disabled={busy} onClick={() => setLines(previous => [...previous, { skuId: "", qty: "" }])}>Add line</Button>
    {estimate && E.fld("Items estimate", estimate)}
    {E.group("Fulfillment")}
    {model.kind === "wholesale" && <PickupSwitch on={pickup} onChange={setPickup} disabled={busy} />}
    {E.edit("Requested ship date", requestedShipDate, "date", undefined, { onChange: setRequestedShipDate, disabled: busy })}
    {dateWarning && E.note(dateWarning)}
    {E.edit("Customer PO", poNumber, "text", undefined, { onChange: setPoNumber, disabled: busy })}
    {E.edit("Note", note, "text", undefined, { onChange: setNote, disabled: busy })}
    {model.kind === "wholesale" && E.info("Saving reprices every line at current prices.")}
    {E.sp()}
    {E.pin(<>
      <CommandFormMessage error={error} />
      {E.submit("Save draft", { submitting: busy, reason })}
    </>)}
  </form>;
}

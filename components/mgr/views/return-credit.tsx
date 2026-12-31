"use client";

import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { OrderQuantity } from "./new-order";
import { returnQuantityError, type ReturnCreditSourceView, type ReturnCreditViewModel } from "@/lib/mgr/return-credit-view";
import { useTouchedLines } from "@/lib/mgr/touched-lines";
import { plural } from "@/lib/mgr/plural";
import type { ReactNode } from "react";
import { useState } from "react";

/** How much of each line came back from each source it shipped from. A line
 *  with one shipped source has nothing to split, so it gets no box. */
export function ReturnSourcesView({ groups, quantities = {}, onQuantity }: {
  groups: { key: string; name: string; sources: ReturnCreditSourceView[] }[];
  quantities?: Record<string, string>; onQuantity?: (id: string, value: string) => void;
}) {
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const split = groups.filter(group => group.sources.length > 1);
  if (!split.length) return null;
  return <>
    {E.ttl("Original shipped source")}
    {split.map(group => <div key={group.key} className="flex flex-col gap-2">
      {E.ttl(group.name)}
      {group.sources.map(source => {
        const value = quantities[source.id] ?? "";
        const { maxReturning, step } = source;
        const shown = !onQuantity || touched.has(source.id) || Number(value) > maxReturning;
        return <div key={source.id}>{E.edit(source.label + " (" + source.shipped + " originally shipped)", value, "number", undefined, {
          id: `return-source-${source.id}`, min: "0", max: maxReturning, step,
          error: shown ? returnQuantityError(value, { maxReturning, step }) : undefined,
          onBlur: () => setTouched(previous => previous.has(source.id) ? previous : new Set(previous).add(source.id)),
          onChange: onQuantity ? (nextValue: string) => onQuantity(source.id, nextValue) : undefined,
          placeholder: "Quantity from this source", "aria-label": `${group.name} · ${source.label} return quantity`,
        })}</div>;
      })}
    </div>)}
  </>;
}

/** `reason` is the selected chip; `blockedReason` (returnCreditReason) says why
 *  Return shipment is withheld. A bad quantity is marked under its field once
 *  the field is left, or immediately when it is above what can
 *  be returned, which further typing cannot fix. */
export function ReturnCreditView({ model, warning, sources, footer, tape, reason, quantities, onQuantity, onReason, onReturnTo, bins, binId = "", onBin, returnEmptyKegs = false, onReturnEmptyKegs, messages, submitting = false, blockedReason }: {
  model: ReturnCreditViewModel; warning?: string; sources?: ReactNode; footer?: ReactNode;
  tape?: [ReactNode, ReactNode?][]; reason?: number;
  quantities?: Record<string, string>; onQuantity?: (id: string, value: string) => void;
  onReason?: (index: number) => void; onReturnTo?: (id: string) => void;
  bins?: { id: string; name: string }[]; binId?: string; onBin?: (id: string) => void;
  returnEmptyKegs?: boolean; onReturnEmptyKegs?: (value: boolean) => void;
  messages?: ReactNode; submitting?: boolean; blockedReason?: string | null;
}) {
  const selectedReason = reason ?? model.reason;
  const touched = useTouchedLines(!onQuantity);
  return <>
    {E.back(model.backTo, model.title, undefined, model.backHref)}
    {model.refusedHref && E.row("Refused beer to return and credit", plural(model.qtyRefused, "unit"), E.act("Return and credit", "attention", model.refusedHref), "w")}
    {model.qtyRefused === 0 && model.lines.every(line => line.maxReturning === 0) && E.info("No quantities remaining to return or refund")}
    {model.lines.map((line, index) => {
      const value = quantities?.[line.key] ?? String(line.qty);
      const shown = touched.shown(index) || Number(value) > line.maxReturning;
      return <div key={line.key}>{E.row(line.name, line.detail,
        <OrderQuantity label={`${line.name} return quantity`} value={value} max={line.maxReturning} step={line.step} id={`return-qty-${line.key}`}
          error={shown ? returnQuantityError(value, line) : undefined} onBlur={() => touched.touch(index)}
          onChange={onQuantity && (next => onQuantity(line.key, next))} />)}</div>;
    })}
    {!model.returningBeer && model.lines.some(line => line.kind === "keg_deposit" && line.maxReturning > 0) && E.row("Check in empty kegs with this refund", "Turn on only if empty kegs are arriving now, not if they were already recorded.", E.sw(returnEmptyKegs, "Check in empty kegs with this refund", onReturnEmptyKegs))}
    {model.returningBeer && E.chips(model.reasons, selectedReason, onReason && { onChange: onReason, label: "Reason" })}
    {(model.returningBeer || returnEmptyKegs) && <>
      {E.pick("Return to", model.returnToId, model.returnToOptions.map(option => ({ value: option.id, label: option.label })), { onChange: onReturnTo, placeholder: "Select location", required: true })}
      {bins !== undefined && E.pick("Return to bin", binId, [{ value: "", label: "Choose bin" }, ...(bins.map(bin => ({ value: bin.id, label: bin.name })))], { onChange: onBin, required: true })}
    </>}
    {E.polite(model.creditInfo)}
    {E.tape(tape ?? model.tape.map(([label, value]) => [label, <span key={label} className="inline-block min-w-20 text-right">{value}</span>]))}
    {model.returningBeer && E.polite(model.note)}
    {sources}
    {messages}
    {warning && E.note(warning, "alert")}
    {E.sp()}
    {footer !== undefined ? footer : E.pin(<IrreversibleSubmit label="Return shipment" submitting={submitting} reason={blockedReason} />)}
  </>;
}

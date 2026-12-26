"use client";

import type { ReactNode } from "react";
import { BRIGHT_ON, E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { OrderQuantity } from "./new-order";
import { BrandedName } from "@/components/mgr/views/branded-name";
import type { ShipViewModel } from "@/lib/mgr/ship-view";

export function ShipView({ model, notice, sources, footer, tape, invoiceTiming, quantities, onQuantity, reasons, onReason, shippedOn = "", today, onShippedOn, carrier = "", tracking = "", onCarrier, onTracking, onInvoiceTiming, messages, submitting = false, reason }: {
  model: ShipViewModel;
  /** Says what became of entries kept from before a reload. */
  notice?: ReactNode; sources?: ReactNode; footer?: ReactNode;
  tape?: [ReactNode, ReactNode?][]; invoiceTiming?: number;
  quantities?: Record<string, string>; onQuantity?: (key: string, value: string) => void;
  /** Shortage reason per line key; a line shipped below ordered asks for one. */
  reasons?: Record<string, string>; onReason?: (key: string, value: string) => void;
  /** The day the beer left (ISO), no later than `today`, the brewery's day. */
  shippedOn?: string; today?: string; onShippedOn?: (value: string) => void;
  carrier?: string; tracking?: string; onCarrier?: (value: string) => void; onTracking?: (value: string) => void;
  onInvoiceTiming?: (timing: "now" | "on_delivery") => void;
  /** Why Ship order is withheld, printed beside it; absent when ready. */
  messages?: ReactNode; submitting?: boolean; reason?: string | null;
}) {
  const timing = model.pickup ? 0 : invoiceTiming ?? (model.invoiceTiming === "on_delivery" ? 1 : 0);
  return <>
    {E.back(model.backTo, model.title, undefined, model.backHref)}
    {notice}
    {E.fld("Fulfillment source", model.fulfillmentSource)}
    {model.lines.map(line => <div key={line.key}>{E.row(<BrandedName name={line.name} alias={line.alias} />, line.detail,
      <OrderQuantity label={`${line.name} shipped quantity`} value={quantities?.[line.key] ?? line.qty} max={line.picked} step="0.01" required onChange={onQuantity && (value => onQuantity(line.key, value))} />, line.tone ?? "")}
      {line.tone === "w" && E.edit("Reason", reasons?.[line.key] ?? line.shortReason ?? "", "text", undefined, {
        required: true, placeholder: "Why this line ships short", "aria-label": `${line.name} shortage reason`,
        onChange: onReason && (value => onReason(line.key, value)),
      })}</div>)}
    {model.shortNote && E.info(model.shortNote)}
    {E.edit("Shipped on", shippedOn, "date", undefined, { onChange: onShippedOn, max: today, required: true })}
    {E.edit("Carrier", carrier, "text", undefined, { onChange: onCarrier, placeholder: "optional" })}
    {E.edit("Tracking", tracking, "text", undefined, { onChange: onTracking, placeholder: "optional" })}
    <ToggleGroup type="single" size="sm" className="flex-wrap justify-start" value={onInvoiceTiming ? String(timing) : undefined} defaultValue={onInvoiceTiming ? undefined : String(timing)}
      onValueChange={value => { if (value !== "") onInvoiceTiming?.(value === "1" ? "on_delivery" : "now"); }}>
      <ToggleGroupItem value="0" className={BRIGHT_ON}>Invoice now</ToggleGroupItem>{!model.pickup && <ToggleGroupItem value="1" className={BRIGHT_ON}>On delivery</ToggleGroupItem>}
    </ToggleGroup>
    {model.pickup && E.info("A pickup order is invoiced when it ships.")}
    {E.tape(tape ?? model.tape)}
    {sources}
    {messages}
    {E.sp()}
    {footer !== undefined ? footer : E.pin(<IrreversibleSubmit label="Ship order" reason={reason} submitting={submitting} busy="Shipping…" />)}
  </>;
}

"use client";

// components/mgr/views/short-pick.tsx — the Short pick sheet body: one short
// line's count, a required reason and the order adjustment preview.
// The sheet (CommandForm) carries the title, so the body draws no back link.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { OrderQuantity } from "./new-order";
import type { ShortPickViewModel } from "@/lib/mgr/short-pick-view";

export function ShortPickView({ model, footer, reason, reasonValue = "", onReason, countedValue, onCounted, messages, needs, submitting = false, disabled = false }: {
  model: ShortPickViewModel; footer?: ReactNode; reason?: ReactNode;
  /** What the adjustment still needs (shortPickNeeds), printed above the withheld button. */
  needs?: ReactNode;
  reasonValue?: string; onReason?: (value: string) => void;
  countedValue?: string; onCounted?: (value: string) => void;
  messages?: ReactNode; submitting?: boolean; disabled?: boolean;
}) {
  const counted = countedValue ?? String(model.counted);
  return <>
    {E.fld("Order · source", model.source)}
    {E.row(model.lineName, model.orderedLabel, <OrderQuantity label="Counted" value={counted} onChange={onCounted} />, "w")}
    {reason !== undefined ? reason : E.edit("Reason", reasonValue, "text", undefined, { onChange: onReason, required: true, "aria-label": "Reason" })}
    {E.ttl(model.resolveTitle)}
    {/* A count of zero cannot be saved here (shortPickNeeds), so say who can clear the line. A blank count previews nothing. */}
    {counted && E.info(Number(counted) === 0
      ? "Nothing to pick? Ask Sales or Admin to remove the line or cancel the order."
      : <>Order line {model.ordered} {E.arrow()} {counted}. The missing quantity is cancelled, not backordered, and the customer sees “adjusted”.</>)}
    {messages}
    {E.sp()}
    {footer !== undefined ? footer : E.pin(E.submit(model.verb, { reason: needs, submitting, disabled }))}
  </>;
}

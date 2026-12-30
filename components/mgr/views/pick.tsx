"use client";

// components/mgr/views/pick.tsx — the Pick sheet: one row per SKU under its
// format heading, the product with its ordered amount, and the count field
// beside it. A row fits a phone, where a four-column table scrolled the count
// off screen. Under them, each bin and lot that holds the beer, as Ship lists
// them; printing the page prints them too. A valid count below ordered shows Short.
// A count outside 0 to ordered is named under its field, and Done picking says
// why it is withheld; a source holding less than ordered is noted under Ordered.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { OrderQuantity } from "./new-order";
import { startsGroup } from "@/lib/mgr/brand-lines";
import { BrandedName } from "./branded-name";
import type { PickViewModel } from "@/lib/mgr/pick-view";

export function PickView({ model, notice, footer, quantities, onQuantity, onShort, onPrint, messages, submitting = false, disabled = false }: {
  model: PickViewModel;
  /** Says that counts kept from an earlier visit are back; left off the printed sheet. */
  notice?: ReactNode;
  footer?: ReactNode; quantities?: Record<string, string>;
  onQuantity?: (key: string, value: string) => void; onShort?: (key: string) => void;
  onPrint?: () => void; messages?: ReactNode; submitting?: boolean;
  /** A validation/restore gate disables saving without claiming an in-flight command. */
  disabled?: boolean;
}) {
  // The heading gives a line's format once, so its controls name the format too.
  const named = (line: PickViewModel["lines"][number]) => `${line.group ? `${line.group} ` : ""}${line.name}`;
  return <>
    {E.back(model.backTo, model.title, undefined, model.backHref)}
    {E.polite(model.subtitle)}
    {notice && <div className="contents print:hidden">{notice}</div>}
    {model.note && E.fld("Note", <span className="wrap-anywhere">{model.note}</span>)}
    {model.lines.map((line, i) => <Fragment key={line.key}>
      {startsGroup(model.lines, i) && E.ttl(line.group)}
      {E.row(<BrandedName name={line.name} alias={line.alias} />, <>Ordered {line.ordered}{line.available && ` · ${line.available}`}</>,
        // Short stacks under the count on a phone so the row stays narrow; it sits left of the count from md up.
        <div className="flex flex-col items-end gap-1 md:flex-row-reverse md:items-center md:gap-2">
          <div className="w-32 pointer-coarse:w-38"><OrderQuantity id={`pick-${line.key}`} label={`${named(line)} quantity`} value={quantities?.[line.key] ?? line.qty} max={line.ordered} error={line.error} onChange={onQuantity && (value => onQuantity(line.key, value))} /></div>
          {line.tone === "w" && <Button type="button" size="sm" variant="outline" onClick={() => onShort?.(line.key)}>Short</Button>}
        </div>, "", undefined,
        line.sources?.length ? <ul aria-label={`${named(line)} is in`} className="text-sm text-muted-foreground">
          {line.sources.map(source => <li key={source}>{source}</li>)}
        </ul> : undefined)}
    </Fragment>)}
    {E.btn("Print pick sheet", "ghost", undefined, onPrint, { type: "button" })}
    {messages}
    {E.sp()}
    {footer !== undefined ? footer : E.pin(E.submit("Done picking", { submitting, disabled, reason: model.reason }))}
  </>;
}

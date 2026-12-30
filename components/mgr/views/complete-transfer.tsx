// components/mgr/views/complete-transfer.tsx — Complete transfer drawing.
"use client";
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { OrderQuantity } from "./new-order";
import type { CompleteTransferViewModel } from "@/lib/mgr/complete-transfer-view";

export function CompleteTransferView({
  model,
  notice,
  sources,
  footer,
  tape,
  quantities,
  onQuantity,
  messages,
  submitting = false,
  reason,
}: {
  sources?: ReactNode;
  model: CompleteTransferViewModel;
  /** Says what became of entries kept from before a reload. */
  notice?: ReactNode;
  footer?: ReactNode;
  tape?: [ReactNode, ReactNode?][];
  quantities?: Record<string, string>;
  onQuantity?: (key: string, value: string) => void;
  /** Why Complete transfer is withheld, printed beside it; absent when ready. */
  messages?: ReactNode; submitting?: boolean; reason?: string | null;
}) {
  return (
    <>
      {E.back(model.backTo, "Complete transfer", undefined, model.backHref)}
      {notice}
      {E.fld(<>From {E.arrow(null)} to</>, <>{model.fromLabel} {E.arrow()} {model.toLabel}</>)}
      {model.lines.map((line) => (
        <Fragment key={line.key}>{E.row(line.name, `move / picked · ${line.detail}`, <OrderQuantity label={`${line.name} transfer quantity`} value={quantities?.[line.key] ?? line.qty} max={line.picked} step="0.01" required onChange={onQuantity && (value => onQuantity(line.key, value))} />, line.tone ?? "")}</Fragment>
      ))}
      {E.tape((tape ?? model.tape).map(([label, volume], index) => [label, <span key={index} className="whitespace-nowrap">{volume}</span>]))}
      {sources}
      {messages}
      {E.sp()}
      {E.info("Moves the beer now. This cannot be undone.")}
      {footer !== undefined ? footer : E.pin(<IrreversibleSubmit label="Complete transfer" reason={reason} submitting={submitting} busy="Completing…" />)}
    </>
  );
}

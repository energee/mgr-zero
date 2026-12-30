"use client";

import { useState } from "react";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { transferLineStatus, transferReceiveReason, transferReceiveSources, transferRouteReason, transferSourceQty, type TransferReceiveLine, type TransferSourceLine } from "@/lib/mgr/transfer-detail-view";
import { submitReason } from "@/lib/mgr/submit-reason";

export type TransferActionBindings = {
  busy?: boolean;
  blocked?: boolean;
  cancelBlockedReason?: string;
  error?: string | null;
  /** The transfer is in transit: its pick can no longer change, so Add to route refuses a different quantity. */
  pickFixed?: boolean;
  onReceive?: (lines: TransferReceiveLine[]) => void;
  /** Opens the route builder with this transfer; absent when it already has a stop. */
  onAddToRoute?: (lines: TransferReceiveLine[]) => void;
  onCancel?: (reason: string) => Promise<boolean>;
};

/** The lot quantities, next verb, and cancellation surface have one drawing. */
export function TransferActionsView({ lines, busy = false, blocked = false, cancelBlockedReason, error, pickFixed = false, onReceive, onAddToRoute, onCancel }: TransferActionBindings & { lines: TransferSourceLine[] }) {
  const [quantities, setQuantities] = useState<Record<string, Record<string, string>>>({});
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const trimmedReason = reason.trim();
  const reasonMissing = !trimmedReason;
  const disabled = busy || blocked;
  const receiveReason = transferReceiveReason(lines, quantities);
  const routeReason = transferRouteReason(lines, quantities, pickFixed);

  function changeCancelOpen(next: boolean) {
    // Only a send in flight holds the dialog open. A saved request (blocked) does not: Retry saved request is on the page behind it.
    if (!next && busy) return;
    setCancelOpen(next);
    if (!next) setReason("");
  }

  return (
    <div className="flex flex-col gap-2">
      {lines.map(line => (
        <div key={line.id} className="flex flex-col gap-2 border-b pb-3">
          <p>{transferLineStatus(line, quantities[line.id], Boolean(onAddToRoute) && !pickFixed)}</p>
          {line.sources.map(source => {
            const sourceKey = source.lotId ?? "";
            return <div key={sourceKey}>
              {E.edit(`${source.name} · ${source.lotCode ?? "Untracked / legacy stock"} · ${source.qty} available`, transferSourceQty(quantities[line.id]?.[sourceKey], line.sources.length, line.qty), "number", undefined, {
                min: 0,
                max: source.qty,
                step: line.step,
                disabled,
                onChange: qty => setQuantities(previous => ({ ...previous, [line.id]: { ...previous[line.id], [sourceKey]: qty } })),
              })}
            </div>;
          })}
        </div>
      ))}
      {blocked && E.note("An earlier transfer action may have completed. Use Retry saved request before you receive, route or cancel it.")}
      {cancelBlockedReason && E.note(cancelBlockedReason)}
      {E.pin(<>
        <IrreversibleSubmit label="Receive" type="button" disabled={disabled} reason={receiveReason} onClick={() => onReceive?.(transferReceiveSources(lines, quantities))} />
        {onAddToRoute && E.submit("Add to route", {
          type: "button",
          variant: "outline",
          disabled: disabled || Boolean(routeReason),
          // Receive prints the same sentence just above.
          reason: routeReason === receiveReason ? null : routeReason,
          onClick: () => onAddToRoute(transferReceiveSources(lines, quantities)),
        })}
        <CommandForm open={cancelOpen} onOpenChange={changeCancelOpen} title="Cancel transfer" trigger={E.btn("Cancel transfer", disabled || cancelBlockedReason ? "g disabled" : "g")}>
          <form className="flex flex-col gap-4" onSubmit={async event => {
            event.preventDefault();
            event.stopPropagation();
            if (disabled || cancelBlockedReason || reasonMissing) return;
            if (onCancel && await onCancel(trimmedReason)) changeCancelOpen(false);
          }}>
            {E.edit("Reason", reason, "text", undefined, { required: true, maxLength: 500, disabled, onChange: setReason })}
            <p className="text-sm text-muted-foreground">Nothing has left the source bin, so no stock moves.</p>
            <CommandFormMessage error={error} />
            <CommandFormFooter>{E.submit("Cancel transfer", { variant: "destructive", submitting: busy, busy: "Cancelling…", reason: blocked ? "Resolve the saved request first." : submitReason(reasonMissing ? ["a reason"] : []) })}</CommandFormFooter>
          </form>
        </CommandForm>
      </>)}
      {!cancelOpen && <CommandFormMessage error={error} />}
    </div>
  );
}

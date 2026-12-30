// app/(app)/orders/[id]/short-pick-form.tsx — the Short pick sheet over Pick
// (#1503): PickForm mounts it for the line whose Short was tapped, with that
// line's working count. It draws the shared ShortPickView in a CommandForm and
// sends resolve_short_pick; success drops the resolved line from the tab's
// working counts and closes, and the refresh reloads that line on Pick.
"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useCommandContext } from "@/lib/brewery-provider";
import { pickCountDraftKey, reconcileShortPick } from "@/lib/mgr/pick-counts";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { ShortPickView } from "@/components/mgr/views/short-pick";
import { Button } from "@/components/ui/button";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { shortPickNeeds, toShortPickViewProps, type ShortPickSnapshot } from "@/lib/mgr/short-pick-view";

export function ShortPickForm({ snapshot, onClose, onSaved, onChanged }: {
  snapshot: ShortPickSnapshot; onClose: () => void;
  /** The short pick is saved: Pick closes the sheet and waits for the order to be read again. */
  onSaved: () => void;
  /** The order changed under this count: Pick closes the sheet, says why, and the line is counted again there. */
  onChanged: (message: string) => void;
}) {
  const router = useRouter();
  const committed = useRef(false);
  const [saved, setSaved] = useState(false);
  const key = pickCountDraftKey(useCommandContext(), snapshot.order.id);
  const [qty, setQty] = useState(String(snapshot.line.qty_picked ?? 0));
  // Fixed when the sheet opens: a refresh behind it must not vouch for a count made before it (#2707).
  const [ordered] = useState(Number(snapshot.line.qty_ordered));
  const [reason, setReason] = useState("");
  const { busy, error, setError, run } = useCommandAction();
  const model = toShortPickViewProps({ ...snapshot, line: { ...snapshot.line, qty_picked: Number(qty) } });
  const needs = shortPickNeeds(model.ordered, qty, reason);
  return <CommandForm open onOpenChange={open => { if (!open && !busy) onClose(); }} title={model.title}>
    <form className="flex flex-col gap-2" onSubmit={event => {
      event.preventDefault();
      if (needs || busy || committed.current) return;
      void run("resolve_short_pick", { orderId: snapshot.order.id, lineId: snapshot.line.id, qtyPicked: Number(qty), ordered, reason, resolution: "adjust_down" },
        () => {
          committed.current = true; setSaved(true);
          try { reconcileShortPick(sessionStorage, key, snapshot.line.id); }
          catch {
            setError("Short pick saved, but working counts could not be updated. Check the saved quantities on Pick.");
            return;
          }
          onSaved();
        }, {
          // The order may have changed while Pick was open: read it again.
          onFailure: ({ kind, code, message }) => {
            if (kind !== "definitive") return;
            if (code === "conflict") onChanged(message);
            router.refresh();
          },
        });
    }}>
      <ShortPickView model={model} countedValue={qty} onCounted={setQty} reasonValue={reason} onReason={setReason}
        needs={needs} submitting={busy} disabled={saved} messages={<><CommandFormMessage error={error} />{saved && error && <Button type="button" variant="outline" onClick={onClose}>Back to Pick</Button>}</>} />
    </form>
  </CommandForm>;
}

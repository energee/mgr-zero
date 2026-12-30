// app/(app)/orders/[id]/order-lines-form.tsx — the Order page with its lines
// changed in place (#1503). Ordered is the shared number field, ✕ removes a
// line, and Add line appends one that picks its SKU. Once anything differs from
// the order, a required Reason (one of ORDER_CHANGE_REASONS: the order is
// confirmed or picked) with its Note, Save lines (adjust_order_lines with every
// kept and added line) and Discard changes appear: Reason and Note under the
// lines, the two verbs in a bar stuck to the bottom of the scroll (SaveBar). The
// change is kept in this tab until it is saved or discarded
// (lib/mgr/order-lines-draft.ts, #2457). A zero,
// negative or blank quantity shows its correction under the field and holds
// Save lines (orderQtyError); over stock only warns. A save remounts
// OrderLinesEditor (keyed on the saved lines) with fresh state, while
// OrderLinesForm keeps that save's ATP warnings under the lines, after
// "Lines saved." (#1088). useLineQuantities and SaveLinesActions are shared
// with Confirm order (confirm/confirm-buttons.tsx), which edits quantities only.
"use client";

import { useEffect, useState, type ComponentProps, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { SaveBar } from "@/components/mgr/views/brew-prep";
import { OrderView } from "@/components/mgr/views/order";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { useCommandContext } from "@/lib/brewery-provider";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { linesBasis, orderLinesDraftKey, readLinesDraft, writeLinesDraft, type LineEdits, type SavedLine } from "@/lib/mgr/order-lines-draft";
import { orderQtyError } from "@/lib/order-form-rules";
import { AtpWarnings, atpWarnings, type AtpWarning } from "./atp-warnings";

/** The order as saved: no quantity changed, no line added or removed, no reason. */
function noEdits(lines: SavedLine[]): LineEdits {
  return { qtys: Object.fromEntries(lines.map((l) => [l.id, String(Number(l.qty_ordered))])), added: [], removed: [], reason: "", reasonCode: "" };
}
const keptLines = (lines: SavedLine[], edits: LineEdits) => lines.filter((l) => !edits.removed.includes(l.id));
/** Whether the edits would change the order. A reason alone does not. */
function linesChanged(lines: SavedLine[], edits: LineEdits): boolean {
  return edits.added.length > 0 || edits.removed.length > 0 || keptLines(lines, edits).some((l) => edits.qtys[l.id] !== String(Number(l.qty_ordered)));
}

/** The edited quantities, added and removed lines, and Reason; onSubmit sends
 *  adjust_order_lines with every kept and added line, then calls onSaved with its result.
 *  With `coded` (a confirmed or picked order) the reason is a code from ORDER_CHANGE_REASONS
 *  and `reason` is its note, required only for other; without it (Confirm order's
 *  submitted order) `reason` is the required free text.
 *  `skus` are the ones an added line may pick. An added line put back with a SKU no longer among them holds the save, because its picker reads blank.
 *  `onEdit` hears every change made on screen; setEdits, which puts back kept changes, does not call it. */
export function useLineQuantities(orderId: string, lines: SavedLine[], { onSaved, onEdit, coded = false, skus = [] }: {
  onSaved?: (data: unknown) => void; onEdit?: (edits: LineEdits) => void; coded?: boolean; skus?: { id: string }[];
} = {}) {
  const action = useCommandAction();
  const [edits, setEdits] = useState(() => noEdits(lines));
  const [reviewedLines] = useState(lines);
  const { qtys, added, removed, reason, reasonCode } = edits;
  const kept = keptLines(reviewedLines, edits);
  const changed = linesChanged(reviewedLines, edits);
  function change(patch: Partial<LineEdits>) {
    const next = { ...edits, ...patch };
    // A refused save's error describes the edits as they were.
    action.setError(null);
    setEdits(next);
    onEdit?.(next);
  }
  // Each kept or added line's quantity correction by line key; any one holds Save lines.
  const qtyErrors = Object.fromEntries([...kept.map((l) => l.id), ...added.map((l) => l.key)]
    .flatMap((key) => { const error = orderQtyError(qtys[key] ?? ""); return error ? [[key, error]] : []; }));
  const qtyInvalid = Object.keys(qtyErrors).length > 0;
  return {
    action, qtys, qtyErrors, qtyInvalid, reason, reasonCode, changed, added, removed, setEdits,
    setReason: (value: string) => change({ reason: value }),
    setReasonCode: (value: string) => change({ reasonCode: value }),
    setQty: (key: string, value: string) => change({ qtys: { ...qtys, [key]: value } }),
    addLine: () => change({ added: [...added, { key: crypto.randomUUID(), skuId: "" }] }),
    setSku: (key: string, skuId: string) => change({ added: added.map((l) => (l.key === key ? { ...l, skuId } : l)) }),
    removeLine: (key: string) => {
      if (added.some((l) => l.key === key)) change({ added: added.filter((l) => l.key !== key) });
      else change({ removed: [...removed, key] });
    },
    discard: () => change(noEdits(lines)),
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      // A dialog form inside the page (Cancel order) bubbles its submit here
      // through the React tree; only this form's own submit saves lines.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (!changed || action.busy || qtyInvalid) return;
      const trimmedReason = reason.trim();
      if (coded && !reasonCode) { action.setError("Choose a reason"); return; }
      if (coded && reasonCode === "other" && !trimmedReason) { action.setError("Add a note for Other"); return; }
      if (!coded && !trimmedReason) { action.setError("Reason required"); return; }
      if (added.some((l) => !skus.some((sku) => sku.id === l.skuId))) { action.setError("Choose a SKU for each added line, or remove it."); return; }
      // A blank quantity is held above with its line's correction, never dropped:
      // adjust_order_lines replaces every line, so dropping it would remove the SKU (#433).
      void action.run("adjust_order_lines", { orderId, expectedLines: Object.fromEntries(reviewedLines.map(line => [line.id, Number(line.qty_ordered)])), ...(coded ? { reasonCode } : {}), ...(trimmedReason ? { reason: trimmedReason } : {}), lines: [
        ...kept.map((l) => ({ skuId: l.sku_id, qty: Number(qtys[l.id]) })),
        ...added.map((l) => ({ skuId: l.skuId, qty: Number(qtys[l.key]) })),
      ] }, onSaved);
    },
  };
}

/** The save error, then Save lines (the form's submit; held while a quantity is wrong) and Discard changes. */
export function SaveLinesActions({ edit }: { edit: ReturnType<typeof useLineQuantities> }) {
  return <>
    <CommandFormMessage error={edit.action.error} />
    <div className="grid grid-cols-2 gap-2 md:flex md:justify-end">
      <Button type="submit" disabled={edit.action.busy || edit.qtyInvalid}>{edit.action.busy ? "Saving…" : "Save lines"}</Button>
      <Button type="button" variant="outline" disabled={edit.action.busy} onClick={edit.discard}>Discard changes</Button>
    </div>
  </>;
}

type ViewProps = Omit<ComponentProps<typeof OrderView>, "quantities" | "onQuantity" | "reason" | "onReason" | "reasonCode" | "onReasonCode" | "lineActions" | "lineEdit">;
type FormProps = {
  orderId: string;
  lines: SavedLine[];
  /** False for a role or status adjust_order_lines refuses: the page then reads as before. */
  editable: boolean;
  /** list_skus as picker options, for an added line and the warnings' names. */
  skus: { id: string; label: string }[];
} & ViewProps;

// What became of the kept changes, said in the save bar.
const RESTORED = "Restored your unsaved line changes.";
const NOT_KEPT = "These changes could not be kept in this tab. They are lost if you leave the order before saving.";
const CHANGED = "This order's lines changed since you edited them, so your unsaved changes were not restored.";
const OVER = "This order's lines can no longer be changed, so your unsaved line changes were dropped.";
const UNREADABLE = "Your unsaved line changes could not be read. Enter them again.";

/** One edit of the saved lines, kept in this tab as it changes; OrderLinesForm remounts it after each save. */
export function OrderLinesEditor({ orderId, lines, editable, skus, warnings, onSaved, model, pickup, ...view }: FormProps & {
  /** The last save's ATP warnings, shown under the lines until the next change. */
  warnings: AtpWarning[];
  onSaved: (data: unknown) => void;
}) {
  const key = orderLinesDraftKey(useCommandContext(), orderId);
  const basis = linesBasis(lines);
  const checked = useKeptChecked();
  const [notice, setNotice] = useState<string | null>(null);
  function keep(next: LineEdits) {
    try {
      // Cleared first: a write that fails must not leave older changes to come back.
      sessionStorage.removeItem(key);
      if (linesChanged(lines, next)) writeLinesDraft(sessionStorage, key, basis, next);
      setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  }
  const edit = useLineQuantities(orderId, lines, { coded: true, skus, onEdit: keep, onSaved: (data) => { sessionStorage.removeItem(key); onSaved(data); } });
  const { setEdits } = edit;
  // The server drew this order without the tab's storage, so the kept changes come in after it loads.
  useEffect(() => {
    function restore() {
      try {
        const saved = sessionStorage.getItem(key);
        // Removed before it is read: a record that cannot be read would stay, and be checked again at every visit.
        if (!editable) sessionStorage.removeItem(key);
        const kept = readLinesDraft(saved, basis);
        if (kept === null) return;
        if (editable && typeof kept === "object") {
          setEdits(kept);
          setNotice(RESTORED);
          return;
        }
        sessionStorage.removeItem(key);
        if (kept !== "saved") setNotice(editable ? CHANGED : OVER);
      } catch { if (editable) setNotice(UNREADABLE); /* Otherwise the lines take no change, so there is nothing to enter again. */ }
    }
    if (checked) restore();
  }, [key, basis, editable, checked, setEdits]);
  const pickupAction = useCommandAction();
  // Held here and flipped on success: busy clears before the save's refresh
  // lands, and a click in that window must send the new value, not the old prop.
  const [pickupOn, setPickupOn] = useState(pickup?.value ?? false);
  const router = useRouter();
  const reorder = useCommandAction();
  const shown = { ...model, lines: model.lines.filter((l) => !edit.removed.includes(l.key)) };
  const lineActions = !edit.changed && warnings.length > 0
    ? <AtpWarnings warnings={warnings} skuNames={new Map(skus.map((sku) => [sku.id, sku.label]))} saved="Lines saved." />
    : undefined;
  // noValidate: onSubmit asks for what is missing, in the bar. The browser's own prompt would scroll to the hidden
  // select behind Reason and shift the whole page.
  return <form className="contents" noValidate onSubmit={edit.onSubmit}>
    <OrderView {...view} model={shown} quantities={edit.qtys} quantityErrors={edit.qtyErrors} onQuantity={editable ? edit.setQty : undefined}
      pickup={pickup ? { value: pickupOn, busy: pickupAction.busy, error: pickupAction.error,
        onChange: (value) => { void pickupAction.run("set_order_pickup", { orderId, pickup: value }, () => setPickupOn(value)); } } : undefined}
      reordering={reorder.busy} onReorderRefused={() => void reorder.run("reorder_refused_delivery", { orderId }, data => {
        const result = z.object({ order_id: z.string().uuid() }).parse(data);
        router.push(`/orders/${result.order_id}/edit`);
      })}
      lineEdit={editable ? { skus, added: edit.added, onAdd: edit.addLine, onSku: edit.setSku, onRemove: edit.removeLine } : undefined}
      reason={edit.reason} onReason={edit.changed ? edit.setReason : undefined}
      reasonCode={edit.reasonCode} onReasonCode={edit.changed ? edit.setReasonCode : undefined} lineActions={lineActions} />
    <CommandFormMessage error={reorder.error} />
    {edit.changed || notice ? <SaveBar>
      <p role="status" className="text-sm text-muted-foreground md:mr-auto">{notice ?? "Unsaved line changes"}</p>
      {edit.changed ? <SaveLinesActions edit={edit} /> : null}
    </SaveBar> : null}
  </form>;
}

/** Holds the last save's ATP warnings across the remount a save causes, so they show on the refreshed order. */
export function OrderLinesForm(props: FormProps) {
  const [warnings, setWarnings] = useState<AtpWarning[]>([]);
  // Also remounted once the lines can no longer be changed, so changes on screen go with the kept ones.
  return <OrderLinesEditor key={[props.editable, ...props.lines.map((l) => `${l.id}:${l.qty_ordered}`)].join()} {...props}
    warnings={warnings} onSaved={(data) => setWarnings(atpWarnings(data))} />;
}

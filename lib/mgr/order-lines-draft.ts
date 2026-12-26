// lib/mgr/order-lines-draft.ts — line changes typed on a confirmed or picked order,
// kept in sessionStorage per actor, brewery and order until they are saved, so
// leaving the order does not lose them. A sibling of order-draft.ts and
// ship-draft.ts: each draft has its own shape, so it has its own schema.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

export type SavedLine = { id: string; sku_id: string; qty_ordered: number };
const lineEdits = z.object({
  /** Quantity text by saved line id or added line key. */
  qtys: z.record(z.string(), z.string()),
  added: z.array(z.object({ key: z.string(), skuId: z.string() })),
  /** Saved line ids taken off the order. */
  removed: z.array(z.string()),
  reason: z.string(), reasonCode: z.string(),
});
export type LineEdits = z.infer<typeof lineEdits>;
const linesDraft = z.object({ basis: z.string(), edits: lineEdits });
const basisLines = z.array(z.tuple([z.string(), z.string(), z.number()]));

/** Kept changes are private to this actor, brewery, order and browser tab. */
export function orderLinesDraftKey(context: CommandContextExpectation, orderId: string) {
  return `mgr:order-lines:${context.actorId}:${context.breweryId}:${orderId}`;
}

/** What a change is typed against: the order's saved lines. */
export function linesBasis(lines: SavedLine[]): string {
  return JSON.stringify(lines.map(line => [line.id, line.sku_id, Number(line.qty_ordered)]));
}

/** Each SKU and its quantity, whatever the line ids and order: an added line gets its id only when it is saved. */
function skuQuantities(pairs: [string, number][]): string {
  return JSON.stringify(pairs.map(([skuId, qty]) => `${skuId}:${qty}`).sort());
}

/** Whether the saved lines in `basis` are what `edits` would have made of the lines in `before`. */
function holdsEdits(basis: string, before: string, edits: LineEdits): boolean {
  const kept = basisLines.parse(JSON.parse(before)).filter(([id]) => !edits.removed.includes(id));
  const edited: [string, number][] = [
    ...kept.map(([id, skuId]): [string, number] => [skuId, Number(edits.qtys[id])]),
    ...edits.added.map(({ key, skuId }): [string, number] => [skuId, Number(edits.qtys[key])]),
  ];
  const now = basisLines.parse(JSON.parse(basis)).map(([, skuId, qty]): [string, number] => [skuId, qty]);
  return skuQuantities(edited) === skuQuantities(now);
}

/** Storage errors reach the form. */
export function writeLinesDraft(storage: Pick<Storage, "setItem">, key: string, basis: string, edits: LineEdits) {
  storage.setItem(key, JSON.stringify({ basis, edits }));
}

/** The kept changes, or null when there are none. When the saved lines are no longer what they were typed against:
 *  "saved" if the order already holds the changes (a save whose answer was lost), else "changed". A malformed record
 *  throws; the form says so. */
export function readLinesDraft(saved: string | null, basis: string): LineEdits | "saved" | "changed" | null {
  if (saved === null) return null;
  const draft = linesDraft.parse(JSON.parse(saved));
  if (draft.basis === basis) return draft.edits;
  return holdsEdits(basis, draft.basis, draft.edits) ? "saved" : "changed";
}

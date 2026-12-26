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

/** Kept changes are private to this actor, brewery, order and browser tab. */
export function orderLinesDraftKey(context: CommandContextExpectation, orderId: string) {
  return `mgr:order-lines:${context.actorId}:${context.breweryId}:${orderId}`;
}

/** What a change is typed against: the order's saved lines. */
export function linesBasis(lines: SavedLine[]): string {
  return JSON.stringify(lines.map(line => [line.id, line.sku_id, Number(line.qty_ordered)]));
}

/** Storage errors reach the form. */
export function writeLinesDraft(storage: Pick<Storage, "setItem">, key: string, basis: string, edits: LineEdits) {
  storage.setItem(key, JSON.stringify({ basis, edits }));
}

/** The kept changes, null when there are none, or "changed" when the saved lines are no longer what they were
 *  typed against. A malformed record throws; the form says so. */
export function readLinesDraft(saved: string | null, basis: string): LineEdits | "changed" | null {
  if (saved === null) return null;
  const draft = linesDraft.parse(JSON.parse(saved));
  return draft.basis === basis ? draft.edits : "changed";
}

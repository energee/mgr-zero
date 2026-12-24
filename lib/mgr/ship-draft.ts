// lib/mgr/ship-draft.ts — what is entered on Ship or Complete transfer, kept in
// sessionStorage per actor, brewery and order until the order ships, so a reload
// or an expired session does not lose it. A sibling of order-draft.ts and
// pick-counts.ts: each draft has its own shape, so it has its own schema.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import type { ShipSources } from "@/lib/commands/orders";
import type { ShipSnapshot } from "./ship-view";

const byLine = z.record(z.string(), z.string());
const shipChoices = z.object({
  qtys: byLine,
  allocations: z.record(z.string(), z.array(z.object({ key: z.string(), qty: z.string(), toBinId: z.string() }))),
  reasons: byLine,
  /** Shipped on, only once someone picked a day. */
  pickedDay: z.string().optional(),
  carrier: z.string(), tracking: z.string(), invoiceTiming: z.enum(["now", "on_delivery"]),
});
export type ShipChoices = z.infer<typeof shipChoices>;
const shipDraft = z.object({ basis: z.string(), choices: shipChoices });

/** Kept choices are private to this actor, brewery, order and browser tab. */
export function shipDraftKey(context: CommandContextExpectation, orderId: string) {
  return `mgr:ship:${context.actorId}:${context.breweryId}:${orderId}`;
}

/** What choices are made against: the order's lines and their pick, the bins and lots holding them, and the bins they can go to. */
export function shipBasis(lines: ShipSnapshot["lines"], { stock, destinationBins }: ShipSources): string {
  return JSON.stringify([
    lines.map(line => [line.id, line.sku_id, line.qty_ordered, line.qty_picked, line.short_reason]),
    stock.map(source => [source.stock_id, source.bin_id, source.lot_id, source.qty]),
    destinationBins.map(bin => bin.id).sort(),
  ]);
}

/** Storage errors reach the form. */
export function writeShipDraft(storage: Pick<Storage, "setItem">, key: string, basis: string, choices: ShipChoices) {
  storage.setItem(key, JSON.stringify({ basis, choices }));
}

/** The kept choices, null when there are none, or "changed" when the order or its stock is no longer what
 *  they were made against. A malformed record throws; the form says so. */
export function readShipDraft(saved: string | null, basis: string): ShipChoices | "changed" | null {
  if (saved === null) return null;
  const draft = shipDraft.parse(JSON.parse(saved));
  return draft.basis === basis ? draft.choices : "changed";
}

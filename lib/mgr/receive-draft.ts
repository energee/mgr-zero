// lib/mgr/receive-draft.ts — what is entered while receiving a purchase order, kept in sessionStorage per actor,
// brewery and order until the receipt is saved, so a reload or a wrong Back does not lose a count made at the dock
// (#2769). A sibling of ship-draft.ts and order-draft.ts: each draft has its own shape, so it has its own schema.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const byLine = z.record(z.string(), z.string());
const receiveEntries = z.object({
  counts: byLine, lots: byLine, bestBy: byLine, costs: byLine,
  /** A crop year as typed; until one is, the field shows the year the lot code carries. */
  cropYears: byLine,
  locationId: z.string(), binId: z.string(),
  /** Received on, only once someone picked a day. */
  pickedDay: z.string().optional(),
});
export type ReceiveEntries = z.infer<typeof receiveEntries>;
const receiveDraft = z.object({ basis: z.string(), entries: receiveEntries });

/** Kept entries are private to this actor, brewery, order and browser tab. */
export function receiveDraftKey(context: CommandContextExpectation, poId: string) {
  return `mgr:receive:${context.actorId}:${context.breweryId}:${poId}`;
}

/** What a count is made against: the receipts saved so far and what each line still has due. The receipts are named
 *  because a receipt corrected to nothing leaves the same amounts due. */
export function receiveBasis(lines: { id: string; qty_open: number }[], receipts: { key: string }[]) {
  return JSON.stringify([receipts.map(receipt => receipt.key), lines.map(line => [line.id, line.qty_open])]);
}

/** Storage errors reach the form. */
export function writeReceiveDraft(storage: Pick<Storage, "setItem">, key: string, basis: string, entries: ReceiveEntries) {
  storage.setItem(key, JSON.stringify({ basis, entries }));
}

/** The kept entries, null when there are none, or "changed" when the order no longer waits for the same goods. A
 *  location or bin no longer offered comes back blank, so the form asks for it. A malformed record throws; the form says so. */
export function readReceiveDraft(saved: string | null, basis: string, { locations, bins }: {
  locations: { id: string }[]; bins: { id: string; location_id: string }[];
}): ReceiveEntries | "changed" | null {
  if (saved === null) return null;
  const draft = receiveDraft.parse(JSON.parse(saved));
  if (draft.basis !== basis) return "changed";
  const { entries } = draft;
  const locationId = locations.some(location => location.id === entries.locationId) ? entries.locationId : "";
  const binId = bins.some(bin => bin.id === entries.binId && bin.location_id === locationId) ? entries.binId : "";
  return { ...entries, locationId, binId };
}

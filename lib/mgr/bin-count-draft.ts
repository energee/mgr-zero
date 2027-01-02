// lib/mgr/bin-count-draft.ts — what is typed on a bin's Count sheet, kept in sessionStorage per actor, brewery and bin
// until the count is saved, so a reload or a wrong Back does not lose it (#2747). A sibling of order-draft.ts and
// ship-draft.ts: each draft has its own shape, so it has its own schema. It needs no basis: each count is stored under
// a key that holds the stock it was typed against (toBinCount), so a row whose stock moved comes back blank.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const binCountDraft = z.object({
  counts: z.record(z.string(), z.string()),
  /** Counted on, once someone picked a day or typed a count. */
  pickedDay: z.string().optional(),
  /** The count was sent, and its answer has not come. */
  sent: z.boolean(),
});
type BinCountDraft = z.infer<typeof binCountDraft>;
export type BinCountEntries = Omit<BinCountDraft, "sent">;

/** A kept count is private to this actor, brewery, bin and browser tab. */
export function binCountDraftKey(context: CommandContextExpectation, binId: string) {
  return `mgr:bin-count:${context.actorId}:${context.breweryId}:${binId}`;
}

/** Whether any beer has a count typed. A day alone is not worth keeping. */
export const hasCounts = ({ counts }: BinCountEntries) => Object.values(counts).some(count => count !== "");

/** Storage errors reach the form. */
export function writeBinCountDraft(storage: Pick<Storage, "setItem">, key: string, draft: BinCountDraft) {
  storage.setItem(key, JSON.stringify(draft));
}

/** The kept count, or null when there is none. A malformed record throws; the form says so. */
export function readBinCountDraft(saved: string | null): BinCountDraft | null {
  return saved === null ? null : binCountDraft.parse(JSON.parse(saved));
}

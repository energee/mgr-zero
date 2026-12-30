// lib/mgr/confirm-delivery-view.ts — view-model for Confirm delivery.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import { REFUSAL_REASONS } from "./enums";
import type { ShipToSnapshot } from "./ship-to-view";
import { submitReason } from "./submit-reason";

/** A delivered line: title "Brand · Format" (lineLabel), alias the brand's alias, muted under it. */
export type ConfirmDeliveryLineView = { key: string; title: string; alias?: string; qty: string };

export type ConfirmDeliveryViewModel = {
  backHref?: string;
  backTo?: string;
  title: string;
  heading: string;
  /** Undefined for an internal transfer; null for an unrecorded customer destination. */
  shipTo?: ShipToSnapshot | null;
  /** The order's note, typed by staff or the buyer. */
  note?: string;
  invoiceTiming: string;
  transfer?: boolean;
  lines: ConfirmDeliveryLineView[];
  receivedBy?: string;
  receivedSuggestions?: string[];
};

const stopDraft = z.object({
  basis: z.string(),
  entries: z.object({
    signedBy: z.string().optional(), refused: z.record(z.string(), z.string()),
    reason: z.string().refine(value => !value || REFUSAL_REASONS.some(reason => reason === value)),
    note: z.string(), transferRefused: z.boolean(),
  }),
});
export type DeliveryOutcomeDraft = z.infer<typeof stopDraft>["entries"];

export function initialDeliveryDraft(): DeliveryOutcomeDraft {
  return { refused: {}, reason: "", note: "", transferRefused: false };
}

export function deliveryDraftKey(context: CommandContextExpectation, stopId: string) {
  return `mgr:delivery:${context.actorId}:${context.breweryId}:${stopId}`;
}

/** Counts describe a particular set of shipped lines, not just a stop number. */
export function deliveryBasis(lines: ConfirmDeliveryLineView[]) {
  return JSON.stringify(lines.map(line => [line.key, line.qty]));
}

export function readDeliveryDraft(saved: string | null, basis: string) {
  if (saved === null) return null;
  const draft = stopDraft.parse(JSON.parse(saved));
  return draft.basis === basis ? draft.entries : "changed";
}

/** Each line with its count kept as typed (0 until typed) and an error unless it is a quantity from 0 to that line's `qty`. */
function countedRows(lines: ConfirmDeliveryLineView[], typed: Record<string, string>, noun: "refused" | "delivered") {
  return lines.map(line => {
    const value = typed[line.key] ?? "0";
    const qty = Number(value);
    const valid = /^\d+(?:\.\d{1,2})?$/.test(value) && Number.isFinite(qty) && qty <= Number(line.qty);
    return {
      ...line, value,
      error: valid ? undefined : `Enter a ${noun} quantity from 0 to ${line.qty}, with at most two decimal places and no exponent notation. Kegs must be whole.`,
    };
  });
}

/** The lines a command is sent: the valid counts above 0. */
const countedLines = (rows: ReturnType<typeof countedRows>) =>
  rows.filter(row => !row.error && Number(row.value) > 0).map(row => ({ orderLineId: row.key, qty: Number(row.value) }));

/** What a correction does to the bill, read before it is recorded. A shipment invoiced at ship whose refusal
 *  needs no credit has a closed invoice, and a correction never opens one again. */
export function refusalCorrectionNote(billedAtShip: boolean, needsCredit: boolean): string {
  let billing = "The customer is billed for this beer on the stop's invoice.";
  if (billedAtShip) {
    billing = needsCredit
      ? "The invoice already charges for this beer and does not change."
      : "The invoice was written off, voided or deleted, so the customer is not billed for this beer. To bill it, check it in and ship it on a new order instead.";
  }
  return `${billing} This cannot be undone.`;
}

/** What Correct a refusal sends and what it still needs. Each line's `qty` is its refused beer still outstanding. */
export function refusalCorrectionState(lines: ConfirmDeliveryLineView[], delivered: Record<string, string>, reason: string) {
  const rows = countedRows(lines, delivered, "delivered");
  const corrected = countedLines(rows);
  const missing: string[] = [];
  if (rows.some(row => row.error)) missing.push("valid delivered quantities within each refused amount");
  else if (!corrected.length) missing.push("a delivered quantity above zero");
  if (!reason.trim()) missing.push("a reason");
  return { rows, corrected, reason: submitReason(missing) };
}

/** Keep typed counts intact until each line is valid; only positive refusals enter the command. */
export function deliveryOutcomeState(lines: ConfirmDeliveryLineView[], draft: DeliveryOutcomeDraft, transfer = false, lastSigner = "") {
  const rows = countedRows(transfer ? [] : lines, draft.refused, "refused")
    .map(row => ({ ...row, accepted: row.error ? null : Math.round((Number(row.qty) - Number(row.value)) * 100) / 100 }));
  const invalid = rows.some(row => row.error);
  const refused = countedLines(rows);
  const hasRefusal = transfer ? draft.transferRefused : refused.length > 0;
  const fullRefusal = transfer ? draft.transferRefused : !invalid && rows.length > 0 && rows.every(row => row.accepted === 0);
  const missing: string[] = [];
  if (invalid) missing.push("valid refused quantities within each shipped amount");
  // Only suggest a signer while someone receives beer. An explicit blank stays blank.
  const signedBy = draft.signedBy ?? (fullRefusal ? "" : lastSigner);
  if (!fullRefusal && !signedBy.trim()) missing.push("Received by");
  if (hasRefusal && !draft.reason) missing.push("a refusal reason");
  if (hasRefusal && draft.reason === "other" && !draft.note.trim()) missing.push("a refusal note");
  return { rows, refused, hasRefusal, fullRefusal, signedBy, reason: submitReason(missing) };
}

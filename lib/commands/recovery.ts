import { z } from "zod";
import type { CommandContextExpectation } from "./registry";

const attemptSchema = z.object({
  target: z.string().optional(),
  // A screen that shows its own recovery (the import wizard) marks its saved
  // requests: the shared panel skips them, and `data` is whatever that screen
  // needs to redraw the request, validated by the screen itself.
  owner: z.object({ id: z.string(), data: z.unknown() }).optional(),
  provenance: z.discriminatedUnion("origin", [
    z.object({ origin: z.literal("ui") }),
    z.object({ origin: z.literal("chat"), conversationId: z.string(), previewToken: z.string().uuid() }),
  ]).optional(),
  requestId: z.string(), name: z.string(), input: z.unknown(), path: z.string(),
  expectedContext: z.object({ actorId: z.string(), breweryId: z.string().optional(), customerId: z.string().optional() }),
});
export type RecoveryAttempt = z.infer<typeof attemptSchema>;
type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const RECOVERY_CHANGED = "mgr-command-recovery-changed";
function scopeKey(context: CommandContextExpectation) {
  return `mgr-command-recovery-v1:${JSON.stringify([context.actorId, context.breweryId, context.customerId])}`;
}
export function readRecoveries(storage: RecoveryStorage, context: CommandContextExpectation): RecoveryAttempt[] {
  const raw = storage.getItem(scopeKey(context));
  if (!raw) return [];
  const attempts = z.array(attemptSchema).parse(JSON.parse(raw));
  if (attempts.some(attempt => scopeKey(attempt.expectedContext) !== scopeKey(context))) throw new Error("Saved request context does not match this account.");
  return attempts;
}
type Removal = { requestId: string; outcome: "saved" | "discarded" | { refusal: string } };
function save(storage: RecoveryStorage, context: CommandContextExpectation, attempts: RecoveryAttempt[], removed?: Removal) {
  if (attempts.length) storage.setItem(scopeKey(context), JSON.stringify(attempts));
  else storage.removeItem(scopeKey(context));
  if (removed && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(RECOVERY_CHANGED, { detail: { ...removed, scope: scopeKey(context) } }));
  }
}
/** Ignore sends, failed retries and changes to another account or request. */
export function recoveryOutcome(event: Event, context: CommandContextExpectation, requestId: string) {
  if (!(event instanceof CustomEvent)) return null;
  const detail = event.detail as Removal & { scope: string };
  if (detail?.scope !== scopeKey(context) || detail.requestId !== requestId) return null;
  return detail.outcome;
}
/**
 * The input field that names the one record each of these commands acts on.
 * Never add an id that a person picks in the form, such as the bin of a
 * movement: after a lost answer, picking another one could save the same thing
 * twice.
 */
export const RECORD_FIELD: Record<string, string> = {
  confirm_order: "orderId",
  record_pick: "orderId",
  resolve_short_pick: "lineId",
  ship_order: "orderId",
  confirm_restock: "orderId",
  cancel_order: "orderId",
  adjust_order_lines: "orderId",
  set_order_pickup: "orderId",
  reorder_refused_delivery: "orderId",
  return_route: "routeId",
  return_shipment: "invoiceId",
  record_invoice_payment: "invoiceId",
  void_invoice_payment: "paymentId",
  write_off_invoice: "invoiceId",
  raise_invoice_question: "invoiceId",
  set_qbo_customer_mapping: "customerId",
  set_qbo_vendor_mapping: "vendorId",
  update_purchase_order: "poId",
  send_purchase_order: "poId",
  receive_purchase_order: "poId",
  cancel_purchase_order: "poId",
  close_purchase_order_short: "poId",
  correct_purchase_receipt: "receiptId",
  update_packaging_run: "runId",
  reschedule_packaging_run: "runId",
  cancel_packaging_run: "runId",
  reschedule_batch: "batchId",
  cancel_batch: "batchId",
  set_batch_brand: "batchId",
  set_batch_recipe: "batchId",
  save_batch_pulls: "batchId",
  upsert_vessel: "id",
  delete_vessel: "vesselId",
  update_recipe: "recipeId",
  set_recipe_brand: "recipeId",
  set_recipe_base: "recipeId",
  create_recipe_version: "recipeId",
  replace_format_components: "formatId",
  replace_format_bom: "formatId",
  withdraw_release: "releaseId",
  reverse_inventory_movement: "movementId",
};
/**
 * Which saved request a submit belongs to: the command plus the record it acts
 * on, so an unanswered request holds up only that record. The record is the
 * caller's `target` (a price cell, a menu item), else the field RECORD_FIELD
 * names. With neither, one lock covers every submit of the command, so a
 * changed create cannot become a duplicate.
 */
function recoveryKey({ name, input, target }: { name: string; input: unknown; target?: string }) {
  const field = RECORD_FIELD[name];
  const record = target ?? (field && (input as Record<string, unknown>)[field]);
  return JSON.stringify([name, record ?? null]);
}
/** Request ids this tab is sending right now: their outcome is still coming, so the panel neither shows nor discards them. */
export const inFlightRequests = new Set<string>();
/**
 * Save before sending: a reload during fetch is also an unknown outcome.
 * A saved attempt for the same key is resumed, unless the caller names a
 * different `requestId`: only callers that manage exact identity do, and they
 * do it to start a deliberate new attempt, which replaces the saved one.
 * `resumed` says the attempt was already saved, so its first send may have
 * applied and a later rejection must not clear it. `exclusiveTarget` refuses
 * to start while any other request is saved for the same target, whatever its
 * command: the caller's actions on that record share one lock.
 */
export function beginRecovery(storage: RecoveryStorage, context: CommandContextExpectation, path: string, name: string, input: unknown, { requestId, target, owner, provenance, exclusiveTarget = false }: { requestId?: string; target?: string; owner?: RecoveryAttempt["owner"]; provenance?: RecoveryAttempt["provenance"]; exclusiveTarget?: boolean } = {}): { attempt: RecoveryAttempt; resumed: boolean } {
  const attempts = readRecoveries(storage, context);
  const previous = attempts.find(attempt => recoveryKey(attempt) === recoveryKey({ name, input, target }));
  if (exclusiveTarget && target && attempts.some(attempt => attempt.target === target && (attempt !== previous || (requestId && requestId !== attempt.requestId)))) {
    throw new Error("An earlier request for this record may have completed. Use Retry saved request or check the result before discarding it.");
  }
  if (previous && inFlightRequests.has(previous.requestId)) {
    throw new Error("This request is still being sent. Wait for its outcome.");
  }
  if (previous && (JSON.stringify(previous.provenance) !== JSON.stringify(provenance)
    || previous.provenance?.origin === "chat" && requestId && requestId !== previous.requestId)) {
    throw new Error("An earlier request may have completed. Use Retry saved request before submitting changes.");
  }
  if (previous && (!requestId || requestId === previous.requestId)) {
    if (JSON.stringify(previous.input) !== JSON.stringify(input)) throw new Error("An earlier request may have completed. Use Retry saved request before submitting changes.");
    return { attempt: previous, resumed: true };
  }
  if (requestId && attempts.some(attempt => attempt !== previous && attempt.requestId === requestId)) {
    throw new Error("This request identity already belongs to another saved action.");
  }
  const attempt = attemptSchema.parse(JSON.parse(JSON.stringify({ requestId: requestId ?? crypto.randomUUID(), name, input, path, expectedContext: context, target, owner, provenance })));
  save(storage, context, [...attempts.filter(item => item !== previous), attempt]);
  return { attempt, resumed: false };
}
/** A definitive refusal retires the request too, but a reopened form still needs its edits and the reason. */
export function finishRecovery(storage: RecoveryStorage, attempt: RecoveryAttempt, refusal?: string) {
  const { expectedContext, requestId } = attempt;
  const remaining = readRecoveries(storage, expectedContext).filter(item => item.requestId !== requestId);
  save(storage, expectedContext, remaining, { requestId, outcome: refusal === undefined ? "saved" : { refusal } });
}
/**
 * The user checked the result and drops a saved request; nothing is sent.
 * Refuses one still being sent, since a changed resubmit could then apply
 * twice. Returns false when nothing was saved under that id.
 */
export function discardRecovery(storage: RecoveryStorage, context: CommandContextExpectation, requestId: string) {
  if (inFlightRequests.has(requestId)) throw new Error("This request is still being sent. Wait for its outcome.");
  const attempts = readRecoveries(storage, context);
  const remaining = attempts.filter(row => row.requestId !== requestId);
  if (remaining.length === attempts.length) return false;
  save(storage, context, remaining, { requestId, outcome: "discarded" });
  return true;
}

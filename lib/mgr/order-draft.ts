// lib/mgr/order-draft.ts — the order typed into New order, kept in
// sessionStorage per actor and brewery until it is saved, so a reload, a tap on
// another page or an expired session does not lose it. It holds form text, and
// the input it was sent as while that save has no answer. A sibling of pick-counts.ts and
// recipe-draft.ts: each draft has its own shape, so it has its own schema.
// Edit draft keeps the same fields per order, with the saved draft they were typed over (#2757).
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const orderDraft = z.object({
  kind: z.enum(["wholesale", "taproom_transfer"]),
  customerId: z.string(), shipToId: z.string(), fromLocationId: z.string(), toLocationId: z.string(),
  requestedShipDate: z.string(), poNumber: z.string(), pickup: z.boolean(),
  lines: z.array(z.object({ skuId: z.string(), qty: z.string() })),
  note: z.string(),
});
export type OrderDraft = z.infer<typeof orderDraft>;
/** `linkedCustomerId`: the customer link it was typed under. `sent`: the create_order input it was
 *  last sent as, as JSON, while that request has no answer. */
const keptOrder = z.object({ order: orderDraft, linkedCustomerId: z.string().optional(), sent: z.string().optional() });
type KeptOrder = z.infer<typeof keptOrder>;

/** A kept order is private to this actor, brewery and browser tab. */
export function orderDraftKey(context: CommandContextExpectation) {
  return `mgr:new-order:${context.actorId}:${context.breweryId}`;
}

/** Storage errors reach the form. */
export function writeOrderDraft(storage: Pick<Storage, "setItem">, key: string, kept: KeptOrder) {
  storage.setItem(key, JSON.stringify(kept));
}

/** The kept order, or null when there is none or New order was opened from
 *  another customer's link. A customer, ship-to or location no longer offered
 *  comes back blank, so the form asks for it. Lines come back as typed: the
 *  form already flags a SKU that is no longer available. A malformed record
 *  throws; the form says so. */
export function readOrderDraft(saved: string | null, { customers, locations, linkedCustomerId }: {
  customers: { id: string; shipTos: { id: string }[] }[]; locations: { id: string }[]; linkedCustomerId?: string;
}): KeptOrder | null {
  if (saved === null) return null;
  const kept = keptOrder.parse(JSON.parse(saved));
  const order = kept.order;
  if (linkedCustomerId && linkedCustomerId !== kept.linkedCustomerId && linkedCustomerId !== order.customerId) return null;
  const customer = customers.find(option => option.id === order.customerId);
  const offered = (id: string, options: { id: string }[] = []) => options.some(option => option.id === id) ? id : "";
  return { ...kept, order: {
    ...order,
    customerId: offered(order.customerId, customers), shipToId: offered(order.shipToId, customer?.shipTos),
    fromLocationId: offered(order.fromLocationId, locations), toLocationId: offered(order.toLocationId, locations),
  } };
}

/** Edit draft's fields. */
const editDraft = orderDraft.pick({ shipToId: true, requestedShipDate: true, poNumber: true, note: true, pickup: true, lines: true });
export type EditDraftFields = z.infer<typeof editDraft>;
/** `saved`: the draft as the page read it. `typed`: the form over it. */
const keptEdit = z.object({ saved: editDraft, typed: editDraft });

/** Kept changes are private to this actor, brewery, order and browser tab. */
export function editDraftKey(context: CommandContextExpectation, orderId: string) {
  return `mgr:edit-draft:${context.actorId}:${context.breweryId}:${orderId}`;
}

/** Two forms that save the same order compare equal: the order of the lines and the way a number is written are not changes. */
function comparable({ lines, poNumber, ...fields }: EditDraftFields) {
  return JSON.stringify([fields.shipToId, fields.requestedShipDate, fields.pickup, poNumber.trim(), fields.note.trim(), lines.map(line => `${line.skuId}:${Number(line.qty)}`).sort()]);
}

/** Storage errors reach the form. */
export function writeEditDraft(storage: Pick<Storage, "setItem">, key: string, saved: EditDraftFields, typed: EditDraftFields) {
  storage.setItem(key, JSON.stringify({ saved, typed }));
}

/** The kept changes, null when there are none, "saved" when the draft already holds them (a save whose answer never
 *  came), or "changed" when it was changed elsewhere since. A malformed record throws; the form says so. */
export function readEditDraft(kept: string | null, current: EditDraftFields): EditDraftFields | "saved" | "changed" | null {
  if (kept === null) return null;
  const { saved, typed } = keptEdit.parse(JSON.parse(kept));
  if (comparable(current) === comparable(typed)) return "saved";
  return comparable(current) === comparable(saved) ? typed : "changed";
}

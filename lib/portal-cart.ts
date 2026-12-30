import { isoDate } from "@/lib/commands/registry";
import { canRetireCommandFailure } from "@/lib/commands/failure";
import { docNo } from "@/lib/mgr/doc-no";
import { plural } from "@/lib/mgr/plural";
import { submitReason } from "@/lib/mgr/submit-reason";
import { isUuid } from "@/lib/uuid";
// lib/portal-cart.ts — pure decisions behind the portal cart's Save draft /
// Submit buttons (app/(portal)/portal/cart.tsx), kept out of the component so
// vitest can pin them down: which command syncs the cart to the database, when
// the buttons are disabled, exact-request recovery, and the browser-persistent
// working cart (#710).
/** Which command writes the cart's current lines/fields to the database. A
 *  first save creates the draft; every later save replaces the saved draft's
 *  lines, so a quantity edited after Save draft (or after a submit that created
 *  the order but failed to confirm) is what actually gets submitted. */
export function planDraftSync(draftId: string | null) {
  return draftId
    ? ({ command: "portal_update_draft_order", orderId: draftId } as const)
    : ({ command: "portal_create_order" } as const);
}

/** What the buyer is told once the cart's request succeeds. `placed` is how many orders it made: a split cart places one for each ship date. */
export function cartDoneMessage(purpose: "draft" | "submit", placed: number): string {
  if (purpose === "draft") return "Draft saved. Not ordered yet: use Continue / edit to place it.";
  if (placed > 1) return `${placed} orders placed, one for each ship date. The brewery will confirm each one.`;
  return "Order placed. The brewery will confirm it.";
}

/** Why Save draft and Review order are disabled for missing input, or null; busy and missing-source states have their own messages. */
export function cartMissingInput(s: { shipToId: string; lineCount: number }): string | null {
  return submitReason([...(s.shipToId ? [] : ["a ship-to"]), ...(s.lineCount ? [] : ["a quantity above zero"])]);
}

/** Both buttons need a ship-to, at least one positive line and no past
 *  requested date, and are locked while a call is in flight. An existing draft
 *  does not relax the line rule: syncing zero lines would be rejected by the
 *  database anyway. */
export function cartActionsDisabled(s: { shipToId: string; lineCount: number; busy: boolean; hasSource?: boolean; pastDate?: boolean }) {
  return cartMissingInput(s) !== null || s.busy || s.hasSource === false || s.pastDate === true;
}

/** The most of one package a portal line orders. Larger orders go through the brewery; the cap also keeps the pallet math quick. */
export const MAX_LINE_QTY = 999;

/** Why a typed quantity cannot be ordered, shown under its field; undefined when it can (blank reads as zero). */
export function cartQtyError(raw: string): string | undefined {
  if (!raw.trim()) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return "Enter a whole number of zero or more.";
  if (value > MAX_LINE_QTY) return `Enter at most ${MAX_LINE_QTY}. For more, contact the brewery.`;
  return undefined;
}

/** The date the cart sends for an order. A release's ships-from that has already passed becomes today:
 *  the buyer never picked it, and submit refuses a past date. Empty (no date) sends null. */
export function sentRequestedDate(date: string, today: string): string | null {
  if (!date) return null;
  return date < today ? today : date;
}

/** Why the buyer's requested date is refused: it is before the brewery's today. Submit refuses it too (assert_portal_offers). */
export function requestedDateError(date: string | null, today: string): string | undefined {
  return isPastDay(date ?? "", today) ? "Choose a requested date of today or later." : undefined;
}

import { z } from "zod";
import { defaultShipToId } from "@/lib/order-form-rules";
import { isPastDay } from "@/lib/date-format";

const scopeSchema = z.object({ actorId: z.string().uuid(), customerId: z.string().uuid(), breweryId: z.string().uuid() }).strict();
const fieldsSchema = z.object({ shipToId: z.string().uuid(), poNumber: z.string(), note: z.string(), requestedShipDate: isoDate.nullable(), lines: z.array(z.object({ skuId: z.string().uuid(), qty: z.number().int().positive(), releaseId: z.string().uuid().optional() }).strict()).min(1) }).strict();
const identitySchema = z.object({ actorId: z.string().uuid(), customerId: z.string().uuid() }).strict();
const createInputSchema = fieldsSchema.extend({ expectedIdentity: identitySchema });
const submitInputSchema = z.object({ orderId: z.string().uuid(), expectedIdentity: identitySchema }).strict();
const submitQuoteInputSchema = z.object({ quoteId: z.string().uuid(), orderId: z.string().uuid().optional(), expectedIdentity: identitySchema }).strict();
const attemptSchema = z.object({
  scope: scopeSchema, requestId: z.string().uuid(), purpose: z.enum(["draft", "submit"]), fields: fieldsSchema,
  command: z.enum(["portal_create_order", "portal_update_draft_order", "portal_submit_order", "portal_submit_quote"]),
  input: z.union([createInputSchema, createInputSchema.extend({ orderId: z.string().uuid() }), submitInputSchema, submitQuoteInputSchema]),
  // The unordered cart belongs to this attempt, not whichever page Retry opens on.
  cart: z.object({
    fields: fieldsSchema, shipWith: z.record(z.string(), z.string()),
    storage: z.enum(["browser", "tab"]), ownsStorage: z.boolean(),
  }).strict().optional(),
}).strict().superRefine((a, ctx) => {
  const expected = a.command === "portal_submit_quote" ? submitQuoteInputSchema
    : a.command === "portal_submit_order" ? submitInputSchema
    : a.command === "portal_create_order" ? createInputSchema : createInputSchema.extend({ orderId: z.string().uuid() });
  if (a.input.expectedIdentity.actorId !== a.scope.actorId || a.input.expectedIdentity.customerId !== a.scope.customerId) ctx.addIssue({ code: "custom", message: "Recovery identity changed" });
  if (!expected.safeParse(a.input).success || (a.command === "portal_submit_order" && a.purpose !== "submit")) ctx.addIssue({ code: "custom", message: "Invalid recovery stage" });
  if (a.command === "portal_create_order" || a.command === "portal_update_draft_order") {
    const fields = fieldsSchema.parse(Object.fromEntries(Object.entries(a.input).filter(([key]) => key !== "orderId" && key !== "expectedIdentity")));
    if (JSON.stringify(fields) !== JSON.stringify(a.fields)) ctx.addIssue({ code: "custom", message: "Recovery fields changed" });
  }
});
export type PortalScope = z.infer<typeof scopeSchema>;
export type PortalFields = z.infer<typeof fieldsSchema>;
export type PortalAttempt = z.infer<typeof attemptSchema>;
export const portalAttemptKey = (s: PortalScope) => `mgr-portal-attempt:${s.actorId}:${s.customerId}:${s.breweryId}`;
export function restorePortalAttempt(raw: string | null, scope: PortalScope): PortalAttempt | null {
  if (raw === null) return null;
  const attempt = attemptSchema.parse(JSON.parse(raw));
  if (JSON.stringify(attempt.scope) !== JSON.stringify(scope)) throw new Error("Recovery belongs to another account");
  return attempt;
}
export function storePortalAttempt(storage: Pick<Storage, "setItem">, attempt: PortalAttempt) {
  try { storage.setItem(portalAttemptKey(attempt.scope), JSON.stringify(attemptSchema.parse(attempt))); }
  catch { throw new Error("Could not save order recovery. Enable session storage and retry; no new request was sent."); }
}
/** Browser-persistent working cart (#710). The unsaved new Shop cart is kept in
 *  localStorage under one buyer, customer account and brewery, for seven days
 *  after the last edit. It holds raw edits only: never a request, quote or
 *  draft id, so the exact-request recovery above is unaffected. Storage is a
 *  convenience: every read or write failure behaves as "no saved cart", which
 *  is the in-memory cart the portal had before.
 *  An opened draft's unsaved edits are kept the same way under that draft
 *  (`draft`), so they never mix with the new cart (#2515). `version` is the
 *  draft as it was saved: once it is saved again, edits made on the old one
 *  are not put over the newer draft. */
export const WORKING_CART_TTL_MS = 7 * 24 * 60 * 60 * 1000;
type CartScope = PortalScope & { draft?: { id: string; version: string } };
export const workingCartKey = (s: CartScope) => ["mgr-portal-cart", s.actorId, s.customerId, s.breweryId, ...(s.draft ? [s.draft.id] : [])].join(":");
type WorkingFields = Omit<PortalFields, "lines">;
type WorkingItem = { skuId: string; releases?: { releaseId: string }[] };
type WorkingShipTo = { id: string; is_default?: boolean };
/** A getter, not the storage itself: reading the `localStorage` global can
 *  throw (blocked storage, no window), and the getter runs inside each try. */
type CartStorage = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
const workingCartSchema = z.object({
  savedAt: z.number(),
  stagedBy: z.string().uuid().optional(),
  draftVersion: z.string().optional(),
  fields: z.object({ shipToId: z.string(), poNumber: z.string(), note: z.string(), requestedShipDate: z.string().nullable() }),
  // The name is kept so a package later removed from the catalog can still be named in the notice.
  // offer is the chosen release id ("" or absent: packaged stock).
  lines: z.array(z.object({ skuId: z.string(), name: z.string(), qty: z.string(), offer: z.string().optional() })),
  // The buyer's "Ship with" choices: an order's ship date ("" for stock) to the later date it ships with.
  shipWith: z.record(z.string(), z.string()).optional(),
  // The saved draft these lines were set aside from, while its first order is being placed. Absent on any other cart.
  stagedFor: z.string().optional(),
});
export function saveWorkingCart(storage: CartStorage, scope: CartScope, cart: { fields: WorkingFields; qty: Record<string, string>; offers?: Record<string, string>; shipWith?: Record<string, string>; stagedBy?: string; stagedFor?: string }, items: { skuId: string; name: string }[], now = Date.now()) {
  const { shipToId, poNumber, note, requestedShipDate } = cart.fields;
  const lines = Object.entries(cart.qty).filter(([, qty]) => qty.trim()).map(([skuId, qty]) => ({ skuId, qty, name: items.find(i => i.skuId === skuId)?.name ?? skuId, ...(cart.offers?.[skuId] ? { offer: cart.offers[skuId] } : {}) }));
  try {
    const raw = JSON.stringify({ savedAt: now, draftVersion: scope.draft?.version, fields: { shipToId, poNumber, note, requestedShipDate }, lines, shipWith: cart.shipWith, stagedBy: cart.stagedBy, stagedFor: cart.stagedFor });
    storage().setItem(workingCartKey(scope), raw);
    return raw;
  }
  catch { /* Full, blocked or missing storage: the cart stays in memory only. */ }
}
export function clearWorkingCart(storage: CartStorage, scope: CartScope) {
  try { storage().removeItem(workingCartKey(scope)); return null; }
  catch { /* Nothing was stored if storage is unavailable. */ }
}
/** Clears what a tab kept for a draft that was cancelled before it was placed: its unanswered request, which a retry
 *  could only see refused while the cart stays locked, and the lines set aside from it. Another order's request or
 *  lines stay. */
export function forgetPortalDraft(tab: CartStorage, scope: PortalScope, orderId: string) {
  try {
    const attempt = restorePortalAttempt(tab().getItem(portalAttemptKey(scope)), scope);
    if (attempt && "orderId" in attempt.input && attempt.input.orderId === orderId) tab().removeItem(portalAttemptKey(scope));
    const setAside = tab().getItem(workingCartKey(scope));
    if (setAside && workingCartSchema.parse(JSON.parse(setAside)).stagedFor === orderId) clearWorkingCart(tab, scope);
  } catch { /* Blocked or unreadable: the cart reports that itself when it opens. */ }
}

function readCart(storage: CartStorage, key: string) {
  try { return storage().getItem(key); }
  catch { return undefined; } // Storage blocked: keep this tab in memory.
}

/** One mounted cart owns only the exact snapshot it opened or last wrote.
 * Compare the bytes, not just savedAt: two edits can share a millisecond. */
export function openWorkingCart(storage: CartStorage, scope: PortalScope, items: WorkingItem[], shipTos: WorkingShipTo[], now: number, retryId?: string) {
  const key = workingCartKey(scope);
  const opened = readSavedCart(storage, scope, items, shipTos, now);
  // After reload a pending quote owns only its staged remainder, not a newer cart.
  const replaced = retryId && opened.raw != null && opened.working?.stagedBy !== retryId;
  let snapshot = opened.raw;
  let unsaved = false;
  let pending = 0;
  function current() {
    return !replaced && (snapshot === undefined || readCart(storage, key) === snapshot);
  }
  // Hold the lock for the comparison and synchronous storage operations only,
  // never while waiting for an order response.
  function change<T>(write: () => T, conflict: () => void) {
    function commit() {
      pending--;
      if (current()) return write();
      conflict();
    }
    pending++;
    return snapshot !== undefined && globalThis.navigator?.locks
      ? navigator.locks.request(key, commit)
      : commit();
  }
  return {
    key, working: opened.working, current, change,
    get unsaved() { return unsaved || pending > 0; },
    save(cart: Parameters<typeof saveWorkingCart>[2], catalog: Parameters<typeof saveWorkingCart>[3]) {
      const raw = snapshot === undefined ? undefined : saveWorkingCart(storage, scope, cart, catalog);
      unsaved = raw === undefined;
      if (!unsaved) snapshot = raw;
    },
    clear() {
      if (snapshot !== undefined && clearWorkingCart(storage, scope) === null) snapshot = null;
    },
  };
}

/** The saved cart for this scope, or null when none, expired, unreadable or made on another version of the draft.
 *  Packages no longer in the catalog are dropped and named in `removed`; a
 *  ship-to that no longer exists falls back to the account default.
 *  `releasesClosed` names the ordered lines whose release is no longer offered:
 *  those lines drop it, as a draft's do (reconcilePortalOrder), and then order
 *  from what the catalog offers now. A line with no quantity orders nothing, so
 *  it drops the release without being named. */
export function restoreWorkingCart(storage: CartStorage, scope: CartScope, items: WorkingItem[], shipTos: WorkingShipTo[], now: number) {
  return readSavedCart(storage, scope, items, shipTos, now).working;
}

function readSavedCart(storage: CartStorage, scope: CartScope, items: WorkingItem[], shipTos: WorkingShipTo[], now: number) {
  const key = workingCartKey(scope);
  const raw = readCart(storage, key);
  const saved = decodeWorkingCart(raw, now);
  if (!saved && raw != null && readCart(storage, key) === raw) {
    return { working: null, raw: clearWorkingCart(storage, scope) };
  }
  // Browser Back can show an older draft, so what is kept for the newer one stays.
  if (!saved || saved.draftVersion !== scope.draft?.version) return { working: null, raw };
  return { working: fitWorkingCart(saved, items, shipTos), raw };
}

/** The saved cart as it was written, or null when it is missing, unreadable or expired. */
function decodeWorkingCart(raw: string | null | undefined, now: number) {
  if (raw == null) return null;
  let saved;
  try { saved = workingCartSchema.safeParse(JSON.parse(raw)).data; }
  catch { return null; }
  return !saved || now - saved.savedAt > WORKING_CART_TTL_MS ? null : saved;
}

/** A saved cart fitted to what can be ordered now. */
function fitWorkingCart(saved: z.infer<typeof workingCartSchema>, items: WorkingItem[], shipTos: WorkingShipTo[]) {
  const available = new Set(items.map(i => i.skuId));
  const kept = saved.lines.filter(l => available.has(l.skuId));
  const closed = kept.filter(l => l.offer && !items.find(i => i.skuId === l.skuId)?.releases?.some(r => r.releaseId === l.offer));
  return {
    fields: { ...saved.fields, shipToId: shipTos.some(s => s.id === saved.fields.shipToId) ? saved.fields.shipToId : defaultShipToId(shipTos) },
    qty: Object.fromEntries(kept.map(l => [l.skuId, l.qty])),
    offers: Object.fromEntries(kept.flatMap(l => l.offer && !closed.includes(l) ? [[l.skuId, l.offer]] : [])),
    shipWith: saved.shipWith ?? {},
    stagedBy: saved.stagedBy,
    removed: saved.lines.filter(l => !available.has(l.skuId)).map(l => l.name),
    releasesClosed: closed.filter(l => Number(l.qty) > 0).map(l => l.name),
  };
}
export function cartLines(qty: Record<string, string>) {
  const lines = [];
  for (const [skuId, raw] of Object.entries(qty)) {
    if (cartQtyError(raw)) return null;
    const value = Number(raw);
    if (value > 0) lines.push({ skuId, qty: value });
  }
  return lines;
}
/** The quantities one order did not send: what stays in the cart once it is placed. Entries without a
 *  positive quantity are dropped, so an empty result means nothing is left to order. */
export function unsentQty(qty: Record<string, string>, sent: { skuId: string }[]): Record<string, string> {
  const gone = new Set(sent.map(line => line.skuId));
  return Object.fromEntries(Object.entries(qty).filter(([skuId, raw]) => !gone.has(skuId) && Number(raw) > 0));
}
export type PortalSavedOrder = {
  order: { id: string; order_no: number | null; status: string; ship_to_id: string | null; po_number: string | null; note: string | null; requested_ship_date: string | null };
  lines: { sku_id: string; qty_ordered: number; release_id?: string | null; skus?: { name: string } | null }[];
};
/** The saved lines the catalog still offers, and the names of the others. */
function offeredLines(saved: PortalSavedOrder, items: { skuId: string }[]) {
  const available = new Set(items.map(i => i.skuId));
  return {
    kept: saved.lines.filter(l => available.has(l.sku_id)),
    removed: saved.lines.filter(l => !available.has(l.sku_id)).map(l => l.skus?.name ?? l.sku_id),
  };
}
/** What Reorder takes from an old order: the packages still offered, and its ship-to if that still exists.
 *  Its PO, note, date and releases stay behind, so each line orders from the current offers. */
export function reorderFrom(saved: PortalSavedOrder, items: { skuId: string }[], shipTos: { id: string }[]) {
  const { kept, removed } = offeredLines(saved, items);
  return {
    orderNo: docNo("ORD", saved.order.order_no, "Order"),
    shipToId: shipTos.find(s => s.id === saved.order.ship_to_id)?.id ?? null,
    lines: kept.map(l => ({ skuId: l.sku_id, qty: Number(l.qty_ordered) })),
    removed,
  };
}
/** Adds a reorder's lines to the cart (#2515). A package in both keeps the larger quantity, so adding the same
 *  order twice changes nothing. A package the buyer had taken out orders from the current offers, not from the
 *  release it was on. `skipped` names the packages left as they are because the cart refuses a quantity: the old
 *  order's (staff can sell 2.5, or more than 999), or one the buyer typed and has yet to correct.
 *  `added` counts units, as the cart's own total does. */
export function addReorder(cart: { qty: Record<string, string>; offers: Record<string, string> }, lines: { skuId: string; qty: number }[]) {
  const inCart = (skuId: string) => Number(cart.qty[skuId] ?? 0);
  const refused = (l: { skuId: string; qty: number }) => cartQtyError(String(l.qty)) ?? cartQtyError(cart.qty[l.skuId] ?? "");
  const raised = lines.filter(l => !refused(l) && l.qty > inCart(l.skuId));
  const returning = new Set(raised.filter(l => inCart(l.skuId) === 0).map(l => l.skuId));
  return {
    qty: { ...cart.qty, ...Object.fromEntries(raised.map(l => [l.skuId, String(l.qty)])) },
    offers: Object.fromEntries(Object.entries(cart.offers).filter(([skuId]) => !returning.has(skuId))),
    added: raised.reduce((sum, l) => sum + l.qty - inCart(l.skuId), 0),
    skipped: lines.filter(refused).map(l => l.skuId),
  };
}
/** The success message after a reorder. Null when there is no success to report: no line can be ordered now, or nothing
 *  was added and some lines were skipped. The cart page then shows its own alert, which names that beer. */
export function reorderNotice(reorder: { orderNo: string; lines: unknown[]; removed: string[] }, { added, skipped }: { added: number; skipped: string[] }): string | null {
  if (!reorder.lines.length || (!added && skipped.length)) return null;
  if (!added) return `Everything ${reorder.removed.length ? "you can still order " : ""}from ${reorder.orderNo} is already in your cart.`;
  return `Added ${plural(added, "item")} from ${reorder.orderNo}.`;
}
/** Changes when what the draft orders changes, and not when a beer or address on it is renamed. */
function draftVersion({ order, lines }: PortalSavedOrder): string {
  const ordered = lines.map(l => [l.sku_id, Number(l.qty_ordered), l.release_id ?? null].join()).sort();
  return JSON.stringify([order.ship_to_id, order.po_number, order.note, order.requested_ship_date, ordered]);
}
/** A saved draft as the cart opens it. `releasesClosed` names the lines whose release is no longer offered:
 *  those lines drop it, so the buyer must check where they now order from. */
export function reconcilePortalOrder(saved: PortalSavedOrder, items: { skuId: string; releases?: { releaseId: string }[] }[], shipTos: { id: string }[]) {
  if (saved.order.status !== "draft") throw new Error("Only draft orders can be edited. View the order status.");
  const { kept, removed } = offeredLines(saved, items);
  const offered = (l: PortalSavedOrder["lines"][number]) => items.find(i => i.skuId === l.sku_id)?.releases?.some(r => r.releaseId === l.release_id) ?? false;
  return {
    releasesClosed: kept.filter(l => l.release_id && !offered(l)).map(l => l.skus?.name ?? l.sku_id),
    draftId: saved.order.id,
    version: draftVersion(saved),
    removed,
    fields: {
      shipToId: shipTos.some(s => s.id === saved.order.ship_to_id) ? saved.order.ship_to_id! : "",
      poNumber: saved.order.po_number ?? "", note: saved.order.note ?? "",
      requestedShipDate: saved.order.requested_ship_date,
      lines: kept.map(l => ({ skuId: l.sku_id, qty: Number(l.qty_ordered), ...(l.release_id && offered(l) ? { releaseId: l.release_id } : {}) })),
    },
  };
}

// portal_submit_quote replays a committed request before checking the quote.
// These refusals therefore prove even an earlier uncertain send made no order.
export function canRetirePortalFailure(command: PortalAttempt["command"] | undefined, status: number, retrying: boolean, code: string | undefined, message: string) {
  const refusedBeforeOrdering = command === "portal_submit_quote"
    && ((status === 400 && code === "bad_request")
      || (status === 409 && code === "conflict" && (
        message === "quote expired; review the order again"
        || message === "order details changed; review the current quote again"
      )));
  return refusedBeforeOrdering || canRetireCommandFailure(status, retrying, code);
}

/** Explicit retry only. Each stage is durable before transport; a lost submit
 * response therefore retries submit, never updates a possibly submitted order. */
export async function executePortalAttempt(
  attempt: PortalAttempt,
  storage: Pick<Storage, "setItem" | "removeItem">,
  send: (breweryId: string, name: string, input: unknown, requestId: string, expectedContext?: PortalScope) => Promise<unknown>,
  onStage: (attempt: PortalAttempt) => void,
): Promise<string> {
  storePortalAttempt(storage, attempt);
  onStage(attempt);
  const result = await send(attempt.scope.breweryId, attempt.command, attempt.input, attempt.requestId, attempt.scope) as { order_id?: string };
  const id = "orderId" in attempt.input ? attempt.input.orderId : result?.order_id;
  if (!isUuid(id)) throw new Error("Order response could not be confirmed. Retry the same request.");
  if (attempt.purpose === "submit" && (attempt.command === "portal_create_order" || attempt.command === "portal_update_draft_order")) {
    return executePortalAttempt({ ...attempt, command: "portal_submit_order", input: { orderId: id, expectedIdentity: attempt.input.expectedIdentity }, requestId: crypto.randomUUID() }, storage, send, onStage);
  }
  storage.removeItem(portalAttemptKey(attempt.scope));
  return id;
}

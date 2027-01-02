import { isoDate } from "@/lib/commands/registry";
import { canRetireCommandFailure } from "@/lib/commands/failure";
import { docNo } from "@/lib/mgr/doc-no";
import { plural } from "@/lib/mgr/plural";
import { roundBbl } from "@/lib/mgr/release-view";
import { batchBbl, chosenOffer, type ShopCatalogItem } from "@/lib/mgr/shop-view";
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
// Optional here so exact pre-upgrade requests remain recoverable; the server refuses new draft writes without it.
const expectedLinesSchema = z.record(z.string().uuid(), z.number().positive()).optional();
const updateInputSchema = createInputSchema.extend({ orderId: z.string().uuid(), expectedLines: expectedLinesSchema });
const submitQuoteInputSchema = z.object({ quoteId: z.string().uuid(), orderId: z.string().uuid().optional(), expectedLines: expectedLinesSchema, expectedIdentity: identitySchema }).strict();
/** What the browser keeps of a cart. A package's name is kept so one later removed from the catalog can still be named.
 *  offer is the chosen release id ("" or absent: packaged stock). shipWith holds the buyer's "Ship with" choices: an
 *  order's ship date ("" for stock) to the later date it ships with. */
const keptCartSchema = z.object({
  fields: z.object({ shipToId: z.string(), poNumber: z.string(), note: z.string(), requestedShipDate: z.string().nullable() }),
  lines: z.array(z.object({ skuId: z.string(), name: z.string(), qty: z.string(), offer: z.string().optional() })),
  shipWith: z.record(z.string(), z.string()).optional(),
});
export type KeptCart = z.infer<typeof keptCartSchema>;
const attemptSchema = z.object({
  scope: scopeSchema, requestId: z.string().uuid(), purpose: z.enum(["draft", "submit"]), fields: fieldsSchema,
  command: z.enum(["portal_create_order", "portal_update_draft_order", "portal_submit_order", "portal_submit_quote"]),
  input: z.union([createInputSchema, updateInputSchema, submitInputSchema, submitQuoteInputSchema]),
  // Everything not ordered yet when it was sent, and the draft it came from. It belongs to this attempt, not to
  // whichever page Retry opens on. An attempt an earlier version stored has none, or another shape.
  cart: keptCartSchema.extend({ draft: z.object({ id: z.string(), version: z.string().optional() }).optional() }).optional().catch(undefined),
}).strict().superRefine((a, ctx) => {
  const expected = a.command === "portal_submit_quote" ? submitQuoteInputSchema
    : a.command === "portal_submit_order" ? submitInputSchema
    : a.command === "portal_create_order" ? createInputSchema : updateInputSchema;
  if (a.input.expectedIdentity.actorId !== a.scope.actorId || a.input.expectedIdentity.customerId !== a.scope.customerId) ctx.addIssue({ code: "custom", message: "Recovery identity changed" });
  if (!expected.safeParse(a.input).success || (a.command === "portal_submit_order" && a.purpose !== "submit")) ctx.addIssue({ code: "custom", message: "Invalid recovery stage" });
  if (a.command === "portal_create_order" || a.command === "portal_update_draft_order") {
    const fields = fieldsSchema.parse(Object.fromEntries(Object.entries(a.input).filter(([key]) => key !== "orderId" && key !== "expectedIdentity" && key !== "expectedLines")));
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
 *  after the last edit. Storage is a convenience: every read or write failure
 *  behaves as "no saved cart", which is the in-memory cart the portal had before.
 *  A saved draft has a cart of its own under that draft (`draft`), so it never
 *  mixes with the new cart or with another draft:
 *  - While it is a draft, the buyer's unsaved edits (#2515). `version` is the
 *    draft as it was saved: once it is saved again, edits made on the old one
 *    are not put over the newer draft.
 *  - Once its first order is sent, the beer of its later ship dates that is not
 *    ordered yet (#2871). `leftSince` is when that began. With nothing left it
 *    stays, without lines, so that every tab can tell the draft was placed. */
export const WORKING_CART_TTL_MS = 7 * 24 * 60 * 60 * 1000;
type CartScope = PortalScope & { draft?: { id: string; version?: string; legacyVersion?: string } };
export const workingCartKey = (s: CartScope) => ["mgr-portal-cart", s.actorId, s.customerId, s.breweryId, ...(s.draft ? [s.draft.id] : [])].join(":");
type WorkingItem = { skuId: string; releases?: { releaseId: string }[] };
type WorkingShipTo = { id: string; is_default?: boolean };
/** A getter, not the storage itself: reading the `localStorage` global can
 *  throw (blocked storage, no window), and the getter runs inside each try. */
type CartStorage = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
const workingCartSchema = keptCartSchema.extend({
  savedAt: z.number(),
  // The request these lines were last sent with, or set aside from.
  stagedBy: z.string().uuid().optional(),
  tabReviewed: z.boolean().optional(),
  draftVersion: z.string().optional(),
  leftSince: z.number().optional(),
  // A split draft's order that has no answer yet. It may exist, so only this exact request may ask again.
  pending: attemptSchema.optional(),
});
type WorkingCart = z.infer<typeof workingCartSchema>;
/** The page's cart in the shape the browser keeps. A box left empty is not kept. */
export function keepCart(
  { fields: { shipToId, poNumber, note, requestedShipDate }, qty, offers, shipWith }: { fields: Omit<PortalFields, "lines">; qty: Record<string, string>; offers?: Record<string, string>; shipWith?: Record<string, string> },
  items: { skuId: string; name: string }[],
): KeptCart {
  const lines = Object.entries(qty).filter(([, raw]) => raw.trim()).map(([skuId, raw]) => ({ skuId, qty: raw, name: items.find(i => i.skuId === skuId)?.name ?? skuId, ...(offers?.[skuId] ? { offer: offers[skuId] } : {}) }));
  return { fields: { shipToId, poNumber, note, requestedShipDate }, lines, shipWith };
}
/** What a cart still holds once `request` is answered: an order takes its own lines, saving a draft takes them all.
 *  Lines without a positive quantity are dropped, so a cart with no lines has nothing left to order. */
export function unsentCart(cart: KeptCart, request: Pick<PortalAttempt, "fields">): KeptCart {
  const sent = new Set(request.fields.lines.map(line => line.skuId));
  return { ...cart, lines: cart.lines.filter(line => !sent.has(line.skuId) && Number(line.qty) > 0) };
}
export function saveWorkingCart(storage: CartStorage, scope: CartScope, cart: KeptCart & Pick<WorkingCart, "stagedBy" | "leftSince" | "pending">, now = Date.now()) {
  const { fields, lines, shipWith, stagedBy, leftSince, pending } = cart;
  try {
    const tabReviewed = scope.draft?.id.startsWith("tab-") || undefined;
    const raw = JSON.stringify({ savedAt: now, draftVersion: scope.draft?.version, leftSince, stagedBy, pending, fields, lines, shipWith, tabReviewed });
    storage().setItem(workingCartKey(scope), raw);
    return raw;
  }
  catch { /* Full, blocked or missing storage: the cart stays in memory only. */ }
}
export function clearWorkingCart(storage: CartStorage, scope: CartScope) {
  try { storage().removeItem(workingCartKey(scope)); return null; }
  catch { /* Nothing was stored if storage is unavailable. */ }
}
/** Drops the rest an earlier version left in this tab (see adoptTabCart) while the draft's own order had no answer. That
 *  order was refused or the draft discarded, so nothing was sent: offered as unsent beer, it could be ordered twice. */
export function dropTabCart(tab: CartStorage, scope: PortalScope, draftId: string) {
  if (readCart(tab, workingCartKey(scope))?.includes(`"stagedFor":"${draftId}"`)) clearWorkingCart(tab, scope);
}
/** Clears what this browser kept for a draft that was cancelled before it was placed: its edits or unsent rest, and
 *  this tab's unanswered request, which a retry could only see refused while the cart stays locked. */
export function forgetPortalDraft(tab: CartStorage, browser: CartStorage, scope: PortalScope, orderId: string) {
  clearWorkingCart(browser, { ...scope, draft: { id: orderId } });
  dropTabCart(tab, scope, orderId);
  try {
    const attempt = restorePortalAttempt(tab().getItem(portalAttemptKey(scope)), scope);
    if (attempt && "orderId" in attempt.input && attempt.input.orderId === orderId) tab().removeItem(portalAttemptKey(scope));
  } catch { /* Blocked or unreadable: the cart reports that itself when it opens. */ }
}

function readCart(storage: CartStorage, key: string) {
  try { return storage().getItem(key); }
  catch { return undefined; } // Storage blocked: keep this tab in memory.
}
/** Whether a line holds a quantity, or one the buyer has yet to correct. */
const holdsBeer = (qty: string) => Number(qty) !== 0;

/** One mounted cart owns only the exact snapshot it opened or last wrote.
 * Compare the bytes, not just savedAt: two edits can share a millisecond. */
export function openWorkingCart(storage: CartStorage, scope: CartScope, items: WorkingItem[], shipTos: WorkingShipTo[], now: number, retryId?: string) {
  const key = workingCartKey(scope);
  const { raw, saved, working } = readSavedCart(storage, scope, items, shipTos, now);
  // After reload a pending request owns only the cart it was sent with, not a newer one.
  const replaced = retryId && raw != null && saved?.stagedBy !== retryId;
  let leftSince = saved?.leftSince;
  let snapshot = raw;
  let unsaved = false;
  let waiting = 0;
  function current() {
    return !replaced && (snapshot === undefined || readCart(storage, key) === snapshot);
  }
  // Hold the lock for the comparison and synchronous storage operations only,
  // never while waiting for an order response.
  function change<T>(write: () => T, conflict: () => void) {
    function commit() {
      waiting--;
      if (current()) return write();
      conflict();
    }
    waiting++;
    return snapshot !== undefined && globalThis.navigator?.locks
      ? navigator.locks.request(key, commit)
      : commit();
  }
  function write(cart: KeptCart & Pick<WorkingCart, "stagedBy" | "pending">) {
    const written = snapshot === undefined ? undefined : saveWorkingCart(storage, scope, { ...cart, leftSince });
    unsaved = written === undefined;
    if (!unsaved) snapshot = written;
  }
  function clear() {
    if (snapshot !== undefined && clearWorkingCart(storage, scope) === null) snapshot = null;
  }
  /** Keeps the cart as it now is. The rest of a split draft keeps only the lines with beer. */
  function save(cart: KeptCart) {
    write(leftSince ? { ...cart, lines: cart.lines.filter(line => holdsBeer(line.qty)) } : cart);
  }
  return {
    key, draft: scope.draft, working, current, change, save,
    // Production kept no draft id with the tab's beer. Even a single-date draft could leave an unrelated
    // remainder there. This also catches copies already moved to browser storage before this check shipped.
    reviewTab: scope.draft?.id.startsWith("tab-") && saved && !saved.tabReviewed && !saved.pending
      ? { ...saved, lines: saved.lines.filter(line => holdsBeer(line.qty)) } : null,
    /** The cart is what an already placed draft has left to order. */
    get left() { return leftSince !== undefined; },
    /** A split draft's order that another tab sent and that has no answer yet: this tab may only repeat it. A tab that sent
     *  its own (`retryId`) already holds it. */
    pending: retryId ? undefined : saved?.pending,
    get unsaved() { return unsaved || waiting > 0; },
    /** Whether another tab got the answer to this later order of a split draft. Until then every tab only repeats it, so a
     *  rest that no longer waits for it is proof. A missing rest is not: it expires, and full storage keeps none. */
    answered(request: PortalAttempt) {
      if (!scope.draft || !("quoteId" in request.input) || request.input.orderId) return false;
      const stored = decodeWorkingCart(readCart(storage, key), Date.now());
      return stored !== null && stored.stagedBy !== request.requestId;
    },
    /** Just before a request is sent: keeps only what it does not order, so no beer is lost and none that may be ordered is offered again. */
    stage(request: PortalAttempt, cart: KeptCart) {
      const rest = unsentCart(cart, request);
      const splits = rest.lines.length > 0;
      const stagedBy = request.requestId;
      if (!scope.draft) return splits ? write({ ...rest, stagedBy }) : clear();
      // Saving orders nothing, and a draft that becomes one order still holds its beer: that cart stays whole until the answer.
      if (request.purpose === "draft" || (!leftSince && !splits)) return write({ ...cart, stagedBy });
      leftSince ??= Date.now();
      write({ ...rest, stagedBy, pending: request });
      // Storage is full: the older copy still offers the beer now being ordered.
      if (unsaved) clear();
    },
    /** A draft's request went through. Saving leaves it a draft that holds these edits; an order leaves `rest` of its cart. */
    settle(request: PortalAttempt, rest: KeptCart) {
      if (request.command === "portal_update_draft_order") return clear();
      leftSince ??= Date.now();
      save(rest);
    },
    /** The draft's own order went through after another tab saw it refused. The draft is an order now, so what that tab kept
     *  as the draft's cart is left of it, without the lines just ordered. If it kept none, such as after Save draft, `rest` is. */
    leave(request: PortalAttempt, rest: KeptCart) {
      const stored = decodeWorkingCart(readCart(storage, key), Date.now());
      if (!scope.draft || stored?.leftSince || request.purpose === "draft") return;
      saveWorkingCart(storage, scope, { ...(stored ? unsentCart(stored, request) : rest), leftSince: Date.now() });
    },
    /** A refused request ordered nothing, so its whole cart is kept again. When it was the draft's own request, that draft is
     *  still a draft. Any other request of a draft's cart comes after the draft was placed, so the cart is what is left of it. */
    refuse(request: PortalAttempt, cart: KeptCart) {
      if ("orderId" in request.input && request.input.orderId) leftSince = undefined;
      else if (scope.draft) leftSince ??= Date.now();
      save(cart);
    },
  };
}

type BrowserStorage = () => Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
/** The drafts with beer left to order in this browser, the first one set aside first. Expired carts of any draft are removed on the way. */
function draftsLeft(browser: BrowserStorage, scope: PortalScope, now: number) {
  const prefix = `${workingCartKey(scope)}:`;
  try {
    const store = browser();
    const keys = Array.from({ length: store.length }, (_, index) => store.key(index)!).filter(key => key.startsWith(prefix));
    return keys.flatMap(key => {
      const saved = decodeWorkingCart(store.getItem(key), now);
      if (!saved) store.removeItem(key);
      return saved?.leftSince && (saved.pending || saved.lines.length) ? [{ draft: { id: key.slice(prefix.length), version: saved.draftVersion }, since: saved.leftSince }] : [];
    }).sort((a, b) => a.since - b.since).map(({ draft }) => draft);
  } catch { return []; }
}

/** Whether this draft has beer left to order in this browser. */
export function draftIsLeft(browser: BrowserStorage, scope: PortalScope, draftId: string) {
  return draftsLeft(browser, scope, Date.now()).some(draft => draft.id === draftId);
}

/** Before #2871 one tab kept the rest of its last split order in tab storage. Moves it to the browser, where Order now looks for it.
 *  The key comes from the cart, so a duplicated tab moves the same one. */
export function adoptTabCart(tab: CartStorage, browser: CartStorage, scope: PortalScope, confirmed = false) {
  const raw = readCart(tab, workingCartKey(scope));
  if (!raw) return;
  try {
    const saved = workingCartSchema.parse(JSON.parse(raw));
    const key = workingCartKey({ ...scope, draft: { id: `tab-${saved.savedAt}` } });
    // A duplicated tab must not undo a dismissal, an edit or an order.
    if (browser().getItem(key) === null) browser().setItem(key, JSON.stringify({ ...saved, leftSince: saved.savedAt, tabReviewed: confirmed }));
    clearWorkingCart(tab, scope);
  } catch { /* It stays in the tab. If the browser had no room, the next visit tries again. */ }
}

/** The kept cart a page opens. In turn: the one its unanswered request came from, the opened draft's, the oldest unsent rest
 *  of a split draft, the buyer's new cart. A page that is done with its draft (`draftDone`) opens only what is left of it,
 *  as does one whose draft was placed since. `gone` names the beer of rests that nothing can be ordered from now; they
 *  stay kept, in case that beer is sold again. */
export function openPortalCart(
  { tab, browser }: { tab: CartStorage; browser: BrowserStorage }, scope: PortalScope,
  { attempt, draft, draftDone = false }: { attempt: PortalAttempt | null; draft?: { id: string; version: string; legacyVersion?: string }; draftDone?: boolean },
  items: WorkingItem[], shipTos: WorkingShipTo[], now = Date.now(),
) {
  const open = (from?: CartScope["draft"]) => openWorkingCart(browser, { ...scope, draft: from }, items, shipTos, now, attempt?.requestId);
  // An attempt an earlier version stored does not say which cart it came from, so none is touched.
  if (attempt) return { cart: attempt.cart ? open(attempt.cart.draft) : null, gone: [] };
  const orderable = (cart: ReturnType<typeof open>) => cart.pending || Object.values(cart.working?.qty ?? {}).some(holdsBeer);
  if (draft) {
    const cart = open(draft);
    if (cart.left ? orderable(cart) : !draftDone) return { cart, gone: [] };
  }
  adoptTabCart(tab, browser, scope);
  const gone: string[] = [];
  for (const from of draftsLeft(browser, scope, now)) {
    const cart = open(from);
    if (orderable(cart)) return { cart, gone };
    gone.push(...cart.working?.removed ?? []);
  }
  return { cart: open(), gone };
}

/** The saved cart for this scope: null when there is none, or it is expired, unreadable or made on another version of the draft.
 *  Packages no longer in the catalog are dropped and named in `removed`; a
 *  ship-to that no longer exists falls back to the account default.
 *  `releasesClosed` names the ordered lines whose release is no longer offered:
 *  those lines drop it, as a draft's do (reconcilePortalOrder), and then order
 *  from what the catalog offers now. A line with no quantity orders nothing, so
 *  it drops the release without being named. */
function readSavedCart(storage: CartStorage, scope: CartScope, items: WorkingItem[], shipTos: WorkingShipTo[], now: number) {
  const key = workingCartKey(scope);
  const raw = readCart(storage, key);
  const saved = decodeWorkingCart(raw, now);
  if (!saved && raw != null && readCart(storage, key) === raw) {
    return { working: null, saved, raw: clearWorkingCart(storage, scope) };
  }
  // Browser Back can show an older draft, so what is kept for the newer one stays.
  const matchesDraft = saved?.draftVersion === scope.draft?.version
    || (scope.draft?.legacyVersion !== undefined && saved?.draftVersion === scope.draft.legacyVersion);
  if (!saved || (!saved.leftSince && !matchesDraft)) return { working: null, saved, raw };
  return { working: fitWorkingCart(saved, items, shipTos), saved, raw };
}

/** The saved cart as it was written, or null when it is missing, unreadable or expired. */
function decodeWorkingCart(raw: string | null | undefined, now: number) {
  if (raw == null) return null;
  let saved;
  try { saved = workingCartSchema.safeParse(JSON.parse(raw)).data; }
  catch { return null; }
  return !saved || now - saved.savedAt > WORKING_CART_TTL_MS ? null : saved;
}

/** A kept cart fitted to what can be ordered now. */
export function fitWorkingCart(saved: KeptCart, items: WorkingItem[], shipTos: WorkingShipTo[]) {
  const available = new Set(items.map(i => i.skuId));
  const kept = saved.lines.filter(l => available.has(l.skuId));
  const closed = kept.filter(l => l.offer && !items.find(i => i.skuId === l.skuId)?.releases?.some(r => r.releaseId === l.offer));
  return {
    fields: { ...saved.fields, shipToId: shipTos.some(s => s.id === saved.fields.shipToId) ? saved.fields.shipToId : defaultShipToId(shipTos) },
    qty: Object.fromEntries(kept.map(l => [l.skuId, l.qty])),
    offers: Object.fromEntries(kept.flatMap(l => l.offer && !closed.includes(l) ? [[l.skuId, l.offer]] : [])),
    shipWith: saved.shipWith ?? {},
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
export type PortalSavedOrder = {
  order: { id: string; order_no: number | null; status: string; ship_to_id: string | null; po_number: string | null; note: string | null; requested_ship_date: string | null };
  lines: { id: string; sku_id: string; qty_ordered: number; release_id?: string | null; skus?: { name: string } | null }[];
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
export function addReorder(
  cart: { qty: Record<string, string>; offers: Record<string, string> },
  lines: { skuId: string; qty: number }[],
  items: Omit<ShopCatalogItem, "qty" | "offer">[],
) {
  const qty = { ...cart.qty };
  const offers = { ...cart.offers };
  const skipped: string[] = [];
  const unavailable: string[] = [];
  const inCart: ShopCatalogItem[] = [];
  for (const item of items) {
    const raw = qty[item.skuId];
    const held = Number(raw);
    if (held > 0 && !cartQtyError(raw)) inCart.push({ ...item, qty: held, offer: offers[item.skuId] });
  }
  let added = 0;
  for (const line of lines) {
    const { skuId } = line;
    const raw = qty[skuId] ?? "";
    if (cartQtyError(String(line.qty)) || cartQtyError(raw)) {
      skipped.push(skuId);
      continue;
    }
    const held = Number(raw);
    const extra = line.qty - held;
    if (extra <= 0) continue;
    // reorderFrom already matched each line to this catalog. Never switch a buyer's existing choice.
    const item = items.find(i => i.skuId === skuId)!;
    const selected = held ? chosenOffer({ ...item, qty: held, offer: offers[skuId] }) : undefined;
    const stock = !selected && item.badge != null && item.badge !== "out";
    const release = stock ? undefined : item.releases?.find(r => {
      if (r.badge === "out" || (selected !== undefined && r.releaseId !== selected)) return false;
      if (r.limitLeftBbl == null) return true;
      if (!r.bblPerUnit) return r.limitLeftBbl > 0;
      return roundBbl(batchBbl(inCart, r.batchId) + extra * r.bblPerUnit - r.limitLeftBbl) <= 0;
    });
    if (!stock && !release) {
      unavailable.push(item.name);
      continue;
    }
    // Other packages from this batch must fit after both the original cart and earlier additions.
    if (release) inCart.push({ ...item, qty: extra, offer: release.releaseId });
    if (!held) {
      if (release) offers[skuId] = release.releaseId;
      else delete offers[skuId];
    }
    qty[skuId] = String(line.qty);
    added += extra;
  }
  return { qty, offers, added, skipped, unavailable };
}
/** The success message after a reorder. Null when there is no success to report: no line can be ordered now, or nothing
 *  was added and some lines were skipped. The cart page then shows its own alert, which names that beer. */
export function reorderNotice(reorder: { orderNo: string; lines: unknown[]; removed: string[] }, { added, skipped, unavailable }: { added: number; skipped: string[]; unavailable: string[] }): string | null {
  if (reorder.lines.length === unavailable.length || (!added && skipped.length)) return null;
  if (!added) return `Everything ${reorder.removed.length || unavailable.length ? "you can still order " : ""}from ${reorder.orderNo} is already in your cart.`;
  return `Added ${plural(added, "item")} from ${reorder.orderNo}.`;
}
/** A save replaces line IDs, so even an unchanged save invalidates this browser's older edits.
 * Renaming a beer or address alone does not. */
function draftVersion({ order, lines }: PortalSavedOrder, withLineIds = true): string {
  const ordered = lines.map(l => [...(withLineIds ? [l.id] : []), l.sku_id, Number(l.qty_ordered), l.release_id ?? null].join()).sort();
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
    expectedLines: Object.fromEntries(saved.lines.map(line => [line.id, Number(line.qty_ordered)])),
    version: draftVersion(saved),
    // Restore pre-rollout unsaved edits only if their content version still matches this actual saved draft.
    legacyVersion: draftVersion(saved, false),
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
  // Both draft writers replay before checking this baseline, including a legacy request without one.
  const refusedDraft = (command === "portal_submit_quote" || command === "portal_update_draft_order")
    && status === 409 && code === "conflict" && isPortalDraftConflict(message);
  return refusedDraft || refusedBeforeOrdering || canRetireCommandFailure(status, retrying, code);
}

/** These exact replay-first refusals prove that this request did not overwrite or place a draft. */
export function isPortalDraftConflict(message: string) {
  return message === "This draft was changed after you opened it. Reload the page, then make your change again."
    || message === "Reload this draft before you change it. A draft save or checkout must send expectedLines, the lines as last read.";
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

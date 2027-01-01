"use client";

import { Fragment, useEffect, useSyncExternalStore, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { E } from "@/components/mgr/e";
import { ConfirmDeleteControl } from "@/components/mgr/views/confirm-delete";
import { ShopView } from "@/components/mgr/views/shop";
import { PortalBrandHeading } from "./brand-heading";
import { ReviewOrderFooter, ReviewOrderView } from "@/components/mgr/views/review-order";
import { chosenOffer, effectiveRequestedDate, fillPallet, fitSuggestions, orderRequestedDate, shipGroups, suggestionShipsFrom, toShopViewProps, type ShopRelease, type ShopSnapshot } from "@/lib/mgr/shop-view";
import { plural } from "@/lib/mgr/plural";
import { toQuotedReviewOrderViewProps, type PortalQuote } from "@/lib/mgr/review-order-view";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { command, CommandResponseError } from "@/lib/commands/client";
import { defaultShipToId } from "@/lib/order-form-rules";
import { money } from "@/lib/mgr/money";
import { addReorder, adoptTabCart, cartActionsDisabled, cartDoneMessage, cartLines, cartMissingInput, cartQtyError, draftIsLeft, dropTabCart, MAX_LINE_QTY, requestedDateError, sentRequestedDate, planDraftSync, unsentCart, portalAttemptKey, restorePortalAttempt, executePortalAttempt, canRetirePortalFailure, isPortalDraftConflict, fitWorkingCart, keepCart, openPortalCart, type KeptCart, type PortalAttempt, type PortalScope, type PortalFields, type reconcilePortalOrder, type reorderFrom, reorderNotice } from "@/lib/portal-cart";

/** A portal_catalog row: badge is the stock offer (null: not orderable from stock), releases the release offers;
 *  the package facts and pallet fit feed the summary's Pallet fit. */
export type CatalogItem = {
  skuId: string; name: string; product: string; brandAlias?: string | null; formatName?: string; unitPriceCents: number; badge: string | null; releases: ShopRelease[];
  packageType?: string | null; kegSize?: string | null; unitsPerCase?: number | null; palletFit?: number | null; palletFitMixed?: number | null; bblPerUnit?: number | null; packagingLb?: number | null; heightIn?: number | null;
};
export type ShipToOption = { id: string; label: string; country: string; is_default?: boolean };

type CartProps = {
  items: CatalogItem[];
  /** portal_brands: the buyer's brands, for each heading's label and reference sheet. */
  brands?: ShopSnapshot["brands"]; /** Unreleased brand-weeks for this buyer. */ planned?: ShopSnapshot["planned"]; /** "pre-order" draws the Pre-order page; absent draws Order. The cart is the same on both. */ section?: "pre-order";
  /** portal_release_share and portal_suggested_order: the buyer's limit and usual quantities, for the Pre-order page. */
  share?: ShopSnapshot["share"]; suggested?: ShopSnapshot["suggested"]; /** get_portal_account palletRules, for the pallet line and Fill the pallet. */ palletRules?: ShopSnapshot["palletRules"];
  /** The digest's "Review and submit" link: open with the suggested quantities filled in. */
  autoSuggest?: boolean; shipTos: ShipToOption[]; scope: PortalScope; fulfillmentSource: { id: string; name: string } | null;
  /** The brewery's today (get_portal_account): a requested date before it is refused. */
  today: string;
  /** A saved draft, edited apart from the new cart. */
  initial?: ReturnType<typeof reconcilePortalOrder>;
  /** An old order to add to the new cart. */
  reorder?: ReturnType<typeof reorderFrom>;
};
/** Wait for cart typing or stepper taps to pause before spending a query. */
const SUGGESTION_PAUSE_MS = 300;
const subscribe = () => () => {};
const storages = { tab: () => sessionStorage, browser: () => localStorage };
/** Ref for a message the buyer must not miss: the cart's error, and beer a reorder left out.
 *  On a phone the messages follow the catalog, so it would appear below the screen with nothing
 *  visibly changed: scroll it into view when it appears. scroll-mb-24 on the element keeps it
 *  clear of the sticky order bar.
 *  Defined once here so React calls it only when the message mounts, not on every render. */
const intoView = (node: HTMLDivElement | null) => { node?.scrollIntoView({ block: "nearest" }); };

export function Cart(props: CartProps) {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  // A digest or Reorder fills the first editable cart only. Checking an older copy hasn't used the link yet.
  const [{ revision, draftDone, applyLink }, setMount] = useState({ revision: 0, draftDone: false, applyLink: true });
  /** Shows the kept cart as it is now. While the page shows its draft (`draftDone` is false), only the server knows whether
   *  that was saved or placed since, so the page loads anew. Beer left of it opens here: the server would show the order. */
  const reload = (draftDone: boolean, checkingOlderCart = false) => {
    if (props.initial && !draftDone && !draftIsLeft(storages.browser, props.scope, props.initial.draftId)) location.reload();
    else setMount(mount => ({ revision: mount.revision + 1, draftDone, applyLink: mount.applyLink && checkingOlderCart }));
  };
  return hydrated ? <ReadyCart key={revision} {...props} autoSuggest={applyLink && props.autoSuggest} reorder={applyLink ? props.reorder : undefined} draftDone={draftDone} reload={reload} /> : E.info("Loading order recovery…");
}
/** The names in either list, each once. */
const either = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
/** One order of a split cart, quoted for Review. */
type QuotedOrder = { shipsFrom: string; requestedShipDate: string | null; lines: { skuId: string; qty: number; releaseId?: string }[]; quote: PortalQuote };
/** The saved draft these editable fields came from, not whichever draft a refreshed route now reads. */
type EditingDraft = { id: string; expectedLines?: Record<string, number> };

function ReadyCart({ items, shipTos, scope, initial, reorder, fulfillmentSource, today, brands, planned, section, share, suggested = [], palletRules, autoSuggest = false, draftDone, reload }: CartProps & { draftDone: boolean; reload: (draftDone: boolean, checkingOlderCart?: boolean) => void }) {
  const router = useRouter();
  const [recovery] = useState(() => {
    try { return { attempt: restorePortalAttempt(sessionStorage.getItem(portalAttemptKey(scope)), scope), error: null }; }
    catch { return { attempt: null, error: "Order recovery could not be read. Check existing orders or contact the brewery before starting another order." }; }
  });
  const [{ cart: shared, gone }] = useState(() => openPortalCart(storages, scope,
    { attempt: recovery.attempt, draft: initial && { id: initial.draftId, version: initial.version, legacyVersion: initial.legacyVersion }, draftDone }, items, shipTos));
  // An unanswered request shows its own lines; what was not sent with it waits in the kept cart.
  const [recovered] = useState(recovery.attempt ?? shared?.pending ?? null);
  const working = recovered ? null : shared?.working;
  // The page shows the unsent rest of a split draft: it opened one, or placed the draft's first order itself.
  const [rest, setRest] = useState(!recovered && shared?.left);
  // A page can still have a draft that is an order now. It then opens what is left, or another cart.
  const draft = recovered || (shared?.draft && !rest) ? initial : undefined;
  const [attempt, setAttempt] = useState<PortalAttempt | null>(recovered);
  const [editingDraft, setEditingDraft] = useState<EditingDraft | null>(() => {
    if (!recovered) return draft ? { id: draft.draftId, expectedLines: draft.expectedLines } : null;
    const input = recovered.input;
    if (!("orderId" in input) || !input.orderId) return null;
    return { id: input.orderId, expectedLines: "expectedLines" in input ? input.expectedLines : undefined };
  });
  const draftId = editingDraft?.id ?? null;
  const initialFields = recovered?.fields ?? draft?.fields;
  /** The buyer's usual quantities for one ship date (absent: the soonest with any), for packages the cart does not hold yet, each on the release it was suggested for. */
  const suggestions = (held: Record<string, string>, heldOffers: Record<string, string>, shipsFrom?: string, available = suggested) => {
    // What the cart holds counts against the buyer's limit on each batch before anything is suggested.
    const cart = items.map(item => ({ ...item, qty: Number(held[item.skuId] ?? 0), offer: heldOffers[item.skuId] }));
    const dated = fitSuggestions(available, cart).map(s => ({ ...s, shipsFrom: suggestionShipsFrom(s, cart) ?? "" }));
    const date = shipsFrom ?? dated.map(s => s.shipsFrom).sort()[0];
    return dated.filter(s => s.shipsFrom === date);
  };
  // Opened from the digest, a new cart starts with the soonest ship date's suggested quantities filled in.
  // Opened from Reorder, it has the old order added.
  const [opening] = useState(() => {
    const fields: PortalFields = { shipToId: defaultShipToId(shipTos), poNumber: "", note: "", requestedShipDate: null, lines: [], ...initialFields, ...working?.fields };
    // A draft line its kept edits do not hold, such as beer that was off the catalog then, opens as saved.
    const asSaved = (initialFields?.lines ?? []).filter(l => working?.qty[l.skuId] === undefined);
    const qty = { ...working?.qty, ...Object.fromEntries(asSaved.map(l => [l.skuId, String(l.qty)])) };
    const offers = { ...working?.offers, ...Object.fromEntries(asSaved.map(l => [l.skuId, l.releaseId ?? ""])) };
    const removed = either(draft?.removed, working?.removed);
    if (reorder && !recovered && !shared?.reviewTab) {
      const cart = addReorder({ qty, offers }, reorder.lines, items);
      const skipped = items.filter(i => cart.skipped.includes(i.skuId)).map(i => i.name);
      // The old order's ship-to, but only when all the beer in the cart comes from that order.
      const shipToId = (cart.added > 0 && cartLines(qty)?.length === 0 && reorder.shipToId) || fields.shipToId;
      return {
        prefilled: cart.added > 0, fields: { ...fields, shipToId }, qty: cart.qty, offers: cart.offers,
        removed: either(removed, reorder.removed),
        reordered: { notice: reorderNotice(reorder, cart), orderNo: reorder.orderNo, skipped, unavailable: cart.unavailable },
      };
    }
    // A kept cart, even an empty one, wins over the digest link. Otherwise a
    // removed suggestion would return on reload or Back to that link.
    const fill = autoSuggest && !recovery.error && !initialFields && !working ? suggestions(qty, offers) : [];
    return { prefilled: fill.length > 0, fields, removed, qty: { ...qty, ...Object.fromEntries(fill.map(s => [s.skuId, String(s.qty)])) }, offers: { ...offers, ...Object.fromEntries(fill.map(s => [s.skuId, s.releaseId])) } };
  });
  const [fields, setFields] = useState(opening.fields);
  const [qty, setQty] = useState<Record<string, string>>(opening.qty);
  const [quantityEdit, setQuantityEdit] = useState<{ id: string; value: string } | null>(null);
  // The offer each line orders from: a release id, or "" for packaged stock.
  const [offers, setOffers] = useState<Record<string, string>>(opening.offers);
  // A draft and a kept cart both drop a release that has closed; the buyer is told which lines changed, unless they already took them out.
  const ordered = items.filter(i => Number(opening.qty[i.skuId]) > 0).map(i => i.name);
  const [dropped, setDropped] = useState({ removed: opening.removed, releasesClosed: either(draft?.releasesClosed.filter(name => ordered.includes(name)), working?.releasesClosed) });
  // "Ship with" choices: an order's ship date ("" for stock) to the later date it ships with. Saved with the working cart.
  const [shipWith, setShipWith] = useState<Record<string, string>>(working?.shipWith ?? {});
  const [review, setReview] = useState(false);
  // One quote per order the cart becomes (shipGroups), in ship order.
  const [quotes, setQuotes] = useState<QuotedOrder[] | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<"deciding" | "quoting" | "sending" | null>(null);
  function showConflict() {
    setReview(false); setQuotes(null); setConflict(true);
  }
  // Digest prefills and reorders are working-cart changes too: keep them before navigation,
  // without requiring a quantity edit or sending any order request.
  const untouched = useRef(opening.prefilled ? null : { fields, qty, offers, shipWith });
  useEffect(() => {
    // Track edits even while locked, so retiring an attempt cannot re-save its pending lines.
    const edited = !untouched.current || fields !== untouched.current.fields || qty !== untouched.current.qty || offers !== untouched.current.offers || shipWith !== untouched.current.shipWith;
    untouched.current = { fields, qty, offers, shipWith };
    // A busy page is locked, and writes what a request leaves itself.
    if (attempt || busy || conflict || !edited) return;
    void shared?.change(() => shared.save(keepCart({ fields, qty, offers, shipWith }, items)), showConflict);
  }, [attempt, busy, conflict, fields, qty, offers, shipWith, items, shared]);
  // The reorder is in the kept cart now. Leaving its address stops a reload or Back from adding it again.
  useEffect(() => {
    if (!opening.reordered) return;
    if (opening.reordered.notice) toast.success(opening.reordered.notice, { id: "reorder", duration: 8000 });
    router.replace("/portal", { scroll: false });
  }, [opening, router]);
  const ready = !recovery.error;
  const inFlight = useRef(false);
  // Only delivery edits opened by Review return to a fresh quote when the sheet closes.
  const [detailsFrom, setDetailsFrom] = useState<"shop" | "review" | null>(null);
  const [error, setError] = useState<string | null>(recovery.error);
  const draftConflict = conflict && error !== null && isPortalDraftConflict(error);
  useEffect(() => {
    // Follows what other tabs do to the kept cart: the new cart, the rest of a split draft, or its unanswered order until
    // one tab gets the answer. A request this tab sent and the edits of an opened draft stay as they are here.
    const follows = attempt ? shared?.pending : !draftId;
    if (!shared || !follows || busy || conflict || typeof window === "undefined") return;
    const refresh = () => {
      if (shared.current()) return;
      if (shared.unsaved) showConflict();
      else reload(!draftId, Boolean(shared.reviewTab));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === shared.key) refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", refresh);
    // A cached Shop can resume after another route wrote in this same tab.
    refresh();
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", refresh);
    };
  }, [shared, attempt, draftId, busy, conflict, reload]);
  // A refused quantity counts as none, so the summary and the pallet math only ever see what can be ordered.
  const qtyErrors = Object.fromEntries(Object.entries(qty).flatMap(([id, raw]) => { const error = cartQtyError(raw); return error ? [[id, error]] : []; }));
  const catalog = items.map(item => ({ ...item, qty: qtyErrors[item.skuId] ? 0 : Number(qty[item.skuId] ?? 0), offer: offers[item.skuId] }));
  // A result belongs to exactly these selections. Hide it immediately on an edit,
  // before the effect runs, and abort old requests so late answers cannot restore it.
  const suggestionCart = JSON.stringify(catalog.filter(item => item.qty > 0).map(item => {
    const releaseId = chosenOffer(item);
    return { skuId: item.skuId, qty: item.qty, ...(releaseId ? { releaseId } : {}) };
  }));
  const [suggestionResult, setSuggestionResult] = useState<{ cart: string; rows: NonNullable<ShopSnapshot["suggested"]>; error?: string }>({ cart: "[]", rows: suggested });
  const suggestionsEnabled = section === "pre-order" && ready && !attempt && !(shared?.reviewTab && !recovered);
  // The page already queried an empty cart. Loaded carts still need their first
  // fit, and once edited even an emptied cart needs a fresh one.
  const useOpeningSuggestions = useRef(suggestionsEnabled && suggestionCart === "[]");
  useEffect(() => {
    if (!suggestionsEnabled || (useOpeningSuggestions.current && suggestionCart === "[]")) return;
    useOpeningSuggestions.current = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const expected = { actorId: scope.actorId, breweryId: scope.breweryId, customerId: scope.customerId };
      const cart = JSON.parse(suggestionCart) as PortalFields["lines"];
      void command(scope.breweryId, "portal_suggested_order", { cart }, crypto.randomUUID(), expected, undefined, controller.signal).then(rows => {
        if (!controller.signal.aborted) setSuggestionResult({ cart: suggestionCart, rows: rows as NonNullable<ShopSnapshot["suggested"]> });
      }).catch(error => {
        if (!controller.signal.aborted) setSuggestionResult({ cart: suggestionCart, rows: [], error: error instanceof Error ? error.message : "Suggested quantities are unavailable." });
      });
    }, SUGGESTION_PAUSE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [suggestionCart, suggestionsEnabled, scope.breweryId, scope.actorId, scope.customerId]);
  const currentSuggestions = suggestionsEnabled && suggestionResult.cart === suggestionCart ? suggestionResult.rows : [];
  if (shared?.reviewTab && !recovered && ready) {
    const previous = shared.reviewTab;
    const decide = async (restore: boolean) => {
      setBusy("deciding");
      const saved = await shared.change(() => {
        shared.save(restore ? previous : { ...previous, lines: [] });
        return !shared.unsaved;
      }, showConflict);
      setBusy(null);
      if (saved === false) setError("Could not save your choice. Free up browser storage and try again.");
      if (saved) reload(true, true);
      return Boolean(saved);
    };
    return <section className="flex flex-col items-start gap-3">
      {E.group("Check an older cart")}
      <p>These packages may already be in an order or saved draft. Check <Link className="underline" href="/portal/orders">Order history</Link> before restoring them.</p>
      {previous.fields.poNumber && E.fld("PO number", previous.fields.poNumber)}
      <ul>{previous.lines.map(line => <li key={line.skuId}>{line.qty} × {line.name}</li>)}</ul>
      {conflict ? <>
        {E.info("Your cart changed in another tab. Your choice was not saved.", "alert")}
        <Button type="button" onClick={() => reload(true, true)}>Load latest cart</Button>
      </> : <>
        <Button type="button" disabled={busy !== null} onClick={() => decide(true)}>Restore older cart</Button>
        <ConfirmDeleteControl title="Dismiss older cart" name="Remove these packages from this browser?" warning="Your own cart, saved drafts and orders will not change." busy={busy !== null} busyLabel="Dismissing…" error={error} onDelete={() => decide(false)} />
      </>}
      {error && <CommandFormMessage error={error} />}
    </section>;
  }
  // Each line names the release it orders from; a stock line names none.
  const lines = cartLines(qty)?.map(line => {
    const item = catalog.find(i => i.skuId === line.skuId);
    const releaseId = item ? chosenOffer(item) : "";
    return releaseId ? { ...line, releaseId } : line;
  });
  // A release line moves the requested date to its ships-from date at the earliest.
  const requestedShipDate = sentRequestedDate(effectiveRequestedDate(fields.requestedShipDate ?? "", catalog), today);
  const locked = !ready || busy !== null || attempt !== null || conflict;
  const dateError = requestedDateError(fields.requestedShipDate, today);
  const disabled = cartActionsDisabled({ hasSource: fulfillmentSource !== null, busy: locked, shipToId: fields.shipToId, lineCount: lines?.length ?? 0, pastDate: dateError !== undefined });
  // Shown only when missing input is the whole reason; a missing source, a
  // pending request, or bad quantities already have their own messages.
  const missingInput = lines && fulfillmentSource && !attempt ? cartMissingInput({ shipToId: fields.shipToId, lineCount: lines.length }) : null;
  const unavailable = (lines ?? []).filter(l => !items.some(i => i.skuId === l.skuId));
  const subtotal = catalog.reduce((n, i) => n + i.unitPriceCents * i.qty, 0);

  // The cart as the orders it becomes: stock ships now on the buyer's date and each
  // pre-order ship date is its own order on that date, unless the buyer chose to
  // ship one with a later pre-order.
  // A "Ship with" choice ends when the order it named leaves the cart, so it cannot come back unseen if that date is ordered again.
  const dates = new Set(shipGroups(catalog).map(group => group.shipsFrom));
  if (Object.values(shipWith).some(to => to && !dates.has(to))) setShipWith(Object.fromEntries(Object.entries(shipWith).filter(([, to]) => dates.has(to))));
  const groups = shipGroups(catalog, shipWith);
  const orders = groups.map(group => ({
    shipsFrom: group.shipsFrom,
    requestedShipDate: sentRequestedDate(orderRequestedDate(group, groups.length === 1, fields.requestedShipDate ?? ""), today),
    lines: group.items.map(item => { const releaseId = chosenOffer(item); return { skuId: item.skuId, qty: item.qty, ...(releaseId ? { releaseId } : {}) }; }),
  }));

  /** Puts a kept cart on the page, with what can still be ordered of it. */
  function show(kept: KeptCart) {
    const cart = fitWorkingCart(kept, items, shipTos);
    setFields(prev => ({ ...prev, ...cart.fields })); setQty(cart.qty); setOffers(cart.offers); setShipWith(cart.shipWith);
    setDropped(prev => ({ removed: either(prev.removed, cart.removed), releasesClosed: either(prev.releasesClosed, cart.releasesClosed) }));
  }

  /** Save draft keeps the whole cart as one draft. Submit places each quoted
   *  order in turn; one that fails leaves it and the orders after it in the
   *  cart. A pending request (`attempt`) is retried alone; when it was one order of a
   *  split cart, the lines it did not send stay in the cart to be reviewed again. While an order is
   *  being placed, the saved cart holds only the orders after it, so a lost
   *  response or a reload never drops them and never keeps lines that may
   *  already be ordered. A draft's cart is kept apart, so the buyer's separate
   *  new cart is never overwritten. */
  async function run(purpose: "draft" | "submit") {
    if (inFlight.current || !ready) return;
    if (!attempt && disabled) return;
    if (!attempt && purpose === "submit" && (!quotes || quantityEdit)) return;
    inFlight.current = true;
    setBusy("sending"); setError(null);
    let active = attempt;
    // What is still unordered, as each placed order's lines leave the cart. After a reload the page shows only the
    // request's own lines, so a split draft's cart comes with its request. Each line keeps the offer it was reviewed with.
    let left = attempt?.cart?.draft ? attempt.cart : keepCart({ fields, qty, shipWith, offers: Object.fromEntries(catalog.map(item => [item.skuId, chosenOffer(item)])) }, items);
    let placed = 0;
    let leaving = false;
    const queue: (QuotedOrder | null)[] = !attempt && purpose === "submit" ? quotes! : [null];
    try {
      // Another tab got the answer. The server keeps nothing of an order it refused, so sent again it could still be
      // accepted, beside what that tab ordered since.
      if (attempt && shared?.answered(attempt)) {
        sessionStorage.removeItem(portalAttemptKey(scope)); setAttempt(null);
        return showConflict();
      }
      let id = "";
      for (const [index, order] of queue.entries()) {
        if (!active) {
          const identity = { expectedIdentity: { actorId: scope.actorId, customerId: scope.customerId } };
          const from = { ...left, draft: shared?.draft };
          if (order) {
            // A draft being submitted becomes the first order; the others are new.
            active = {
              scope, purpose, fields: { ...fields, requestedShipDate: order.requestedShipDate, lines: order.lines },
              command: "portal_submit_quote", requestId: crypto.randomUUID(),
              input: { quoteId: order.quote.quoteId, ...identity, ...(draftId && index === 0 ? { orderId: draftId, expectedLines: editingDraft?.expectedLines } : {}) }, cart: from,
            };
          } else {
            // A draft keeps the buyer's date; release floors apply to each quoted order, not the whole saved cart.
            const snapshot = { ...fields, lines: lines! };
            const plan = planDraftSync(draftId);
            active = { scope, purpose, fields: snapshot, command: plan.command, requestId: crypto.randomUUID(), input: { ...snapshot, ...identity, ...(plan.command === "portal_update_draft_order" ? { orderId: plan.orderId, expectedLines: editingDraft?.expectedLines } : {}) }, cart: from };
          }
        }
        const request = active;
        const cart = left;
        const rest = unsentCart(cart, request);
        const start = () => ({ response: executePortalAttempt(request, sessionStorage, command, next => {
          active = next; setAttempt(next);
          const input = next.input;
          if ("orderId" in input && input.orderId !== draftId) {
            setEditingDraft(input.orderId ? { id: input.orderId, expectedLines: "expectedLines" in input ? input.expectedLines : undefined } : null);
          }
          // A retry was staged when it was first sent, even before a reload.
          if (!attempt) shared?.stage(next, cart);
        }) });
        const started = shared && !attempt ? await shared.change(start, showConflict) : start();
        if (!started) {
          if (placed) { show(left); setError(`${plural(placed, "order")} placed; the rest of the cart was not.`); }
          return;
        }
        id = await started.response;
        if (!request.cart && request.command === "portal_submit_quote" && "orderId" in request.input && request.input.orderId) {
          adoptTabCart(storages.tab, storages.browser, scope, true);
        }
        // The cart on screen is left alone until the run ends: changing it here would re-save lines already ordered.
        left = rest;
        // Each later order is staged over the one before it, so only the last answer is kept here.
        if (shared?.draft && index === queue.length - 1) await shared.change(() => shared.settle(request, rest), () => { shared.leave(request, rest); if (rest.lines.length) showConflict(); });
        setAttempt(null); active = null; placed += 1;
        // The draft is now that order; any later groups are a new cart.
        if (order && draftId && index === 0) setEditingDraft(null);
      }
      if (left.lines.length) {
        // The retried order was one of several: the rest was never sent, so it stays as a new cart to review.
        setEditingDraft(null); show(left); setReview(false); setQuotes(null);
        setError("1 order placed; the rest of the cart was not. Review it to place it.");
      } else {
        // The next page shows the order; the toast says what just happened to it.
        // It stays twice the default four seconds, so it is still up once that page has loaded.
        toast.success(cartDoneMessage(attempt?.purpose ?? purpose, placed), { duration: 8000 });
        // Until that page opens, a change here must not keep the ordered beer again: the buyer's own cart starts
        // empty, and a draft's cart stays locked.
        if (initial || shared?.draft) leaving = true;
        else reload(!draftId);
        router.push(placed > 1 ? "/portal/orders" : `/portal/orders/${id}`);
        // Drops every page kept for Back, which would otherwise show the draft as it was and let it be ordered again.
        router.refresh();
      }
    } catch (err) {
      if (err instanceof CommandResponseError && canRetirePortalFailure(active?.command, err.status, active?.requestId === attempt?.requestId, err.code, err.message)) {
        try {
          sessionStorage.removeItem(portalAttemptKey(scope)); setAttempt(null);
          // An attempt an earlier version stored has no cart: its lines stay on the page. A refused draft still holds the
          // rest that version set aside, so only that is dropped.
          if (active?.cart) {
            const request = active;
            const cart = left = active.cart;
            show(cart);
            await shared?.change(() => shared.refuse(request, cart), showConflict);
          } else if (draftId) dropTabCart(storages.tab, scope, draftId);
          // Only replay-first ordering refusals invalidate the review;
          // admission refusals leave its existing quotes usable.
          if (active?.command === "portal_submit_quote" && canRetirePortalFailure(active.command, err.status, true, err.code, err.message)) {
            setReview(false); setQuotes(null);
          }
          if (isPortalDraftConflict(err.message)) showConflict();
        }
        catch { /* Keep the exact attempt if storage cannot retire it. */ }
      }
      // Confirmed orders leave memory too, including when a later request is uncertain.
      // The working-cart effect must not persist that pending request's lines.
      if (placed) show(left);
      const message = err instanceof Error ? err.message : "Order response could not be confirmed.";
      // The placed orders have left the cart, so their quotes no longer match it.
      if (placed) { setReview(false); setQuotes(null); }
      setError(placed ? `${plural(placed, "order")} placed; the rest of the cart was not. ${message}` : message);
    } finally {
      setRest(!leaving && shared?.left);
      if (!leaving) { inFlight.current = false; setBusy(null); }
    }
  }
  async function openReview() {
    if (disabled || !lines) return;
    if (shared && !shared.current()) return showConflict();
    setBusy("quoting"); setError(null);
    try {
      // One quote per order, each priced for its own lines and date.
      const next = await Promise.all(orders.map(async order => ({
        ...order, quote: await command(scope.breweryId, "portal_quote_order", { ...fields, requestedShipDate: order.requestedShipDate, lines: order.lines }, crypto.randomUUID(), scope) as PortalQuote,
      })));
      if (shared && !shared.current()) return showConflict();
      setQuotes(next); setReview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Order review is unavailable.");
    } finally { setBusy(null); }
  }
  const feedback = <>
    {error && <div ref={intoView} className="scroll-mb-24"><CommandFormMessage error={error} /></div>}
    {conflict && <div ref={intoView} className="scroll-mb-24">
      {E.info(draftConflict ? "This draft was saved in another tab or by someone on your account. Your changes were not saved or ordered. Copy any edits you want to keep, then load the latest draft." : "Your cart changed in another tab. Copy any edits you want to keep before loading the latest cart.", "alert")}
      {(fields.poNumber || fields.note) && <div className="max-h-32 overflow-y-auto whitespace-pre-wrap wrap-anywhere select-text">
        {fields.poNumber && E.fld("PO number", fields.poNumber)}
        {fields.note && E.fld("Note", fields.note)}
      </div>}
      <Button type="button" onClick={() => draftConflict ? location.assign(`/portal?draft=${draftId}`) : reload(!draftId)}>{draftConflict ? "Load latest draft" : "Load latest cart"}</Button>
    </div>}
    {/* A request still on its way has not failed: only one that got no answer needs a retry. */}
    {busy === "sending" ? E.polite("Sending your request…") : attempt && E.info("Your last request may have gone through, so the fields are locked. Retry confirms it without ordering twice.")}
    {draftId && <Link className="underline" href={`/portal/orders/${draftId}`}>View order status</Link>}
    {attempt && !busy && <Button type="button" onClick={() => run(attempt.purpose)}>Retry order request</Button>}
  </>;
  const shopModel = toShopViewProps({
    shipTos, shipToId: fields.shipToId,
    // A cart that splits has a date per order, so the summary shows only the date the buyer chose for what ships now.
    requestedDate: (orders.length > 1 ? fields.requestedShipDate : requestedShipDate) ?? "", poNumber: fields.poNumber, note: fields.note,
    source: { name: fulfillmentSource?.name ?? "Not configured" },
    catalog, brands, planned, share, suggested: currentSuggestions, palletRules, shipWith,
  });
  shopModel.subtotal = unavailable.length ? "Unavailable for the pending request" : money(subtotal);
  shopModel.requestedDateError = dateError;
  const backToEdit = () => { setReview(false); setQuotes(null); setQuantityEdit(null); };
  // Each quoted order as Review draws it, under the title and with the pallet fit of the order it becomes.
  const reviews = quotes?.map(order => {
    const shipment = shopModel.summary.shipments.find(s => s.key === (order.shipsFrom || "now"));
    const model = { ...toQuotedReviewOrderViewProps(order.quote, { ...fields, requestedShipDate: order.requestedShipDate }, catalog), palletFit: shipment?.palletFit ?? shopModel.summary.palletFit };
    return { order, title: shipment?.title ?? "Order", model };
  }) ?? null;
  const splitTotals = reviews && reviews.length > 1 ? {
    count: reviews.length,
    beforeTax: money(reviews.reduce((sum, { order }) => sum + order.quote.amountBeforeTaxCents, 0)),
    estimated: reviews.every(({ model }) => model.estimatedTotal !== undefined)
      ? money(reviews.reduce((sum, { order }) => sum + order.quote.totalCents!, 0))
      : undefined,
  } : null;
  const placeLabel = splitTotals
    ? `Place ${splitTotals.count} orders · ${splitTotals.estimated ?? splitTotals.beforeTax}${splitTotals.estimated ? "" : " before tax"}`
    : reviews?.[0].model.placeVerb ?? "";
  const placingLabel = splitTotals ? "Placing orders…" : "Placing order…";
  return <>
    <ShopView model={shopModel} section={section} sharedCart={!attempt && !shared?.draft} details={{
      open: detailsFrom !== null,
      onOpenChange: open => {
        setDetailsFrom(open ? "shop" : null);
        if (!open && detailsFrom === "review") void openReview();
      },
    }}
      brandHeading={(group, { anchor, order }) => <PortalBrandHeading order={order} name={group.product} alias={group.alias} facts={group.facts} card thumbClass="aspect-[3/2] h-auto w-24 shrink-0 md:w-full [&>img]:object-cover" anchor={anchor} brand={group.brand} scope={scope} />} quantities={qty} quantityErrors={qtyErrors} locked={locked} disabled={disabled} preparing={busy === "quoting"}
      controls={{
        quantity: (id, value) => setQty(prev => ({ ...prev, [id]: value })),
        offer: (id, value) => setOffers(prev => ({ ...prev, [id]: value })),
        shipWith: (from, shipsFrom) => setShipWith(prev => ({ ...prev, [from]: shipsFrom })),
        shipTo: shipToId => setFields(prev => ({ ...prev, shipToId })),
        requestedDate: value => setFields(prev => ({ ...prev, requestedShipDate: value || null })),
        po: poNumber => setFields(prev => ({ ...prev, poNumber })),
        note: note => setFields(prev => ({ ...prev, note })),
        saveDraft: () => { void run("draft"); }, review: () => { void openReview(); },
        suggest: shipsFrom => {
          const fill = suggestions(qty, offers, shipsFrom, currentSuggestions);
          setQty(prev => ({ ...prev, ...Object.fromEntries(fill.map(s => [s.skuId, String(s.qty)])) }));
          setOffers(prev => ({ ...prev, ...Object.fromEntries(fill.map(s => [s.skuId, s.releaseId])) }));
        },
        fill: shipsFrom => setQty(prev => ({ ...prev, ...Object.fromEntries(Object.entries(fillPallet(catalog, shipsFrom, palletRules, shipWith)).map(([id, n]) => [id, String(n)])) })),
      }}
      messages={<>
        {section === "pre-order" && suggestionResult.cart === suggestionCart && suggestionResult.error && E.info(`${suggestionResult.error} Reload the page to refresh suggested quantities. You can still enter quantities yourself.`, "alert")}
        {!fulfillmentSource && E.info("The brewery has not set where orders ship from. Contact them before ordering.")}
        {/* Without this the buyer's own cart seems lost. */}
        {rest && !attempt && !conflict && (lines?.length === 0
          ? <>{E.polite("This cart was left from an earlier order and is empty now. Beer you add here stays out of your own cart.")}<Button type="button" onClick={() => reload(!draftId)}>Open your cart</Button></>
          : E.polite("This cart is left from an earlier order that was not fully sent. To open your own cart, place it or set its quantities to 0."))}
        {gone.length > 0 && E.polite(`Left from an earlier order, but not for sale now: ${gone.join(", ")}.`)}
        {/* After a reorder this may be the only sign that beer was left out, so it is scrolled to. */}
        {dropped.removed.length || opening.reordered?.skipped.length || opening.reordered?.unavailable.length ? <div ref={opening.reordered && intoView} className="flex scroll-mb-24 flex-col gap-3">
          {opening.reordered?.unavailable.length ? E.info(`Not added from ${opening.reordered.orderNo}: ${opening.reordered.unavailable.join(", ")}. Check availability and pre-order limits.`, "alert") : null}
          {/* A cart that kept nothing has no remaining quantities to review. */}
          {dropped.removed.length ? E.info(cartLines(opening.qty)?.length === 0 ? `None of these can be ordered now: ${dropped.removed.join(", ")}.` : `Removed unavailable or unpriced items: ${dropped.removed.join(", ")}. Review the remaining quantities.`, "alert") : null}
          {opening.reordered?.skipped.length ? E.info(`Not added from ${opening.reordered.orderNo}: ${opening.reordered.skipped.join(", ")}. Here you can order whole quantities up to ${MAX_LINE_QTY}. For anything else, contact the brewery.`, "alert") : null}
        </div> : null}
        {dropped.releasesClosed.length ? E.info(`The release you chose has closed for ${dropped.releasesClosed.join(", ")}. Check where each now orders from and the requested date.`, "alert") : null}
        {!lines && E.info(`Enter whole quantities from 0 to ${MAX_LINE_QTY}. For a larger order, contact the brewery.`, "alert")}
        {dateError && <div ref={detailsFrom === null ? intoView : undefined} className="scroll-mb-24">
          {E.info(`${dateError} Change it under delivery details.`, "alert")}
        </div>}
        {/* An empty cart is where every buyer starts, so it is a hint; a cart with lines and no ship-to is an alert. */}
        {missingInput && (lines?.length ? E.info(missingInput, "alert") : E.polite(missingInput))}
        {unavailable.length > 0 && E.info(`Pending request contains packages no longer in the catalog: ${unavailable.map(line => `${line.skuId} × ${line.qty}`).join(", ")}. Retry retains the original quantities.`, "alert")}
        {feedback}
      </>} />
    {/* Unmount Review when handing off to Delivery. A fast requote can otherwise reopen the
        phone sheet during its exit animation, with the new backdrop above the old sheet. */}
    {detailsFrom !== "review" && <CommandForm open={review && reviews !== null} onOpenChange={open => { if (!open) backToEdit(); }} title={reviews && reviews.length > 1 ? `Review ${reviews.length} orders` : "Review order"}
      // Several orders are placed together, by one button.
      footer={reviews && E.pin(<ReviewOrderFooter label={busy === "sending" ? placingLabel : placeLabel}
        disabled={disabled || quantityEdit !== null} submitting={busy === "sending"} onBack={backToEdit} onPlace={() => { void run("submit"); }} />)}>
      {reviews?.map(({ order, title, model }, index) => <Fragment key={order.shipsFrom}>
        {reviews.length > 1 ? E.group(title) : null}
        <ReviewOrderView model={model} locked={locked} quantityEdit={quantityEdit} onEditQuantity={setQuantityEdit}
          onQuantity={(id, value) => { setQty(prev => ({ ...prev, [id]: value })); backToEdit(); }}
          onChangeDetails={() => { backToEdit(); setDetailsFrom("review"); }} messages={index === reviews.length - 1 ? feedback : undefined} />
      </Fragment>)}
      {splitTotals ? <section aria-label="Combined order totals" className="flex flex-col border-t py-3">
        {E.group(`Total for ${splitTotals.count} orders`)}
        {E.fld("Before tax", splitTotals.beforeTax)}
        {splitTotals.estimated ? E.fld("Estimated total", splitTotals.estimated) : E.info("Tax is pending. Your invoices will show the final tax and total.")}
      </section> : null}
    </CommandForm>}
  </>;
}

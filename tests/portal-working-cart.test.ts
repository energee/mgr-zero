// Browser-persistent working cart (#710): the unsaved Shop cart survives a
// reload or navigation in localStorage, scoped to one buyer, customer account
// and brewery, for at most seven days.
import { describe, expect, it } from "vitest";

import { clearWorkingCart, keepCart, openPortalCart, openWorkingCart, saveWorkingCart as keepWorkingCart, WORKING_CART_TTL_MS, workingCartKey } from "@/lib/portal-cart";

const scope = { actorId: "00000000-0000-4000-8000-000000000001", customerId: "00000000-0000-4000-8000-000000000002", breweryId: "00000000-0000-4000-8000-000000000003" };
const items = [{ skuId: "sku-ipa", name: "IPA 1/2 bbl" }, { skuId: "sku-lager", name: "Lager 1/6 bbl" }];
const shipTos = [{ id: "ship-1" }, { id: "ship-2" }];
const fields = { shipToId: "ship-2", poNumber: "PO-7", note: "Back door", requestedShipDate: "2026-10-20" };
const NOW = 1_800_000_000_000;
/** Keeps a cart as the page would. */
function saveWorkingCart(store: Parameters<typeof keepWorkingCart>[0], scoped: Parameters<typeof keepWorkingCart>[1], { stagedBy, leftSince, ...cart }: Parameters<typeof keepCart>[0] & { stagedBy?: string; leftSince?: number }, catalog: { skuId: string; name: string }[], now?: number) {
  return keepWorkingCart(store, scoped, { ...keepCart(cart, catalog), stagedBy, leftSince }, now);
}
const restoreWorkingCart = (...args: Parameters<typeof openWorkingCart>) => openWorkingCart(...args).working;

function memory() {
  const values = new Map<string, string>();
  return { values, storage: () => ({ getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), removeItem: (k: string) => void values.delete(k) }) };
}

describe("portal working cart (#710)", () => {
  it("round-trips fields and raw quantities", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3", "sku-lager": "" } }, items, NOW);
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW + 1000)).toEqual({ fields, qty: { "sku-ipa": "3" }, offers: {}, shipWith: {}, removed: [], releasesClosed: [] });
  });

  it("keeps the release a line orders from; stock lines keep none", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3", "sku-lager": "1" }, offers: { "sku-ipa": "release-1", "sku-lager": "" } }, items, NOW);
    const offered = [{ ...items[0], releases: [{ releaseId: "release-1" }] }, items[1]];
    expect(restoreWorkingCart(storage, scope, offered, shipTos, NOW)).toMatchObject({ offers: { "sku-ipa": "release-1" }, releasesClosed: [] });
  });

  it("names a line whose release closed since the cart was kept, and drops that release, as a draft does", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3", "sku-lager": "0" }, offers: { "sku-ipa": "release-1", "sku-lager": "release-2" } }, items, NOW);
    const restored = restoreWorkingCart(storage, scope, [{ ...items[0], releases: [] }, items[1]], shipTos, NOW);
    expect(restored?.releasesClosed).toEqual(["IPA 1/2 bbl"]);
    expect(restored?.offers).toEqual({});
    expect(restored?.qty).toEqual({ "sku-ipa": "3", "sku-lager": "0" });
  });

  it("keeps the buyer's Ship with choices", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" }, shipWith: { "": "2026-12-14", "2026-12-07": "2026-12-14" } }, items, NOW);
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)?.shipWith).toEqual({ "": "2026-12-14", "2026-12-07": "2026-12-14" });
  });

  it("is scoped to buyer, customer account and brewery", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" } }, items, NOW);
    expect(restoreWorkingCart(storage, { ...scope, customerId: "00000000-0000-4000-8000-000000000009" }, items, shipTos, NOW)).toBeNull();
    expect(restoreWorkingCart(storage, { ...scope, actorId: "00000000-0000-4000-8000-000000000009" }, items, shipTos, NOW)).toBeNull();
    expect(restoreWorkingCart(storage, { ...scope, breweryId: "00000000-0000-4000-8000-000000000009" }, items, shipTos, NOW)).toBeNull();
    expect(workingCartKey(scope)).toBe(`mgr-portal-cart:${scope.actorId}:${scope.customerId}:${scope.breweryId}`);
  });

  it("expires after seven days and removes the stale entry", () => {
    const { storage, values } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" } }, items, NOW);
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW + WORKING_CART_TTL_MS)).not.toBeNull();
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW + WORKING_CART_TTL_MS + 1)).toBeNull();
    expect(values.size).toBe(0);
  });

  it("keeps a draft's unsaved edits apart from the cart, until that draft is saved again (#2515)", () => {
    const { storage } = memory();
    const draft = { ...scope, draft: { id: "draft-1", version: "v1" } };
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" } }, items, NOW);
    saveWorkingCart(storage, draft, { fields, qty: { "sku-ipa": "8" } }, items, NOW);
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)?.qty).toEqual({ "sku-ipa": "3" });
    expect(restoreWorkingCart(storage, draft, items, shipTos, NOW)?.qty).toEqual({ "sku-ipa": "8" });
    // Saved from another browser since: the newer draft wins over edits made on the old one.
    expect(restoreWorkingCart(storage, { ...draft, draft: { id: "draft-1", version: "v2" } }, items, shipTos, NOW)).toBeNull();
    // Looking at another version, as browser Back can, deletes nothing.
    expect(restoreWorkingCart(storage, draft, items, shipTos, NOW)?.qty).toEqual({ "sku-ipa": "8" });
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)?.qty).toEqual({ "sku-ipa": "3" });
  });

  it("clears the saved cart", () => {
    const { storage, values } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" } }, items, NOW);
    clearWorkingCart(storage, scope);
    expect(values.size).toBe(0);
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)).toBeNull();
  });

  it("drops packages no longer in the catalog and returns their names", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3", "sku-lager": "2" } }, items, NOW);
    expect(restoreWorkingCart(storage, scope, [items[0]], shipTos, NOW)).toEqual({ fields, qty: { "sku-ipa": "3" }, offers: {}, shipWith: {}, removed: ["Lager 1/6 bbl"], releasesClosed: [] });
  });

  it("falls back to the default ship-to when the saved one is gone", () => {
    const { storage } = memory();
    saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" } }, items, NOW);
    expect(restoreWorkingCart(storage, scope, items, [{ id: "ship-1", is_default: true }], NOW)?.fields.shipToId).toBe("ship-1");
  });

  it("treats unreadable contents as no saved cart", () => {
    const { storage, values } = memory();
    values.set(workingCartKey(scope), "{not json");
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)).toBeNull();
    values.set(workingCartKey(scope), JSON.stringify({ savedAt: NOW, lines: "nope" }));
    expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)).toBeNull();
  });

  it("never throws when storage is missing or throws", () => {
    const missing = () => { throw new ReferenceError("localStorage is not defined"); };
    const broken = () => ({ getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); }, removeItem: () => { throw new Error("denied"); } });
    for (const storage of [missing, broken]) {
      expect(() => saveWorkingCart(storage, scope, { fields, qty: { "sku-ipa": "3" } }, items, NOW)).not.toThrow();
      expect(restoreWorkingCart(storage, scope, items, shipTos, NOW)).toBeNull();
      expect(() => clearWorkingCart(storage, scope)).not.toThrow();
    }
  });
});

describe("the unsent rest of split drafts (#2871)", () => {
  const draftA = { id: "draft-a", version: "v1" };
  const draftB = { id: "draft-b", version: "v1" };
  const cart = (poNumber: string, qty: Record<string, string>) => ({ fields: { ...fields, poNumber }, qty });
  type Store = ReturnType<Parameters<typeof openPortalCart>[0]["browser"]>;
  function browser(): Store {
    const values = new Map<string, string>();
    return {
      getItem: k => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v), removeItem: k => void values.delete(k),
      key: i => [...values.keys()][i] ?? null, get length() { return values.size; },
    };
  }
  const blocked = () => { throw new Error("blocked"); };
  function orderNow(store: () => Store, { tab = browser, scoped = scope, catalog = items, now = NOW }: { tab?: () => Store; scoped?: typeof scope; catalog?: Parameters<typeof openPortalCart>[3]; now?: number } = {}) {
    const { cart, gone } = openPortalCart({ tab, browser: store }, scoped, { attempt: null }, catalog, shipTos, now);
    return { po: cart?.working?.fields.poNumber, qty: cart?.working?.qty, releasesClosed: cart?.working?.releasesClosed, gone };
  }
  /** Two split drafts with beer left, beside the buyer's own cart. B was set aside first, and A was changed last. */
  function kept() {
    const store = browser();
    saveWorkingCart(() => store, scope, cart("Own", { "sku-ipa": "9" }), items, NOW);
    saveWorkingCart(() => store, { ...scope, draft: draftA }, { ...cart("A", { "sku-ipa": "3" }), leftSince: NOW - 1000 }, items, NOW);
    saveWorkingCart(() => store, { ...scope, draft: draftB }, { ...cart("B", { "sku-lager": "2" }), leftSince: NOW - 2000 }, items, NOW - 500);
    return store;
  }

  it("opens the one set aside first, then the next, then the buyer's own cart", () => {
    const store = kept();
    expect(orderNow(() => store)).toMatchObject({ po: "B", qty: { "sku-lager": "2" } });
    clearWorkingCart(() => store, { ...scope, draft: draftB });
    expect(orderNow(() => store)).toMatchObject({ po: "A" });
    clearWorkingCart(() => store, { ...scope, draft: draftA });
    expect(orderNow(() => store)).toMatchObject({ po: "Own" });
  });

  it("does not open a draft's unsaved edits as unsent beer", () => {
    const store = browser();
    saveWorkingCart(() => store, { ...scope, draft: draftA }, cart("A", { "sku-ipa": "3" }), items, NOW);
    expect(orderNow(() => store).qty).toBeUndefined();
  });

  it("is removed seven days after its last change", () => {
    const store = kept();
    expect(orderNow(() => store, { now: NOW - 500 + WORKING_CART_TTL_MS })).toMatchObject({ po: "B" });
    expect(orderNow(() => store, { now: NOW - 499 + WORKING_CART_TTL_MS })).toMatchObject({ po: "A", gone: [] });
    expect(store.getItem(workingCartKey({ ...scope, draft: draftB }))).toBeNull();
  });

  it("names beer that is no longer sold and opens the next cart when nothing else is left of it, but keeps it in case it is sold again", () => {
    const store = kept();
    expect(orderNow(() => store, { catalog: [items[0]] })).toMatchObject({ po: "A", gone: ["Lager 1/6 bbl"] });
    expect(orderNow(() => store)).toMatchObject({ po: "B", qty: { "sku-lager": "2" }, gone: [] });
  });

  it("passes over one whose beer was taken out, without naming beer that is no longer sold", () => {
    const store = kept();
    openPortalCart({ tab: browser, browser: () => store }, scope, { attempt: null }, items, shipTos, NOW).cart!.save(keepCart(cart("B", { "sku-lager": "0" }), items));
    expect(orderNow(() => store, { catalog: [items[0]] })).toMatchObject({ po: "A", gone: [] });
  });

  it("names beer whose release has closed", () => {
    const store = browser();
    saveWorkingCart(() => store, { ...scope, draft: draftA }, { ...cart("A", { "sku-ipa": "3" }), offers: { "sku-ipa": "release-1" }, leftSince: NOW }, items, NOW);
    expect(orderNow(() => store)).toMatchObject({ qty: { "sku-ipa": "3" }, releasesClosed: ["IPA 1/2 bbl"] });
  });

  it.each(["actorId", "customerId", "breweryId"] as const)("is never shown for another %s in the same browser", key => {
    const store = kept();
    expect(orderNow(() => store, { scoped: { ...scope, [key]: "00000000-0000-4000-8000-000000000009" } })).toMatchObject({ po: undefined, gone: [] });
    expect(orderNow(() => store)).toMatchObject({ po: "B" });
  });

  it("starts empty when the browser blocks storage", () => {
    expect(orderNow(blocked, { tab: blocked })).toMatchObject({ qty: undefined, gone: [] });
  });

  it("moves what an earlier version left in the tab, once", () => {
    const tab = browser(); const store = browser();
    saveWorkingCart(() => store, scope, cart("Own", { "sku-ipa": "9" }), items, NOW);
    saveWorkingCart(() => tab, scope, cart("Tab", { "sku-lager": "2" }), items, NOW);
    const copy = tab.getItem(workingCartKey(scope))!;
    expect(orderNow(() => store, { tab: () => tab })).toMatchObject({ po: "Tab", qty: { "sku-lager": "2" } });
    expect(tab.getItem(workingCartKey(scope))).toBeNull();
    // A duplicated tab holds the same one.
    tab.setItem(workingCartKey(scope), copy);
    orderNow(() => store, { tab: () => tab });
    expect(store.length).toBe(2);
  });

  it("stays in the tab while the browser cannot take it", () => {
    const tab = browser();
    saveWorkingCart(() => tab, scope, cart("Tab", { "sku-lager": "2" }), items, NOW);
    orderNow(blocked, { tab: () => tab });
    expect(tab.getItem(workingCartKey(scope))).not.toBeNull();
  });

  it("never offers beer again that may be ordered, even when the browser's storage is full", () => {
    const store = browser();
    const draft = { ...scope, draft: draftA };
    const whole = keepCart(cart("A", { "sku-ipa": "3", "sku-lager": "2" }), items);
    keepWorkingCart(() => store, draft, whole, NOW);
    const opened = openWorkingCart(() => store, draft, items, shipTos, NOW);
    store.setItem = () => { throw new Error("full"); };
    opened.stage({ requestId: "r1", purpose: "submit", fields: { lines: [{ skuId: "sku-ipa", qty: 3 }] } } as Parameters<typeof opened.stage>[0], whole);
    expect(store.length).toBe(0);
  });
});

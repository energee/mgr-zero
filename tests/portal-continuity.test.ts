import { describe, expect, it } from "vitest";
import { addReorder, cartLines, reconcilePortalOrder, reorderFrom, reorderNotice, restorePortalAttempt, storePortalAttempt, portalAttemptKey } from "@/lib/portal-cart";
const id = "11111111-1111-4111-8111-111111111111";
const scope = { actorId: id, customerId: id, breweryId: id };
const fields = { shipToId: id, poNumber: "", note: "", requestedShipDate: null, lines: [{ skuId: id, qty: 2 }] };
const attempt = { scope, requestId: id, command: "portal_create_order", input: { ...fields, expectedIdentity: { actorId: id, customerId: id } }, purpose: "submit", fields };
describe("portal continuity", () => {
  const catalog = ["pils", "ipa", "stout"].map(skuId => ({
    skuId, name: skuId, product: skuId, unitPriceCents: 100, badge: "in",
    releases: [{ releaseId: "release-1", shipsFrom: "2030-01-01", ordersCloseOn: null, badge: "low" }],
  }));
  it("rejects invalid quantities instead of silently dropping them", () => {
    expect(cartLines({ [id]: "2" })).toEqual([{ skuId: id, qty: 2 }]);
    for (const qty of ["-1", "1.5", "Infinity", "bad"]) expect(cartLines({ [id]: qty })).toBeNull();
    expect(cartLines({ [id]: "" })).toEqual([]);
  });
  it("takes a reorder's lines and ship-to, but not its old PO, note or date", () => {
    const saved = { order: { id, order_no: 5, status: "draft", ship_to_id: id, po_number: "old", note: "old note", requested_ship_date: "2020-01-01" }, lines: [{ id, sku_id: id, qty_ordered: 2 }, { id: "removed-line", sku_id: "removed", qty_ordered: 3, skus: { name: "Old lager" } }] };
    expect(reorderFrom(saved, [{ skuId: id }], [{ id }])).toEqual({ orderNo: "ORD-0005", shipToId: id, lines: [{ skuId: id, qty: 2 }], removed: ["Old lager"] });
    // The old ship-to is gone, so the cart keeps its own.
    expect(reorderFrom(saved, [{ skuId: id }], []).shipToId).toBeNull();
    expect(reconcilePortalOrder(saved, [{ skuId: id }], [{ id }]).fields.poNumber).toBe("old");
    expect(() => reconcilePortalOrder({ ...saved, order: { ...saved.order, status: "submitted" } }, [], [])).toThrow(/draft/);
  });
  it("adds a reorder to the cart, keeping the larger quantity, so adding it twice changes nothing (#2515)", () => {
    const lines = [{ skuId: "pils", qty: 4 }, { skuId: "ipa", qty: 1 }, { skuId: "stout", qty: 2 }];
    // Stout was taken out of the cart, so it does not go back on the pre-order it was on; Pils is still on one.
    const once = addReorder({ qty: { pils: "1", ipa: "3", stout: "0", keg: "1" }, offers: { pils: "release-1", stout: "release-2" } }, lines, catalog);
    expect(once).toEqual({ qty: { pils: "4", ipa: "3", stout: "2", keg: "1" }, offers: { pils: "release-1" }, added: 5, skipped: [], unavailable: [] });
    expect(addReorder(once, lines, catalog)).toEqual({ ...once, added: 0 });
    // A quantity still being corrected stays for the buyer to fix.
    for (const typed of ["x", "1.5"]) expect(addReorder({ qty: { pils: typed }, offers: {} }, [lines[0]], catalog)).toMatchObject({ qty: { pils: typed }, added: 0, skipped: ["pils"] });
    // A cleared box orders none.
    expect(addReorder({ qty: { pils: "" }, offers: {} }, [lines[0]], catalog)).toMatchObject({ qty: { pils: "4" }, added: 4 });
  });
  it("skips an old quantity the portal cannot order, and leaves the cart's own line alone (#2515)", () => {
    const lines = [{ skuId: "pils", qty: 2.5 }, { skuId: "ipa", qty: 1200 }, { skuId: "stout", qty: 3 }];
    expect(addReorder({ qty: { pils: "2" }, offers: { pils: "release-1" } }, lines, catalog))
      .toEqual({ qty: { pils: "2", stout: "3" }, offers: { pils: "release-1" }, added: 3, skipped: ["pils", "ipa"], unavailable: [] });
  });
  it.each([0, 0.09, 0.15])("uses the next release when the buyer's %s bbl cannot cover two cases (#2922)", limitLeftBbl => {
    const capped = { ...catalog[0].releases[0], batchId: "first", bblPerUnit: 0.1, limitLeftBbl };
    const later = { ...capped, releaseId: "later", batchId: "next", limitLeftBbl: 0.2 };
    const items = [{ ...catalog[0], badge: "out", releases: [capped, later] }];
    expect(addReorder({ qty: {}, offers: {} }, [{ skuId: "pils", qty: 2 }], items))
      .toMatchObject({ added: 2, offers: { pils: "later" } });
  });

  it("shares the buyer's limit across cart and reorder lines without counting held units twice (#2922)", () => {
    const items = catalog.map(item => ({ ...item, badge: null, releases: [{
      ...item.releases[0], releaseId: item.skuId, batchId: "same", bblPerUnit: 0.16666667, limitLeftBbl: 1,
    }] }));
    const cart = { qty: { pils: "2", ipa: "1" }, offers: { pils: "pils", ipa: "ipa" } };
    const lines = [{ skuId: "pils", qty: 5 }, { skuId: "stout", qty: 1 }];
    expect(addReorder(cart, lines, items)).toMatchObject({ qty: { pils: "5", ipa: "1" }, added: 3, offers: cart.offers });
  });

  it("does not flag an unavailable offer when the cart already holds the requested quantity (#2922)", () => {
    const cart = { qty: { pils: "4" }, offers: {} };
    const lines = [{ skuId: "pils", qty: 4 }];
    const result = addReorder(cart, lines, [{ ...catalog[0], badge: "out", releases: [] }]);
    expect(reorderNotice({ orderNo: "ORD-0005", lines, removed: [] }, result)).toBe("Everything from ORD-0005 is already in your cart.");
  });

  it("says everything is in the cart only when it is (#2515)", () => {
    const reorder = { orderNo: "ORD-0005", lines: [{}], removed: [] as string[] };
    const unchanged = { added: 0, skipped: [], unavailable: [] };
    expect(reorderNotice(reorder, unchanged)).toBe("Everything from ORD-0005 is already in your cart.");
    expect(reorderNotice({ ...reorder, removed: ["Old lager"] }, unchanged)).toBe("Everything you can still order from ORD-0005 is already in your cart.");
    // The cart names what was skipped, so there is nothing else to say.
    expect(reorderNotice(reorder, { ...unchanged, skipped: ["pils"] })).toBeNull();
    expect(reorderNotice(reorder, { ...unchanged, added: 2, skipped: ["pils"] })).toBe("Added 2 items from ORD-0005.");
  });
  it("gives a draft a new version when its order changes, not when something on it is renamed (#2515)", () => {
    const line = { id, sku_id: id, qty_ordered: 2, release_id: null, skus: { name: "Pils" } };
    const other = { ...line, id: "other-line", sku_id: "other", skus: { name: "Stout" } };
    const saved = { order: { id, order_no: 5, status: "draft", ship_to_id: id, po_number: "PO-1", note: null, requested_ship_date: null }, lines: [line, other] };
    const version = (over: Partial<typeof saved>) => reconcilePortalOrder({ ...saved, ...over }, [], []).version;
    // A rename can also change the order the lines are read in.
    expect(version({ lines: [{ ...other, skus: { name: "A stout" } }, line] })).toBe(version({}));
    expect(version({ lines: [{ ...line, qty_ordered: 3 }, other] })).not.toBe(version({}));
    expect(version({ order: { ...saved.order, po_number: "PO-2" } })).not.toBe(version({}));
    expect(version({ lines: [{ ...line, id: "saved-again" }, other] })).not.toBe(version({}));
    // Keep even lines no longer offered: the concurrency check covers the whole saved draft.
    expect(reconcilePortalOrder(saved, [], []).expectedLines).toEqual({ [id]: 2, "other-line": 2 });
  });
  it("keeps a draft line's release while it is still offered", () => {
    const release = "22222222-2222-4222-8222-222222222222";
    const saved = { order: { id, order_no: 5, status: "draft", ship_to_id: id, po_number: null, note: null, requested_ship_date: null }, lines: [{ id, sku_id: id, qty_ordered: 2, release_id: release }] };
    const offered = [{ skuId: id, releases: [{ releaseId: release }] }];
    expect(reconcilePortalOrder(saved, offered, [{ id }]).fields.lines).toEqual([{ skuId: id, qty: 2, releaseId: release }]);
    expect(reconcilePortalOrder(saved, offered, [{ id }]).releasesClosed).toEqual([]);
    // The release closed since: the line drops it, and the buyer is told which package changed.
    const closed = reconcilePortalOrder({ ...saved, lines: [{ ...saved.lines[0], skus: { name: "Stout case" } }] }, [{ skuId: id, releases: [] }], [{ id }]);
    expect(closed.fields.lines).toEqual([{ skuId: id, qty: 2 }]);
    expect(closed.releasesClosed).toEqual(["Stout case"]);
  });
  it("restores only a validated exact attempt in the same actor/customer/brewery scope", () => {
    expect(restorePortalAttempt(JSON.stringify(attempt), scope)).toEqual(attempt);
    expect(() => restorePortalAttempt(JSON.stringify(attempt), { ...scope, actorId: "other" })).toThrow();
    expect(() => restorePortalAttempt(JSON.stringify({ ...attempt, command: "ship_order" }), scope)).toThrow();
    expect(() => restorePortalAttempt("broken", scope)).toThrow();
    expect(portalAttemptKey(scope)).not.toBe(portalAttemptKey({ ...scope, customerId: "other" }));
  });
  it("does not allow sending when recovery storage fails", () => {
    expect(() => storePortalAttempt({ setItem() { throw new Error("quota"); } }, attempt as never)).toThrow(/recovery/);
  });
});

import { executePortalAttempt } from "@/lib/portal-cart";
it("reload retries the persisted submit directly after a lost response", async () => {
  let raw: string | null = null;
  const storage = { setItem(_key: string, value: string) { raw = value; }, removeItem() { raw = null; } };
  const sent: { name: string; requestId: string }[] = [];
  const send = async (_b: string, name: string, _i: unknown, requestId: string) => {
    expect(raw).not.toBeNull();
    sent.push({ name, requestId });
    if (name === "portal_submit_order") throw new Error("response lost");
    return { order_id: id };
  };
  await expect(executePortalAttempt(attempt as never, storage, send, () => {})).rejects.toThrow("response lost");
  const restored = restorePortalAttempt(raw, scope)!;
  expect(restored.command).toBe("portal_submit_order");
  await executePortalAttempt(restored, storage, async (_b, name, _i, requestId) => { sent.push({ name, requestId }); return { order_id: id }; }, () => {});
  expect(sent.map(s => s.name)).toEqual(["portal_create_order", "portal_submit_order", "portal_submit_order"]);
  expect(sent[1].requestId).toBe(sent[2].requestId);
  expect(raw).toBeNull();
});
// The Shop retires the browser-wide working cart in onStage (#710 review):
// that is only safe if the exact request is already durable and not yet sent.
it("stages each request durably before sending it", async () => {
  const events: string[] = [];
  const storage = { setItem() { events.push("store"); }, removeItem() {} };
  await executePortalAttempt(attempt as never, storage, async () => { events.push("send"); return { order_id: id }; }, () => events.push("stage"));
  expect(events.slice(0, 3)).toEqual(["store", "stage", "send"]);
});
it("reload retries the identical create and never sends when persistence fails", async () => {
  let raw: string | null = null;
  const storage = { setItem(_key: string, value: string) { raw = value; }, removeItem() { raw = null; } };
  await expect(executePortalAttempt(attempt as never, storage, async () => { throw new Error("lost"); }, () => {})).rejects.toThrow("lost");
  expect(restorePortalAttempt(raw, scope)).toEqual(attempt);
  let sent = false;
  await expect(executePortalAttempt(attempt as never, { ...storage, setItem() { throw new Error("quota"); } }, async () => { sent = true; }, () => {})).rejects.toThrow(/recovery/);
  expect(sent).toBe(false);
});
import { canRetireCommandFailure } from "@/lib/commands/failure";
it("keeps identity when an uncertain create retry is rate-limited or loses access", () => {
  for (const status of [400, 403, 408, 429, 500]) expect(canRetireCommandFailure(status, true)).toBe(false);
  for (const status of [401, 408, 429, 500]) expect(canRetireCommandFailure(status, false)).toBe(false);
  expect(canRetireCommandFailure(409, false, "context_changed")).toBe(false);
  expect(canRetireCommandFailure(409, false, "conflict")).toBe(true);
  expect(canRetireCommandFailure(400, false)).toBe(true);
});
it("restores an exact quoted submit without rebuilding the reviewed fields", () => {
  const quoted = { ...attempt, command: "portal_submit_quote", input: { quoteId: id, expectedIdentity: { actorId: id, customerId: id } } };
  expect(restorePortalAttempt(JSON.stringify(quoted), scope)).toEqual(quoted);
  expect(() => restorePortalAttempt(JSON.stringify({ ...quoted, input: { ...quoted.input, quoteId: "other" } }), scope)).toThrow();
});
it("keeps the create recovery when saving the next submit stage fails", async () => {
  let raw: string | null = null;
  let writes = 0;
  const sent: string[] = [];
  await expect(executePortalAttempt(attempt as never, {
    setItem(_key, value) { if (++writes === 2) throw new Error("quota"); raw = value; },
    removeItem() { raw = null; },
  }, async (_b, name) => { sent.push(name); return { order_id: id }; }, () => {})).rejects.toThrow(/recovery/);
  expect(sent).toEqual(["portal_create_order"]);
  expect(restorePortalAttempt(raw, scope)?.requestId).toBe(id);
  for (const key of ["actorId", "customerId", "breweryId"] as const) {
    expect(() => restorePortalAttempt(raw, { ...scope, [key]: "22222222-2222-4222-8222-222222222222" })).toThrow();
  }
});

import { cartActionsDisabled } from "@/lib/portal-cart";
it("disables fresh actions without an explicit fulfillment source", () => {
  expect(cartActionsDisabled({ hasSource: false, busy: false, shipToId: id, lineCount: 1 })).toBe(true);
  expect(cartActionsDisabled({ hasSource: true, busy: false, shipToId: id, lineCount: 1 })).toBe(false);
  expect(cartActionsDisabled({ hasSource: true, busy: true, shipToId: id, lineCount: 1 })).toBe(true);
});

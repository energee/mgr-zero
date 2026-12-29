import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import type * as CommandClient from "@/lib/commands/client";

// Keep the live adapter's state between renders without a browser. Commands
// below model transport outcomes; no database behavior is replaced here.
const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[], effects: [] as (() => void)[] }));
const transport = vi.hoisted(() => ({ send: vi.fn(), push: vi.fn(), toast: vi.fn() }));
vi.mock("react", async original => ({
  ...await original<typeof ReactModule>(),
  useSyncExternalStore: () => true,
  useEffect: (effect: () => void, deps: unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.values[index] as unknown[] | undefined;
    if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) hooks.effects.push(effect);
    hooks.values[index] = deps;
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [hooks.values[index], (next: unknown) => {
      hooks.values[index] = typeof next === "function" ? next(hooks.values[index]) : next;
    }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: transport.push }) }));
vi.mock("sonner", () => ({ toast: { success: transport.toast } }));
vi.mock("@/lib/commands/client", async original => ({ ...await original<typeof CommandClient>(), command: transport.send }));

import { Cart } from "@/app/(portal)/portal/cart";
import { CommandResponseError } from "@/lib/commands/client";
import { portalAttemptKey, reconcilePortalOrder, restorePortalAttempt, restoreWorkingCart, saveWorkingCart, workingCartKey, type PortalFields } from "@/lib/portal-cart";
import type { ShopView } from "@/components/mgr/views/shop";

const scope = { actorId: "00000000-0000-4000-8000-000000000001", customerId: "00000000-0000-4000-8000-000000000002", breweryId: "00000000-0000-4000-8000-000000000003" };
const shipTo = "00000000-0000-4000-8000-000000000004";
const orderId = "00000000-0000-4000-8000-000000000005";
const stockId = "00000000-0000-4000-8000-000000000006";
const laterId = "00000000-0000-4000-8000-000000000007";
const releaseId = "00000000-0000-4000-8000-000000000008";
const items = [
  { skuId: stockId, name: "Pils", product: "Pils", unitPriceCents: 100, badge: "in", releases: [] },
  { skuId: laterId, name: "IPA", product: "IPA", unitPriceCents: 100, badge: null, releases: [{ releaseId, shipsFrom: "2026-12-20", ordersCloseOn: null, badge: "in", fromBatch: true }] },
];
const shipTos = [{ id: shipTo, label: "Dock", country: "US" }];
const fields = { shipToId: shipTo, poNumber: "PO-7", note: "Back door", requestedShipDate: null, lines: [{ skuId: stockId, qty: 2 }, { skuId: laterId, qty: 3, releaseId }] };
const props: ComponentProps<typeof Cart> = { items, shipTos, scope, fulfillmentSource: { id: "source", name: "Brewery" }, today: "2026-12-12", initial: { fields, draftId: orderId, removed: [] } };

type MemoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function storage(): MemoryStorage {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
let session: MemoryStorage;
let local: MemoryStorage;

function render(input = props) {
  hooks.cursor = 0;
  const ready = Cart(input) as ReactElement<ComponentProps<typeof Cart>>;
  // React remounts ReadyCart on a new key, preserving only Cart's own hooks.
  const keySlot = hooks.cursor++;
  if (hooks.values[keySlot] !== ready.key) {
    hooks.values.length = keySlot;
    hooks.values.push(ready.key);
  }
  const tree = (ready.type as (props: ComponentProps<typeof Cart>) => ReactElement<{ children: ReactElement[] }>)(ready.props);
  for (const effect of hooks.effects.splice(0)) effect();
  return { tree, shop: tree.props.children[0] as ReactElement<ComponentProps<typeof ShopView>>, dialog: tree.props.children[1] as ReactElement<{ open: boolean }> };
}

function find(node: ReactNode, predicate: (props: Record<string, unknown>) => boolean): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) { const found = find(child, predicate); if (found) return found; }
  } else if (isValidElement<Record<string, unknown>>(node)) {
    if (predicate(node.props)) return node;
    for (const key of ["children", "messages", "footer"]) { const found = find(node.props[key] as ReactNode, predicate); if (found) return found; }
  }
}

async function retry(input = props) {
  const button = find(render(input).tree, p => p.children === "Retry order request")!;
  await (button.props.onClick as () => Promise<void>)();
}

async function place(input = props) {
  render(input).shop.props.controls!.review!();
  await vi.waitFor(() => expect(render(input).dialog.props.open).toBe(true));
  const footer = find(render(input).tree, p => typeof p.onPlace === "function")!;
  (footer.props.onPlace as () => void)();
}

beforeEach(() => {
  hooks.cursor = 0; hooks.values = []; hooks.effects = [];
  transport.send.mockReset(); transport.push.mockReset(); transport.toast.mockReset();
  session = storage(); local = storage();
  vi.stubGlobal("sessionStorage", session); vi.stubGlobal("localStorage", local);
});
afterEach(() => vi.unstubAllGlobals());

function quote(input: { lines: { skuId: string; qty: number }[] }) {
  return { quoteId: crypto.randomUUID(), taxStatus: "pending", subtotalCents: 200, depositCents: 0, amountBeforeTaxCents: 200, source: props.fulfillmentSource,
    destination: { id: shipTo, label: "Dock", address1: "1 Main", city: "Pittsburgh", state: "PA", zip: "15201" },
    lines: input.lines.map(line => ({ ...line, name: "Beer", product: "Beer", unitPriceCents: 100, amountCents: line.qty * 100 })), deposits: [] };
}

function working(store = local) { return restoreWorkingCart(() => store, scope, items, shipTos, Date.now()); }

function submitWithLostResponse() {
  transport.send.mockImplementation(async (_brewery: string, name: string, input: Parameters<typeof quote>[0]) => {
    if (name === "portal_quote_order") return quote(input);
    throw new Error("response lost");
  });
}

describe("shared working cart", () => {
  const input = { ...props, initial: undefined };
  function otherTab(qty: string) {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: qty } }, items);
  }

  it.each(["actorId", "customerId", "breweryId"] as const)("ignores storage changes for a different %s", key => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    otherTab("2");
    render(input);
    const other = { ...scope, [key]: crypto.randomUUID() };
    saveWorkingCart(() => local, other, { fields, qty: { [stockId]: "7" } }, items);
    events.dispatchEvent(Object.assign(new Event("storage"), { key: workingCartKey(other) }));
    render(input).shop.props.controls!.po!("Mine");
    render(input);
    expect(working()).toMatchObject({ fields: { poNumber: "Mine" }, qty: { [stockId]: "2" } });
    expect(restoreWorkingCart(() => local, other, items, shipTos, Date.now())?.qty).toEqual({ [stockId]: "7" });
  });

  it.each(["storage", "pageshow"])("refreshes quantities and closes stale Review on %s without writing back", async event => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    otherTab("2");
    transport.send.mockResolvedValueOnce(quote({ lines: [fields.lines[0]] }));
    render(input).shop.props.controls!.review!();
    await vi.waitFor(() => expect(render(input).dialog.props.open).toBe(true));
    otherTab("7");
    const writes = vi.spyOn(local, "setItem");
    events.dispatchEvent(Object.assign(new Event(event), { key: workingCartKey(scope) }));
    const refreshed = render(input);
    expect(refreshed.shop.props.quantities).toEqual({ [stockId]: "7" });
    expect(refreshed.dialog.props.open).toBe(false);
    expect(writes).not.toHaveBeenCalled();
  });

  it("clears the mounted shop after saving so a later PO edit cannot restore its lines", async () => {
    otherTab("2");
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const cleared = render(input);
    expect(cleared.shop.props.quantities).toEqual({});
    cleared.shop.props.controls!.po!("Next order");
    render(input);
    expect(working()).toMatchObject({ qty: {}, fields: { poNumber: "Next order" } });
  });

  it("keeps a conflicting PO visible without overwriting newer quantities before the storage event", () => {
    otherTab("2");
    const tab = render(input);
    otherTab("7");
    tab.shop.props.controls!.po!("PO-NEW");
    render(input);
    const stale = render(input);
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(stale.shop.props.locked).toBe(true);
    expect(find(stale.shop.props.messages, p => p.children === "PO-NEW")).toBeDefined();
    expect(find(stale.shop.props.messages, p => p.children === fields.note)).toBeDefined();
    const load = find(stale.tree, p => p.children === "Load latest cart")!;
    (load.props.onClick as () => void)();
    expect(render(input).shop.props.quantities).toEqual({ [stockId]: "7" });
  });

  it.each(["review", "saveDraft"] as const)("blocks stale %s without clearing the new cart", action => {
    otherTab("2");
    const tab = render(input);
    otherTab("7");
    tab.shop.props.controls![action]!();
    expect(transport.send).not.toHaveBeenCalled();
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
  });

  it("discards a quote if another tab saves and clears the cart during Review", async () => {
    otherTab("2");
    transport.send.mockImplementation(async () => {
      local.removeItem(workingCartKey(scope));
      return quote({ lines: [fields.lines[0]] });
    });
    render(input).shop.props.controls!.review!();
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    expect(render(input).dialog.props.open).toBe(false);
    render(input).shop.props.controls!.po!("PO-late");
    render(input);
    expect(working()).toBeNull();
  });

  it("refuses to place a stale quote before a storage event arrives", async () => {
    otherTab("2");
    transport.send.mockResolvedValueOnce(quote({ lines: [fields.lines[0]] }));
    render(input).shop.props.controls!.review!();
    await vi.waitFor(() => expect(render(input).dialog.props.open).toBe(true));
    const footer = find(render(input).tree, p => typeof p.onPlace === "function")!;
    otherTab("7");
    (footer.props.onPlace as () => void)();
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    expect(render(input).dialog.props.open).toBe(false);
    expect(transport.send).toHaveBeenCalledTimes(1);
    expect(working()?.qty).toEqual({ [stockId]: "7" });
  });

  it("does not restore a refused request over the next cart", async () => {
    otherTab("2");
    transport.send.mockImplementationOnce(async () => {
      otherTab("7");
      throw new CommandResponseError("Offer changed", 409, "quote_changed");
    });
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(render(input).shop.props.locked).toBe(true);
  });

  it("stops before sending a split remainder edited by another tab", async () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    transport.send.mockImplementation(async (_, name, payload) => {
      if (name === "portal_quote_order") return quote(payload);
      otherTab("7");
      return { order_id: orderId };
    });
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    expect(transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote")).toHaveLength(1);
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(render(input).shop.props.quantities).toEqual({ [laterId]: "3" });
  });

  it.each([false, true])("does not restore a refused quote over another tab's edits (reload: %s)", async reload => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    submitWithLostResponse();
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    const pending = transport.send.mock.calls.at(-1);
    otherTab("7");
    if (reload) hooks.values = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    expect(transport.send.mock.calls.at(-1)).toEqual(pending);
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    const cart = render(input);
    expect(cart.shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(cart.shop.props.locked).toBe(true);
    expect(find(cart.tree, p => p.children === "Load latest cart")).toBeDefined();
  });

  it("retries the original request without clearing a newer cart", async () => {
    otherTab("2");
    transport.send.mockRejectedValueOnce(new Error("response lost"));
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    otherTab("7");
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry(input);
    expect(transport.send.mock.calls[1]).toEqual(transport.send.mock.calls[0]);
    expect(working()?.qty).toEqual({ [stockId]: "7" });
  });

  it("still reviews in-memory edits when local storage is blocked", async () => {
    vi.stubGlobal("localStorage", { getItem() { throw new Error("blocked"); } });
    render(input).shop.props.controls!.quantity!(stockId, "7");
    transport.send.mockImplementation(async (_, __, payload) => quote(payload));
    render(input).shop.props.controls!.review!();
    await vi.waitFor(() => expect(render(input).dialog.props.open).toBe(true));
    expect(transport.send.mock.calls[0][2].lines).toEqual([{ skuId: stockId, qty: 7 }]);
  });
});

describe("weekly suggested cart navigation", () => {
  const digest = { ...props, initial: undefined, section: "pre-order" as const, autoSuggest: true, suggested: [{ skuId: laterId, releaseId, qty: 4 }] };
  function remount(input: ComponentProps<typeof Cart> = digest) {
    hooks.values = []; hooks.effects = [];
    return render(input);
  }

  it("keeps unedited quantities and releases through Order now, Pre-order and reload without sending a request", () => {
    expect(render(digest).shop.props.quantities).toEqual({ [laterId]: "4" });
    expect(working()).toMatchObject({ qty: { [laterId]: "4" }, offers: { [laterId]: releaseId } });
    for (const input of [{ ...digest, section: undefined, autoSuggest: false }, { ...digest, autoSuggest: false }, digest]) {
      expect(remount(input).shop.props.quantities).toEqual({ [laterId]: "4" });
      expect(working()?.offers).toEqual({ [laterId]: releaseId });
    }
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("does not top up an existing cart or resurrect a removed suggestion, even on a digest reload", () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2" } }, items);
    expect(render(digest).shop.props.quantities).toEqual({ [stockId]: "2" });
    render(digest).shop.props.controls!.suggest!("2026-12-20");
    expect(render(digest).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "4" });
    render(digest).shop.props.controls!.quantity!(laterId, "");
    render(digest).shop.props.controls!.quantity!(stockId, "");
    render(digest);
    expect(remount(digest).shop.props.quantities).toEqual({});
    expect(transport.send).not.toHaveBeenCalled();
  });

  it.each(["actorId", "customerId", "breweryId"] as const)("does not share the prefill with a different %s", key => {
    render(digest);
    const other = { ...scope, [key]: "00000000-0000-4000-8000-000000000099" };
    expect(remount({ ...digest, scope: other, autoSuggest: false }).shop.props.quantities).toEqual({});
    expect(remount(digest).shop.props.quantities).toEqual({ [laterId]: "4" });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it.each(["draft", "reorder", "pending"] as const)("leaves a %s and the separate working cart untouched", source => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "7" } }, items);
    const initial = { fields, draftId: source === "draft" ? orderId : null, removed: [] };
    if (source === "pending") {
      session.setItem(portalAttemptKey(scope), JSON.stringify({
        scope, fields, purpose: "draft", command: "portal_create_order", requestId: crypto.randomUUID(),
        input: { ...fields, expectedIdentity: { actorId: scope.actorId, customerId: scope.customerId } },
      }));
    }
    expect(render({ ...digest, initial: source === "pending" ? undefined : initial }).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(transport.send).not.toHaveBeenCalled();
  });
});

describe("portal cart draft retry", () => {
  it.each(["new", "edited", "offline"].flatMap(source => [null, "2026-12-15", "2026-12-21", "clear"].map(date => ({ source, date }))))
  ("preserves the buyer's date through a mixed draft ($source, $date)", async ({ source, date }) => {
    const requested = date === "clear" ? null : date;
    const draftFields = { ...fields, requestedShipDate: date === "clear" ? "2026-12-21" : date };
    const input = { ...props, initial: source === "offline" ? undefined : { fields: draftFields, draftId: source === "edited" ? orderId : null, removed: [] } };
    if (source === "offline") {
      saveWorkingCart(() => local, scope, { fields: draftFields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    }
    if (date === "clear") render(input).shop.props.controls!.requestedDate!("");
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const [, name, payload] = transport.send.mock.calls[0] as [string, string, PortalFields];
    expect(name).toBe(source === "edited" ? "portal_update_draft_order" : "portal_create_order");
    expect(payload.requestedShipDate).toBe(requested);
    const initial = reconcilePortalOrder({
      order: { id: orderId, status: "draft", ship_to_id: payload.shipToId, po_number: payload.poNumber, note: payload.note, requested_ship_date: payload.requestedShipDate },
      lines: payload.lines.map(line => ({ sku_id: line.skuId, qty_ordered: line.qty, release_id: line.releaseId })),
    }, items, shipTos, false);
    hooks.values = [];
    const reopened = { ...props, initial };
    transport.send.mockImplementation(async (_brewery: string, _name: string, fields: Parameters<typeof quote>[0]) => quote(fields));
    render(reopened).shop.props.controls!.review!();
    await vi.waitFor(() => expect(render(reopened).dialog.props.open).toBe(true));
    const quotes = transport.send.mock.calls.filter(call => call[1] === "portal_quote_order");
    expect(quotes.map(call => call[2])).toMatchObject([
      { requestedShipDate: requested, lines: [fields.lines[0]] },
      { requestedShipDate: "2026-12-20", lines: [fields.lines[1]] },
    ]);
  });

  it.each([
    { draftId: orderId, reload: false }, { draftId: orderId, reload: true },
    { draftId: null, reload: false }, { draftId: null, reload: true },
  ])("recovers an uncertain draft save without turning it into a new cart ($draftId, reload: $reload)", async ({ draftId, reload }) => {
    const input = { ...props, initial: { fields, draftId, removed: [] } };
    transport.send.mockRejectedValueOnce(new Error("response lost"));
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope)?.purpose).toBe("draft"));
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    const first = transport.send.mock.calls[0];
    if (reload) hooks.values = [];
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry(input);
    expect(transport.send.mock.calls[1]).toEqual(first);
    expect(transport.push).toHaveBeenCalledWith(`/portal/orders/${orderId}`);
    expect(transport.toast).toHaveBeenCalledWith("Draft saved. Not ordered yet: use Continue / edit to place it.", expect.anything());
    expect(working()).toBeNull();
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
  });
});

describe("portal later split request recovery", () => {
  it.each([false, true].flatMap(draft => [false, true].flatMap(third => [false, true].map(reload => ({ draft, third, reload })))))
  ("keeps only unsent groups after B loses its response (draft: $draft, third: $third, reload: $reload)", async ({ draft, third, reload }) => {
    const lastId = "00000000-0000-4000-8000-000000000009";
    const lastRelease = "00000000-0000-4000-8000-000000000010";
    const catalog = third ? [...items, { ...items[1], skuId: lastId, name: "Stout", releases: [{ ...items[1].releases[0], releaseId: lastRelease, shipsFrom: "2026-12-27" }] }] : items;
    const allFields = { ...fields, lines: [...fields.lines, ...(third ? [{ skuId: lastId, qty: 4, releaseId: lastRelease }] : [])] };
    const input = { ...props, items: catalog, initial: draft ? { fields: allFields, draftId: orderId, removed: [] } : undefined };
    if (draft) saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Independent" }, qty: { [stockId]: "9" } }, catalog);
    else saveWorkingCart(() => local, scope, { fields: allFields, qty: Object.fromEntries(allFields.lines.map(l => [l.skuId, String(l.qty)])), offers: Object.fromEntries(allFields.lines.map(l => [l.skuId, l.releaseId ?? ""])) }, catalog);
    let submits = 0;
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      if (++submits === 2) throw new Error("response lost");
      return { order_id: orderId };
    });
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    const pending = transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote")[1];
    expect(render(input).shop.props.quantities).toEqual({ [laterId]: "3", ...(third ? { [lastId]: "4" } : {}) });
    expect(restoreWorkingCart(() => draft ? session : local, scope, catalog, shipTos, Date.now())?.qty ?? {}).toEqual(third ? { [lastId]: "4" } : {});
    if (reload) hooks.values = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("Rate limited", 429, "rate_limited"));
    await retry(input);
    expect(transport.send.mock.calls.at(-1)).toEqual(pending);
    expect(restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope)?.requestId).toBe(pending[3]);
    expect(restoreWorkingCart(() => draft ? session : local, scope, catalog, shipTos, Date.now())?.qty ?? {}).toEqual(third ? { [lastId]: "4" } : {});
    await retry(input);
    expect(transport.send.mock.calls.at(-1)).toEqual(pending);
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    if (third && !reload) {
      expect(render(input).shop.props.quantities).toEqual({ [lastId]: "4" });
      expect(transport.push).not.toHaveBeenCalled();
    } else expect(transport.push).toHaveBeenCalledWith(`/portal/orders/${orderId}`);
    hooks.values = [];
    const expectedCart: Record<string, string> = {};
    if (third) expectedCart[lastId] = "4";
    else if (draft) expectedCart[stockId] = "9";
    expect(render({ ...input, initial: undefined }).shop.props.quantities).toEqual(expectedCart);
    if (draft) expect(working()?.fields.poNumber).toBe("Independent");
  });
});

describe("portal cart split draft recovery", () => {
  beforeEach(() => {
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Separate" }, qty: { [stockId]: "9" } }, items);
  });

  afterEach(() => {
    expect(working()).toMatchObject({ fields: { poNumber: "Separate" }, qty: { [stockId]: "9" } });
  });

  it("returns to the independent cart after both orders succeed", async () => {
    transport.send.mockImplementation(async (_brewery: string, name: string, input: Parameters<typeof quote>[0]) =>
      name === "portal_quote_order" ? quote(input) : { order_id: orderId });
    await place();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalledWith("/portal/orders"));
    expect(transport.toast).toHaveBeenCalledWith("2 orders placed, one for each ship date. The brewery will confirm each one.", expect.anything());
    hooks.values = [];
    expect(render({ ...props, initial: undefined }).shop.props.quantities).toEqual({ [stockId]: "9" });
  });

  it("keeps a refused second group until it is saved as a new draft", async () => {
    transport.send.mockResolvedValueOnce(quote({ lines: [fields.lines[0]] }))
      .mockResolvedValueOnce(quote({ lines: [fields.lines[1]] }))
      .mockResolvedValueOnce({ order_id: orderId })
      .mockRejectedValueOnce(new CommandResponseError("Offer changed", 409, "quote_changed"));
    await place();
    await vi.waitFor(() => expect(render().shop.props.quantities).toEqual({ [laterId]: "3" }));
    expect(working(session)?.qty).toEqual({ [laterId]: "3" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render().shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[1]).toBe("portal_create_order");
    expect(working(session)).toBeNull();
  });

  it("persists unsent release quantities before the saved draft's first submit reaches transport", async () => {
    submitWithLostResponse();
    const send = transport.send.getMockImplementation()!;
    let beforeTransport: unknown;
    transport.send.mockImplementation(async (...args) => {
      if (args[1] === "portal_submit_quote") {
        beforeTransport = { cart: working(session), attempt: restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope) };
      }
      return send(...args);
    });
    await place();
    await vi.waitFor(() => expect(render().shop.props.preparing).toBe(false));
    expect(beforeTransport).toMatchObject({
      cart: { qty: { [laterId]: "3" }, offers: { [laterId]: releaseId } },
      attempt: { fields: { lines: [fields.lines[0]] } },
    });
    expect(working(session)?.qty).toEqual({ [laterId]: "3" });
  });

  it.each([false, true])("retries only the uncertain first order and keeps the unsent cart (reload: %s)", async reload => {
    submitWithLostResponse();
    await place();
    await vi.waitFor(() => expect(render().shop.props.preparing).toBe(false));
    const first = transport.send.mock.calls.find(call => call[1] === "portal_submit_quote")!;
    if (reload) hooks.values = [];
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry();
    expect(transport.send.mock.calls.at(-1)).toEqual(first);
    expect(transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote")).toHaveLength(2);
    expect(working(session)?.qty).toEqual({ [laterId]: "3" });
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    if (!reload) {
      expect(render().shop.props.quantities).toEqual({ [laterId]: "3" });
      expect(transport.push).not.toHaveBeenCalled();
    }
    hooks.values = [];
    expect(render({ ...props, initial: undefined }).shop.props.quantities).toEqual({ [laterId]: "3" });
  });

  it("keeps the exact request and remaining cart when a retry refuses an earlier uncertain submission", async () => {
    submitWithLostResponse();
    await place();
    await vi.waitFor(() => expect(render().shop.props.preparing).toBe(false));
    const first = transport.send.mock.calls.find(call => call[1] === "portal_submit_quote")!;
    transport.send.mockRejectedValueOnce(new CommandResponseError("Rate limited", 429, "rate_limited"));
    await retry();
    expect(transport.send.mock.calls.at(-1)).toEqual(first);
    expect(restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope)?.requestId).toBe(first[3]);
    expect(working(session)?.qty).toEqual({ [laterId]: "3" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry();
    expect(transport.send.mock.calls.at(-1)).toEqual(first);
    expect(render().shop.props.quantities).toEqual({ [laterId]: "3" });
  });

  it("does not leave a duplicate remainder when the first submit definitively refuses the unchanged saved draft", async () => {
    transport.send.mockImplementation(async (_brewery: string, name: string, input: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(input);
      throw new CommandResponseError("Offer changed", 409, "quote_changed");
    });
    await place();
    await vi.waitFor(() => expect(render().shop.props.preparing).toBe(false));
    expect(working(session)).toBeNull();
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(render().shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
  });
});

describe("portal cart definitive retry refusal", () => {
  it("unlocks the unchanged cart and closes its expired review after an uncertain send", async () => {
    const input = { ...props, initial: { ...props.initial!, fields: { ...fields, lines: [fields.lines[0]] }, draftId: null } };
    submitWithLostResponse();
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    const cart = render(input);
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(cart.shop.props.quantities).toEqual({ [stockId]: "2" });
    expect(cart.shop.props.locked).toBe(false);
    expect(cart.shop.props.disabled).toBe(false);
    expect(cart.dialog.props.open).toBe(false);
    cart.shop.props.controls!.review!();
    await vi.waitFor(() => expect(render(input).dialog.props.open).toBe(true));
  });

  it.each(["new", "draft", "reorder"].flatMap(source => [1, 2].flatMap(failedOrder => [false, true].map(reload => ({ source, failedOrder, reload })))))
  ("restores every unplaced split line ($source, failed order: $failedOrder, reload: $reload)", async ({ source, failedOrder, reload }) => {
    const lastId = "00000000-0000-4000-8000-000000000009";
    const lastRelease = "00000000-0000-4000-8000-000000000010";
    const catalog = [...items, { ...items[1], skuId: lastId, name: "Stout", releases: [{ ...items[1].releases[0], releaseId: lastRelease, shipsFrom: "2026-12-27" }] }];
    const allFields = { ...fields, lines: [...fields.lines, { skuId: lastId, qty: 4, releaseId: lastRelease }] };
    const allQty = { [stockId]: "2", [laterId]: "3", [lastId]: "4" };
    const input = { ...props, items: catalog, section: "pre-order" as const, initial: source === "new" ? undefined : { fields: allFields, draftId: source === "draft" ? orderId : null, removed: [] } };
    saveWorkingCart(() => local, scope, {
      fields: source === "new" ? allFields : { ...fields, poNumber: "Independent" },
      qty: source === "new" ? allQty : { [stockId]: "9" },
      offers: { [laterId]: releaseId, [lastId]: lastRelease },
    }, catalog);
    let submits = 0;
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      if (++submits === failedOrder) throw new Error("response lost");
      return { order_id: orderId };
    });
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    const pending = transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote").at(-1);
    if (reload) { hooks.values = []; hooks.effects = []; }
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    const expected = failedOrder === 1 ? allQty : { [laterId]: "3", [lastId]: "4" };
    const cart = render(input);
    expect(transport.send.mock.calls.at(-1)).toEqual(pending);
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(cart.shop.props.quantities).toEqual(expected);
    expect(cart.shop.props.locked).toBe(false);
    expect(cart.shop.props.disabled).toBe(false);
    expect(cart.dialog.props.open).toBe(false);
    const remainder = restoreWorkingCart(() => source === "new" ? local : session, scope, catalog, shipTos, Date.now());
    if (source === "draft" && failedOrder === 1) expect(remainder).toBeNull();
    else expect(remainder).toMatchObject({ qty: expected, offers: { [laterId]: releaseId, [lastId]: lastRelease } });
    if (source !== "new") expect(working()).toMatchObject({ fields: { poNumber: "Independent" }, qty: { [stockId]: "9" } });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    cart.shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const saved = transport.send.mock.calls.at(-1)!;
    expect(saved[1]).toBe(source === "draft" && failedOrder === 1 ? "portal_update_draft_order" : "portal_create_order");
    expect((saved[2] as PortalFields).lines.toSorted((a, b) => a.skuId.localeCompare(b.skuId)))
      .toEqual(allFields.lines.slice(failedOrder - 1));
    expect((saved[2] as PortalFields).requestedShipDate).toBeNull();
    expect(restoreWorkingCart(() => source === "new" ? local : session, scope, catalog, shipTos, Date.now())).toBeNull();
  });

  it("keeps edits and ship-with choices after a new cart's refused retry, and clears it when saved", async () => {
    const lastId = "00000000-0000-4000-8000-000000000009";
    const lastRelease = "00000000-0000-4000-8000-000000000010";
    const catalog = [...items, { ...items[1], skuId: lastId, name: "Stout", releases: [{ ...items[1].releases[0], releaseId: lastRelease, shipsFrom: "2026-12-27" }] }];
    const input = { ...props, items: catalog, initial: undefined };
    const shipWith = { "2026-12-20": "2026-12-27" };
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3", [lastId]: "4" }, offers: { [laterId]: releaseId, [lastId]: lastRelease }, shipWith }, catalog);
    submitWithLostResponse();
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("order details changed; review the current quote again", 409, "conflict"));
    await retry(input);
    expect(restoreWorkingCart(() => local, scope, catalog, shipTos, Date.now())?.shipWith).toEqual(shipWith);
    render(input).shop.props.controls!.quantity!(stockId, "5");
    render(input);
    hooks.values = []; hooks.effects = [];
    expect(render(input).shop.props.quantities).toEqual({ [stockId]: "5", [laterId]: "3", [lastId]: "4" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(restoreWorkingCart(() => local, scope, catalog, shipTos, Date.now())).toBeNull();
  });

  it.each(["draft", "reorder"].flatMap(source => [false, true].map(resumed => ({ source, resumed }))))
  ("does not absorb or clear independent carts for a single $source refusal (resumed: $resumed)", async ({ source, resumed }) => {
    const input = { ...props, initial: { fields: { ...fields, lines: [fields.lines[0]] }, draftId: source === "draft" ? orderId : null, removed: [] } };
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Browser" }, qty: { [stockId]: "9" } }, items);
    saveWorkingCart(() => session, scope, { fields: { ...fields, poNumber: "Earlier split" }, qty: { [laterId]: "8" }, offers: { [laterId]: releaseId } }, items);
    const refusal = new CommandResponseError("quote expired; review the order again", 409, "conflict");
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      throw resumed ? new Error("response lost") : refusal;
    });
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    const reopened = resumed ? { ...props, initial: undefined } : input;
    if (resumed) {
      hooks.values = []; hooks.effects = [];
      transport.send.mockRejectedValueOnce(refusal);
      await retry(reopened);
    }
    const cart = render(reopened);
    expect(cart.shop.props.quantities).toEqual({ [stockId]: "2" });
    expect(cart.shop.props.locked).toBe(false);
    expect(working(session)).toMatchObject({ fields: { poNumber: "Earlier split" }, qty: { [laterId]: "8" } });
    expect(working()).toMatchObject({ fields: { poNumber: "Browser" }, qty: { [stockId]: "9" } });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    cart.shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[1]).toBe(source === "draft" ? "portal_update_draft_order" : "portal_create_order");
    expect(working(session)?.qty).toEqual({ [laterId]: "8" });
    expect(working()?.qty).toEqual({ [stockId]: "9" });
  });

  it("does not merge the browser cart into a split draft's last request retried on Order now", async () => {
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Independent" }, qty: { [stockId]: "9" } }, items);
    let submits = 0;
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      if (++submits === 2) throw new Error("response lost");
      return { order_id: orderId };
    });
    await place();
    await vi.waitFor(() => expect(render().shop.props.preparing).toBe(false));
    hooks.values = []; hooks.effects = [];
    const reopened = { ...props, initial: undefined };
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(reopened);
    expect(render(reopened).shop.props.quantities).toEqual({ [laterId]: "3" });
    expect(working()?.qty).toEqual({ [stockId]: "9" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(reopened).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[1]).toBe("portal_create_order");
    expect(working(session)).toBeNull();
    expect(working()?.fields.poNumber).toBe("Independent");
  });

  it("keeps a refused split draft as that draft when retried on Order now", async () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "9" } }, items);
    submitWithLostResponse();
    await place();
    await vi.waitFor(() => expect(render().shop.props.preparing).toBe(false));
    hooks.values = []; hooks.effects = [];
    const reopened = { ...props, initial: undefined };
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(reopened);
    expect(render(reopened).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(working(session)).toBeNull();
    render(reopened).shop.props.controls!.quantity!(stockId, "4");
    render(reopened);
    expect(working(session)).toBeNull();
    expect(working()?.qty).toEqual({ [stockId]: "9" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(reopened).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const saved = transport.send.mock.calls.at(-1)!;
    expect(saved[1]).toBe("portal_update_draft_order");
    expect(saved[2]).toMatchObject({ orderId, lines: [{ skuId: stockId, qty: 4 }, { skuId: laterId, qty: 3, releaseId }] });
  });

  it.each(["draft", "reorder"] as const)("restores the new cart even when its pending request is opened on a %s page", async source => {
    const input = { ...props, initial: undefined };
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    submitWithLostResponse();
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    hooks.values = []; hooks.effects = [];
    const reopened = { ...props, initial: { fields: { ...fields, poNumber: "Different order", lines: [fields.lines[1]] }, draftId: source === "draft" ? orderId : null, removed: [] } };
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(reopened);
    expect(render(reopened).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(working()).toMatchObject({ fields: { poNumber: "PO-7" }, qty: { [stockId]: "2", [laterId]: "3" } });
    expect(working(session)).toBeNull();
  });

  it("keeps a combined shipment and the buyer's undated choice when no later order was staged", async () => {
    const input = { ...props, initial: undefined };
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId }, shipWith: { "": "2026-12-20" } }, items);
    submitWithLostResponse();
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    expect(working()).toMatchObject({ fields: { requestedShipDate: null }, shipWith: { "": "2026-12-20" } });
    expect(render(input).shop.props.model.summary.shipments).toHaveLength(1);
  });

  it.each([[429, "rate_limited"], [503, "admission_unavailable"]] as const)("keeps a still-valid review after first-send admission refusal %s", async (status, code) => {
    const input = { ...props, initial: { fields: { ...fields, lines: [fields.lines[0]] }, draftId: null, removed: [] } };
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      throw new CommandResponseError("Try again later", status, code);
    });
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    expect(render(input).dialog.props.open).toBe(true);
    expect(render(input).shop.props.locked).toBe(false);
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    (find(render(input).tree, p => typeof p.onPlace === "function")!.props.onPlace as () => void)();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.filter(call => call[1] === "portal_quote_order")).toHaveLength(1);
  });

  it("does not copy an independent browser cart into a refused single draft after reload", async () => {
    const input = { ...props, initial: { ...props.initial!, fields: { ...fields, lines: [fields.lines[1]] } } };
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "9" } }, items);
    submitWithLostResponse();
    await place(input);
    await vi.waitFor(() => expect(render(input).shop.props.preparing).toBe(false));
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("Only 2 left in this release", 400, "bad_request"));
    await retry(input);
    expect(render(input).shop.props.quantities).toEqual({ [laterId]: "3" });
    expect(render(input).shop.props.locked).toBe(false);
    expect(working()?.qty).toEqual({ [stockId]: "9" });
    expect(working(session)).toBeNull();
  });
});

describe("portal cart refused review", () => {
  it("brings the refusal into view: on a phone the messages follow the catalog, below the screen", async () => {
    transport.send.mockRejectedValueOnce(new CommandResponseError("Only 0 left in this release", 409, "release_short"));
    render().shop.props.controls!.review!();
    const holder = () => find(render().tree, p => typeof p.ref === "function" && isValidElement<{ error?: string }>(p.children) && p.children.props.error === "Only 0 left in this release");
    await vi.waitFor(() => expect(holder()).toBeTruthy());
    const node = { scrollIntoView: vi.fn() };
    (holder()!.props.ref as (node: unknown) => void)(node);
    expect(node.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    // React calls a ref with null when the message leaves; that must not throw.
    expect(() => (holder()!.props.ref as (node: unknown) => void)(null)).not.toThrow();
  });
});

describe("portal kept cart whose release closed", () => {
  const notice = (tree: ReactNode) => find(tree, p => typeof p.children === "string" && p.children.includes("has closed for"));

  it("tells the buyer which line no longer orders from the release they chose", () => {
    const closedRelease = "99999999-9999-4999-8999-999999999999";
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [stockId]: closedRelease, [laterId]: releaseId } }, items);
    const { tree } = render({ ...props, initial: undefined });
    expect(notice(tree)?.props.children).toBe("The release you chose has closed for Pils. Check where each now orders from and the requested date.");
  });

  it("says nothing while every chosen release is still offered", () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    expect(notice(render({ ...props, initial: undefined }).tree)).toBeUndefined();
  });
});

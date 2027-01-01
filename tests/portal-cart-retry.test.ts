import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as CommandClient from "@/lib/commands/client";

// Keep the live adapter's state between renders without a browser. Commands
// below model transport outcomes; no database behavior is replaced here.
const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[], effects: [] as (() => void)[], cleanups: new Set<() => void>() }));
const transport = vi.hoisted(() => ({ send: vi.fn(), suggest: vi.fn(), push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("react", async original => ({
  ...await original<typeof ReactModule>(),
  useSyncExternalStore: () => true,
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const index = hooks.cursor++;
    type Effect = { deps: unknown[]; cleanup?: () => void; window: Window | undefined };
    const previous = hooks.values[index] as Effect | undefined;
    if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
    // Hook values belong to a tab; its cleanup must use that tab's event target.
    const next: Effect = { deps, window: typeof window === "undefined" ? undefined : window };
    hooks.values[index] = next;
    hooks.effects.push(() => {
      previous?.cleanup?.();
      const cleanup = effect();
      if (!cleanup) return;
      const clean = () => {
        const currentWindow = typeof window === "undefined" ? undefined : window;
        vi.stubGlobal("window", next.window);
        try { cleanup(); }
        finally { vi.stubGlobal("window", currentWindow); hooks.cleanups.delete(clean); }
      };
      next.cleanup = clean;
      hooks.cleanups.add(clean);
    });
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
vi.mock("next/navigation", () => ({ useRouter: () => transport }));
vi.mock("sonner", () => ({ toast: { success: transport.toast } }));
vi.mock("@/lib/commands/client", async original => ({
  ...await original<typeof CommandClient>(),
  command: (...args: Parameters<typeof CommandClient.command>) => args[1] === "portal_suggested_order" ? transport.suggest(...args) : transport.send(...args),
}));

import { Cart } from "@/app/(portal)/portal/cart";
import { ForgetDiscardedDraft } from "@/app/(portal)/portal/orders/[id]/forget-discarded-draft";
import { CommandResponseError } from "@/lib/commands/client";
import { keepCart, openWorkingCart, portalAttemptKey, reconcilePortalOrder, restorePortalAttempt, saveWorkingCart as keepWorkingCart, workingCartKey, WORKING_CART_TTL_MS, type PortalFields } from "@/lib/portal-cart";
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
const expectedLines = { ["00000000-0000-4000-8000-000000000021"]: 2, ["00000000-0000-4000-8000-000000000022"]: 3 };
const props: ComponentProps<typeof Cart> = { items, shipTos, scope, fulfillmentSource: { id: "source", name: "Brewery" }, today: "2026-12-12", initial: { fields, draftId: orderId, expectedLines, version: "v1", legacyVersion: "legacy-v1", removed: [], releasesClosed: [] } };

type MemoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
/** Keeps a cart as the page would. */
function saveWorkingCart(store: () => MemoryStorage, scoped: Parameters<typeof keepWorkingCart>[1], { stagedBy, leftSince, ...cart }: Parameters<typeof keepCart>[0] & { stagedBy?: string; leftSince?: number }, catalog: { skuId: string; name: string }[], now?: number) {
  return keepWorkingCart(store, scoped, { ...keepCart(cart, catalog), stagedBy, leftSince }, now);
}
const restoreWorkingCart = (...args: Parameters<typeof openWorkingCart>) => openWorkingCart(...args).working;
function storage(): MemoryStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); },
    key: (index: number) => [...values.keys()][index] ?? null, get length() { return values.size; },
  };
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

const says = (node: ReactNode, text: string) => Boolean(find(node, p => typeof p.children === "string" && p.children.startsWith(text)));

/** Waits until nothing is on its way: the cart is neither fetching a quote nor sending an order or draft. */
const settled = (input = props) => vi.waitFor(() => {
  const { tree, shop } = render(input);
  expect(shop.props.preparing).toBe(false);
  expect(says(tree, "Sending your request")).toBe(false);
});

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
  transport.send.mockReset(); transport.suggest.mockReset().mockResolvedValue([]); transport.push.mockReset(); transport.replace.mockReset(); transport.refresh.mockReset(); transport.toast.mockReset();
  session = storage(); local = storage();
  vi.stubGlobal("sessionStorage", session); vi.stubGlobal("localStorage", local);
});
afterEach(() => {
  for (const cleanup of [...hooks.cleanups]) cleanup();
  vi.unstubAllGlobals();
});

function quote(input: { lines: { skuId: string; qty: number }[] }) {
  return { quoteId: crypto.randomUUID(), taxStatus: "pending", subtotalCents: 200, depositCents: 0, amountBeforeTaxCents: 200, source: props.fulfillmentSource,
    destination: { id: shipTo, label: "Dock", address1: "1 Main", city: "Pittsburgh", state: "PA", zip: "15201" },
    lines: input.lines.map(line => ({ ...line, name: "Beer", product: "Beer", unitPriceCents: 100, amountCents: line.qty * 100 })), deposits: [] };
}

function working() { return restoreWorkingCart(() => local, scope, items, shipTos, Date.now()); }
/** What a split draft that was placed has left to order, or null. Its unsaved edits, from before that, do not count. */
function rest(id = orderId, catalog: Parameters<typeof openWorkingCart>[2] = items) {
  const kept = restoreWorkingCart(() => local, { ...scope, draft: { id } }, catalog, shipTos, Date.now());
  return kept && Object.keys(kept.qty).length ? kept : null;
}
const earlierId = "00000000-0000-4000-8000-000000000013";
/** Left by a split draft placed earlier. */
function keepEarlier(cart: Parameters<typeof keepCart>[0], catalog: Parameters<typeof keepCart>[1] = items) {
  saveWorkingCart(() => local, { ...scope, draft: { id: earlierId } }, { ...cart, leftSince: 1 }, catalog);
}

function submitWithLostResponse() {
  transport.send.mockImplementation(async (_brewery: string, name: string, input: Parameters<typeof quote>[0]) => {
    if (name === "portal_quote_order") return quote(input);
    throw new Error("response lost");
  });
}

describe("saved draft concurrency", () => {
  it.each(["save", "place"] as const)("locks a stale %s with a reason and a real latest-draft reload", async action => {
    const load = vi.fn();
    vi.stubGlobal("location", { assign: load });
    transport.send.mockImplementation(async (_brewery, name, payload) => {
      if (name === "portal_quote_order") return quote(payload);
      throw new CommandResponseError("This draft was changed after you opened it. Reload the page, then make your change again.", 409, "conflict");
    });
    if (action === "save") render().shop.props.controls!.saveDraft!();
    else await place();
    await settled();
    const page = render();
    expect(page.shop.props.locked).toBe(true);
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(renderToStaticMarkup(page.shop.props.messages)).toContain("saved in another tab or by someone on your account");
    const button = find(page.tree, p => p.children === "Load latest draft")!;
    (button.props.onClick as () => void)();
    expect(load).toHaveBeenCalledExactlyOnceWith(`/portal?draft=${orderId}`);
    expect(transport.push).not.toHaveBeenCalled();
    const sent = transport.send.mock.calls.find(call => call[1] === (action === "save" ? "portal_update_draft_order" : "portal_submit_quote"))!;
    expect(sent[2]).toMatchObject({ orderId, expectedLines });
  });

  const newerPage = { ...props, initial: { ...props.initial!, version: "v2", expectedLines: { [orderId]: 9 }, fields: { ...fields, lines: [{ skuId: stockId, qty: 9 }] } } };
  const otherPage = { ...props, initial: { ...newerPage.initial, draftId: earlierId } };
  const recoveryPages = [{ page: "newer saved draft", input: newerPage }, { page: "Order now", input: { ...props, initial: undefined } }, { page: "another draft", input: otherPage }];

  it.each(["save", "place"] as const)("keeps the edited draft baseline through a router refresh before %s", async action => {
    render().shop.props.controls!.quantity!(stockId, "5");
    render(newerPage);
    transport.send.mockImplementation(async (_brewery, name, payload) => name === "portal_quote_order" ? quote(payload) : { order_id: orderId });
    if (action === "save") render(newerPage).shop.props.controls!.saveDraft!();
    else await place(newerPage);
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const sent = transport.send.mock.calls.find(call => call[1] === (action === "save" ? "portal_update_draft_order" : "portal_submit_quote"))!;
    expect(sent[2]).toMatchObject({ orderId, expectedLines });
    const edited = action === "save" ? sent[2] : transport.send.mock.calls.find(call => call[1] === "portal_quote_order")![2];
    expect(edited.lines[0]).toEqual({ skuId: stockId, qty: 5 });
  });

  // A browser-only pending draft is discovered on Order now or its own page; another explicit draft stays independent.
  it.each(recoveryPages.flatMap(page => [true, false].flatMap(tabRetry => ["save", "place"].map(action => ({ ...page, tabRetry, action })))).filter(test => test.tabRetry || test.page !== "another draft"))
  ("keeps the recovered baseline after an expired quote on $page ($action, tab retry: $tabRetry)", async ({ input, tabRetry, action }) => {
    submitWithLostResponse();
    await place();
    await settled();
    if (!tabRetry) session.removeItem(portalAttemptKey(scope));
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    expect(render(input).shop.props).toMatchObject({ quantities: { [stockId]: "2", [laterId]: "3" }, locked: false });
    const first = transport.send.mock.calls.length;
    transport.send.mockImplementation(async (_brewery, name, payload) => name === "portal_quote_order" ? quote(payload) : { order_id: orderId });
    if (action === "save") render(input).shop.props.controls!.saveDraft!();
    else await place(input);
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const sent = transport.send.mock.calls.slice(first).filter(call => call[1] !== "portal_quote_order");
    expect(sent[0][2]).toMatchObject({ orderId, expectedLines });
    if (action === "place") expect(sent[1][2]).not.toHaveProperty("expectedLines");
  });

  it("does not borrow a refreshed page's baseline for a recovered legacy request without one", async () => {
    submitWithLostResponse();
    await place();
    await settled();
    const raw = JSON.parse(session.getItem(portalAttemptKey(scope))!);
    delete raw.input.expectedLines;
    session.setItem(portalAttemptKey(scope), JSON.stringify(raw));
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(newerPage);
    transport.send.mockRejectedValueOnce(new CommandResponseError("Reload this draft before you change it. A draft save or checkout must send expectedLines, the lines as last read.", 409, "conflict"));
    render(newerPage).shop.props.controls!.saveDraft!();
    await settled(newerPage);
    expect(transport.send.mock.calls.at(-1)?.[2]).toMatchObject({ orderId, expectedLines: undefined });
    expect(render(newerPage).shop.props.locked).toBe(true);
    expect(find(render(newerPage).tree, p => p.children === "Load latest draft")).toBeDefined();
  });

  it("leaves a browser-only pending draft alone when another draft is explicitly opened", async () => {
    submitWithLostResponse();
    await place();
    await settled();
    session.removeItem(portalAttemptKey(scope));
    const pending = local.getItem(workingCartKey({ ...scope, draft: { id: orderId } }));
    hooks.values = []; hooks.effects = [];
    expect(render(otherPage).shop.props.quantities).toEqual({ [stockId]: "9" });
    expect(find(render(otherPage).tree, p => p.children === "Retry order request")).toBeUndefined();
    transport.send.mockResolvedValueOnce({ order_id: earlierId });
    render(otherPage).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[2]).toMatchObject({ orderId: earlierId, expectedLines: otherPage.initial.expectedLines });
    expect(local.getItem(workingCartKey({ ...scope, draft: { id: orderId } }))).toBe(pending);
  });

  it.each(recoveryPages)("loads the recovered draft rather than $page after a stale retry", async ({ input }) => {
    submitWithLostResponse();
    await place();
    await settled();
    hooks.values = []; hooks.effects = [];
    const load = vi.fn();
    vi.stubGlobal("location", { assign: load });
    transport.send.mockRejectedValueOnce(new CommandResponseError("This draft was changed after you opened it. Reload the page, then make your change again.", 409, "conflict"));
    await retry(input);
    const button = find(render(input).tree, p => p.children === "Load latest draft")!;
    (button.props.onClick as () => void)();
    expect(load).toHaveBeenCalledExactlyOnceWith(`/portal?draft=${orderId}`);
  });

  it("sends the opened draft baseline only for the first split group", async () => {
    transport.send.mockImplementation(async (_brewery, name, payload) => name === "portal_quote_order" ? quote(payload) : { order_id: orderId });
    await place();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const sent = transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote");
    expect(sent[0][2]).toMatchObject({ orderId, expectedLines });
    expect(sent[1][2]).not.toHaveProperty("orderId");
    expect(sent[1][2]).not.toHaveProperty("expectedLines");
  });

  it("keeps an uncertain save's baseline on reload rather than adopting a newer page's", async () => {
    transport.send.mockRejectedValueOnce(new Error("response lost"));
    render().shop.props.controls!.saveDraft!();
    await settled();
    const original = transport.send.mock.calls[0];
    hooks.values = [];
    const newer = { ...props, initial: { ...props.initial!, expectedLines: { [orderId]: 9 } } };
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry(newer);
    expect(transport.send.mock.calls[1]).toEqual(original);
  });
});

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
    await settled(input);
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
    await settled(input);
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
    await settled(input);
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
    await settled(input);
    expect(transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote")).toHaveLength(1);
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(render(input).shop.props.quantities).toEqual({ [laterId]: "3" });
  });

  it.each([false, true])("does not restore a refused quote over another tab's edits (reload: %s)", async reload => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    submitWithLostResponse();
    await place(input);
    await settled(input);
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
    await settled(input);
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

describe("what the page says while a request is on its way (#2823)", () => {
  const input = { ...props, initial: undefined };
  const warning = "Your last request may have gone through";
  const retryButton = () => find(render(input).tree, p => p.children === "Retry order request");
  beforeEach(() => saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2" } }, items));

  it.each(["submit", "draft"] as const)("does not warn about a lost answer until the first %s has lost it", async purpose => {
    let lose = () => {};
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) =>
      name === "portal_quote_order" ? quote(payload) : new Promise((_, reject) => { lose = () => reject(new Error("response lost")); }));
    if (purpose === "submit") await place(input);
    else render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(session.getItem(portalAttemptKey(scope))).not.toBeNull());
    const sending = render(input);
    expect(says(sending.tree, "Sending your request")).toBe(true);
    expect(says(sending.tree, warning)).toBe(false);
    expect(retryButton()).toBeUndefined();
    // Every field is locked, but no review is being prepared.
    expect(sending.shop.props).toMatchObject({ locked: true, disabled: true, preparing: false });
    lose();
    await settled(input);
    expect(says(render(input).tree, warning)).toBe(true);
    expect(retryButton()).toBeDefined();
    // The same after a reload; a retry says that it is being sent, and only offers itself again when it gets no answer either.
    hooks.values = [];
    expect(says(render(input).tree, warning)).toBe(true);
    const retried = retry(input);
    expect(says(render(input).tree, "Sending your request")).toBe(true);
    expect(retryButton()).toBeUndefined();
    lose();
    await retried;
    expect(retryButton()).toBeDefined();
  });

  it("says a review is being prepared only while its prices are fetched", async () => {
    transport.send.mockImplementation(async (_brewery: string, _name: string, payload: Parameters<typeof quote>[0]) => quote(payload));
    render(input).shop.props.controls!.review!();
    expect(render(input).shop.props.preparing).toBe(true);
    expect(says(render(input).tree, "Sending your request")).toBe(false);
    await settled(input);
    expect(render(input).dialog.props.open).toBe(true);
  });
});

describe("Back after a draft is saved or placed (#2786)", () => {
  const oneDate = { ...props, initial: { ...props.initial!, fields: { ...fields, lines: [fields.lines[0]] } } };
  const succeeds = () => transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) =>
    name === "portal_quote_order" ? quote(payload) : { order_id: orderId });

  it.each(["draft", "submit"] as const)("drops the pages kept for Back once the %s has gone through, after leaving the cart", async purpose => {
    succeeds();
    if (purpose === "submit") await place(oneDate);
    else render(oneDate).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.refresh).toHaveBeenCalledOnce());
    // Refreshing first would reload the cart's own address, not the page it goes to.
    expect(transport.push.mock.invocationCallOrder[0]).toBeLessThan(transport.refresh.mock.invocationCallOrder[0]);
  });

  it("does not refresh a cart that stays open with the rest of a split order", async () => {
    submitWithLostResponse();
    await place();
    await settled();
    succeeds();
    await retry();
    expect(render().shop.props.quantities).toEqual({ [laterId]: "3" });
    expect(transport.refresh).not.toHaveBeenCalled();
  });
});

describe("checking an older cart before using an order link", () => {
  const reorder = { ...props, initial: undefined, reorder: { orderNo: "ORD-0005", shipToId: shipTo, lines: [{ skuId: stockId, qty: 2 }], removed: [] } };
  const older = { ...scope, draft: { id: "tab-123" } };
  const key = workingCartKey(older);
  beforeEach(() => {
    local.setItem(key, JSON.stringify({
      savedAt: Date.now(), leftSince: 123, fields,
      lines: [{ skuId: stockId, qty: "0", name: "Pils" }, { skuId: laterId, qty: "3", name: "IPA", offer: releaseId }],
    }));
  });

  it("shows only the beer that will be restored, then applies the weekly link after dismissal", async () => {
    const digest = { ...props, initial: undefined, section: "pre-order" as const, autoSuggest: true, suggested: [{ skuId: laterId, releaseId, qty: 4 }] };
    const page = render(digest);
    expect(transport.suggest).not.toHaveBeenCalled();
    const list = find(page.tree, p => Array.isArray(p.children) && p.children.some(child => child?.type === "li"))!;
    const preview = renderToStaticMarkup(list);
    expect(preview).toContain("3 × IPA");
    expect(preview).not.toContain("Pils");
    const dismiss = find(page.tree, p => p.title === "Dismiss older cart")!;
    await (dismiss.props.onDelete as () => Promise<boolean>)();
    expect(render(digest).shop.props.quantities).toEqual({ [laterId]: "4" });
    expect(working()?.offers).toEqual({ [laterId]: releaseId });
  });

  it.each(["restore", "storage", "conflict"])("adds Reorder only after resolving the older copy via %s", async path => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    const before = local.getItem(key);
    const page = render(reorder);
    const restore = find(page.tree, p => p.children === "Restore older cart")!;
    expect(local.getItem(key)).toBe(before);
    expect(transport.replace).not.toHaveBeenCalled();
    if (path !== "restore") saveWorkingCart(() => local, older, { fields, qty: { [laterId]: "5" }, leftSince: 123 }, items);
    if (path === "storage") events.dispatchEvent(Object.assign(new Event("storage"), { key }));
    else await (restore.props.onClick as () => Promise<void>)();
    if (path === "conflict") {
      const stale = render(reorder);
      expect(find(stale.tree, p => p.children === "Your cart changed in another tab. Your choice was not saved.")).toBeDefined();
      const load = find(stale.tree, p => p.children === "Load latest cart")!;
      (load.props.onClick as () => void)();
    }
    expect(render(reorder).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: path === "restore" ? "3" : "5" });
    expect(transport.replace).toHaveBeenCalledExactlyOnceWith("/portal", { scroll: false });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("keeps an older cart unchecked and Reorder pending when storage fills up", async () => {
    const before = local.getItem(key);
    const page = render(reorder);
    const dismiss = find(page.tree, p => p.title === "Dismiss older cart")!;
    vi.spyOn(local, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
    expect(await (dismiss.props.onDelete as () => Promise<boolean>)()).toBe(false);
    const failed = render(reorder);
    expect(find(failed.tree, p => p.error === "Could not save your choice. Free up browser storage and try again.")).toBeDefined();
    expect(local.getItem(key)).toBe(before);
    expect(transport.replace).not.toHaveBeenCalled();
    expect(await (dismiss.props.onDelete as () => Promise<boolean>)()).toBe(true);
    expect(render(reorder).shop.props.quantities).toEqual({ [stockId]: "2" });
    expect(transport.replace).toHaveBeenCalledTimes(1);
  });
});

describe("cart-aware date suggestions", () => {
  const input = { ...props, initial: undefined, section: "pre-order" as const, suggested: [{ skuId: laterId, releaseId, qty: 4 }] };

  it("uses the rendered empty-cart suggestions without spending another request", async () => {
    vi.useFakeTimers();
    try {
      expect(render(input).shop.props.model.preOrder?.suggested).toEqual(["2026-12-20"]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(transport.suggest).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("waits for a pause in cart edits and cancels superseded timers", async () => {
    vi.useFakeTimers();
    try {
      render(input);
      for (const qty of ["1", "12", "120"]) {
        render(input).shop.props.controls!.quantity!(stockId, qty);
        expect(render(input).shop.props.model.preOrder?.suggested).toEqual([]);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(transport.suggest).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      expect(transport.suggest).toHaveBeenCalledTimes(1);
      expect(transport.suggest.mock.calls[0][2]).toEqual({ cart: [{ skuId: stockId, qty: 120 }] });
      expect(render(input).shop.props.quantities).toEqual({ [stockId]: "120" });
    } finally { vi.clearAllTimers(); vi.useRealTimers(); }
  });

  it("keeps the latest cart fit when an older response arrives after a quantity edit", async () => {
    type Suggestions = NonNullable<ComponentProps<typeof Cart>["suggested"]>;
    const older = Promise.withResolvers<Suggestions>();
    const latest = Promise.withResolvers<Suggestions>();
    transport.suggest.mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise);
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "1" } }, items);
    render(input);
    await vi.waitFor(() => expect(transport.suggest).toHaveBeenCalledTimes(1));
    render(input).shop.props.controls!.quantity!(stockId, "2");
    expect(render(input).shop.props.model.preOrder?.suggested).toEqual([]);
    await vi.waitFor(() => expect(transport.suggest).toHaveBeenCalledTimes(2));
    latest.resolve([{ skuId: laterId, releaseId, qty: 2 }]);
    await vi.waitFor(() => expect(render(input).shop.props.model.preOrder?.suggested).toEqual(["2026-12-20"]));
    older.resolve(input.suggested);
    await Promise.resolve();
    render(input).shop.props.controls!.suggest!("2026-12-20");
    expect(render(input).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "2" });
  });

  it("does not fetch or prefill suggestions when order recovery cannot be read", () => {
    vi.spyOn(session, "getItem").mockImplementation(() => { throw new Error("storage blocked"); });
    const page = render({ ...input, autoSuggest: true });
    expect(page.shop.props.locked).toBe(true);
    expect(page.shop.props.quantities).toEqual({});
    expect(page.shop.props.model.preOrder?.suggested).toEqual([]);
    expect(transport.suggest).not.toHaveBeenCalled();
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

  it("does not top up an existing cart or resurrect a removed suggestion, even on a digest reload", async () => {
    transport.suggest.mockResolvedValue(digest.suggested);
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2" } }, items);
    expect(render(digest).shop.props.quantities).toEqual({ [stockId]: "2" });
    await vi.waitFor(() => expect(render(digest).shop.props.model.preOrder?.suggested).toEqual(["2026-12-20"]));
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

  it.each(["draft", "pending"] as const)("leaves a %s and the separate working cart untouched", source => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "7" } }, items);
    if (source === "pending") {
      session.setItem(portalAttemptKey(scope), JSON.stringify({
        scope, fields, purpose: "draft", command: "portal_create_order", requestId: crypto.randomUUID(),
        input: { ...fields, expectedIdentity: { actorId: scope.actorId, customerId: scope.customerId } },
      }));
    }
    expect(render({ ...digest, initial: source === "pending" ? undefined : props.initial }).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(working()?.qty).toEqual({ [stockId]: "7" });
    expect(transport.send).not.toHaveBeenCalled();
  });
});

describe("Reorder adds to the buyer's cart (#2515)", () => {
  const cart = { ...props, initial: undefined };
  const reorder = { ...cart, reorder: { orderNo: "ORD-0005", shipToId: shipTo, lines: [{ skuId: stockId, qty: 2 }, { skuId: laterId, qty: 1 }], removed: [] as string[] } };
  const reload = (input: ComponentProps<typeof Cart>) => { hooks.values = []; hooks.effects = []; return render(input); };

  it("keeps the beer already in the cart, says what it added and leaves the reorder address", () => {
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Mine" }, qty: { [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    expect(render(reorder).shop.props).toMatchObject({ quantities: { [stockId]: "2", [laterId]: "3" }, sharedCart: true });
    expect(transport.toast).toHaveBeenCalledExactlyOnceWith("Added 2 items from ORD-0005.", expect.anything());
    expect(transport.replace).toHaveBeenCalledExactlyOnceWith("/portal", { scroll: false });
    // Pre-order, Invoices and back: the browser's cart holds it all.
    expect(working()).toMatchObject({ fields: { poNumber: "Mine" }, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } });
    expect(reload({ ...cart, section: "pre-order" }).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("names sold-out beer and counts only units added on the first available release (#2922)", () => {
    const sold = { ...items[1].releases[0], releaseId: "sold", badge: "out" };
    const mixed = { ...reorder, items: [
      { ...items[0], badge: null, releases: [sold] },
      { ...items[1], badge: "out", releases: [sold, ...items[1].releases] },
    ] };
    const page = render(mixed);
    expect(page.shop.props.quantities).toEqual({ [laterId]: "1" });
    expect(working()?.offers).toEqual({ [laterId]: releaseId });
    expect(find(page.tree, p => p.children === "Not added from ORD-0005: Pils. Check availability and pre-order limits.")).toBeTruthy();
    expect(transport.toast).toHaveBeenCalledExactlyOnceWith("Added 1 item from ORD-0005.", expect.anything());
  });

  it("names every sold-out package without a success message (#2922)", () => {
    const page = render({ ...reorder, items: items.map(item => ({
      ...item, badge: "out", releases: item.releases.map(r => ({ ...r, badge: "out" })),
    })) });
    expect(page.shop.props.quantities).toEqual({});
    expect(find(page.tree, p => p.children === "Not added from ORD-0005: Pils, IPA. Check availability and pre-order limits.")).toBeTruthy();
    expect(transport.toast).not.toHaveBeenCalled();
  });

  it("names a release the buyer has exhausted without reporting an addition (#2922)", () => {
    const capped = { ...items[1].releases[0], batchId: "batch", bblPerUnit: 0.1, limitLeftBbl: 0 };
    const page = render({ ...cart, items: [{ ...items[1], releases: [capped] }],
      reorder: { ...reorder.reorder, lines: [{ skuId: laterId, qty: 1 }] } });
    expect(page.shop.props.quantities).toEqual({});
    expect(find(page.tree, p => p.children === "Not added from ORD-0005: IPA. Check availability and pre-order limits.")).toBeTruthy();
    expect(transport.toast).not.toHaveBeenCalled();
  });

  it("does not switch or increase a sold-out cart selection even when stock is available (#2922)", () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [laterId]: "1" }, offers: { [laterId]: releaseId } }, items);
    const page = render({ ...cart, items: [{ ...items[1], badge: "in", releases: [{ ...items[1].releases[0], badge: "out" }] }],
      reorder: { ...reorder.reorder, lines: [{ skuId: laterId, qty: 4 }] } });
    expect(page.shop.props.quantities).toEqual({ [laterId]: "1" });
    expect(working()?.offers).toEqual({ [laterId]: releaseId });
    expect(transport.toast).not.toHaveBeenCalled();
  });

  it("does not raise the quantities when tapped twice", () => {
    render(reorder);
    transport.toast.mockReset();
    expect(reload(reorder).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "1" });
    expect(transport.toast).toHaveBeenCalledExactlyOnceWith("Everything from ORD-0005 is already in your cart.", expect.anything());
  });

  it("uses the old order's ship-to only when all the beer in the cart comes from it", () => {
    const annex = "00000000-0000-4000-8000-000000000011";
    const twoDocks = [{ ...shipTos[0], is_default: true }, { id: annex, label: "Annex", country: "US" }];
    const toAnnex = { ...reorder, shipTos: twoDocks, reorder: { ...reorder.reorder, shipToId: annex } };
    render(toAnnex);
    expect(restoreWorkingCart(() => local, scope, items, twoDocks, Date.now())?.fields.shipToId).toBe(annex);
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "1" } }, items);
    reload(toAnnex);
    expect(restoreWorkingCart(() => local, scope, items, twoDocks, Date.now())?.fields).toMatchObject({ shipToId: shipTo, poNumber: "PO-7" });
    // The buyer had taken everything out, so all the beer in the cart now comes from the old order.
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "0" } }, items);
    reload(toAnnex);
    expect(restoreWorkingCart(() => local, scope, items, twoDocks, Date.now())?.fields).toMatchObject({ shipToId: annex, poNumber: "PO-7" });
    // Nothing was added: every line is refused, or has left the catalog. Beer added next is not from that order.
    for (const nothing of [{ lines: [{ skuId: stockId, qty: 2.5 }] }, { lines: [], removed: ["Old lager"] }]) {
      local.removeItem(workingCartKey(scope));
      reload({ ...toAnnex, reorder: { ...toAnnex.reorder, ...nothing } }).shop.props.controls!.quantity!(laterId, "1");
      render(toAnnex);
      expect(restoreWorkingCart(() => local, scope, items, twoDocks, Date.now())).toMatchObject({ qty: { [laterId]: "1" }, fields: { shipToId: shipTo } });
    }
  });

  it("names what can no longer be ordered, also once the address has changed", () => {
    const gone = { ...reorder, reorder: { ...reorder.reorder, lines: [], removed: ["Old lager"] } };
    const notice = (input: ComponentProps<typeof Cart>) => find(render(input).tree, p => p.children === "None of these can be ordered now: Old lager.");
    expect(notice(gone)).toBeTruthy();
    expect(notice(cart)).toBeTruthy();
    // A cart whose last beer was taken out holds nothing to review either.
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "0" } }, items);
    hooks.values = []; hooks.effects = [];
    expect(notice(gone)).toBeTruthy();
    expect(transport.toast).not.toHaveBeenCalled();
  });

  it.each([
    ["a fraction on the old order", "2", 2.5],
    ["more than the portal takes on the old order", "2", 1200],
    ["a refused quantity in the cart", "1.5", 2],
  ])("skips %s, names the beer and leaves the cart's line alone", (_, held, old) => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: held } }, items);
    const skipping = { ...reorder, reorder: { ...reorder.reorder, lines: [{ skuId: stockId, qty: old }] } };
    const says = (node: ReactNode) => find(node, p => p.children === "Not added from ORD-0005: Pils. Here you can order whole quantities up to 999. For anything else, contact the brewery.");
    const notice = (input: ComponentProps<typeof Cart>) => find(render(input).tree, p => typeof p.ref === "function" && Boolean(says(p.children as ReactNode)));
    // On a phone it follows the catalog, so it is scrolled into view: there may be no other sign that nothing was added.
    const node = { scrollIntoView: vi.fn() };
    (notice(skipping)!.props.ref as (node: unknown) => void)(node);
    expect(node.scrollIntoView).toHaveBeenCalled();
    expect(render(skipping).shop.props).toMatchObject({ quantities: { [stockId]: held }, disabled: held === "1.5" });
    expect(working()?.qty).toEqual({ [stockId]: held });
    expect(transport.toast).not.toHaveBeenCalled();
    // The address has changed; the message stays.
    expect(notice(cart)).toBeTruthy();
  });

  it("scrolls to the beer it left out: on a phone the messages follow the catalog, below the screen", () => {
    const wrappers = (input: ComponentProps<typeof Cart>) => {
      const found: ReactNode[] = [];
      find(reload(input).tree, p => { if (typeof p.ref === "function") found.push(p.children as ReactNode); return false; });
      return found;
    };
    const gone = { removed: ["Old lager"] };
    const skipped = { lines: [{ skuId: stockId, qty: 2.5 }] };
    const after = (part: object) => wrappers({ ...reorder, reorder: { ...reorder.reorder, ...part } });
    expect(says(after({ ...gone, lines: [] })[0], "None of these can be ordered now: Old lager.")).toBe(true);
    // Some of it was added: the toast does not mention the rest.
    expect(says(after(gone)[0], "Removed unavailable or unpriced items: Old lager.")).toBe(true);
    // Both messages share one wrapper, so scrolling to one does not push the other off the screen.
    const both = after({ ...gone, ...skipped });
    expect(both).toHaveLength(1);
    expect(says(both[0], "Removed unavailable or unpriced items: Old lager.")).toBe(true);
    expect(says(both[0], "Not added from ORD-0005: Pils.")).toBe(true);
    // A draft that opens without a package it had is not a reorder: the page stays at its top.
    expect(wrappers({ ...props, initial: { ...props.initial!, removed: ["Old lager"] } })).toEqual([]);
  });

  describe("with the shop open in two tabs (#2632)", () => {
    /** A tab with its own screen, storage events and Web Lock. Both tabs share the browser's cart.
     *  As in a browser, a save waits for the lock: here, until the tab is next shown. */
    function openTab(input: ComponentProps<typeof Cart>) {
      const own = { values: [] as unknown[], window: new EventTarget(), saves: [] as (() => void)[] };
      let screen: ReturnType<typeof render>;
      function switchTo() {
        hooks.values = own.values;
        vi.stubGlobal("window", own.window);
        vi.stubGlobal("navigator", { locks: { request: (_key: string, save: () => void) => { own.saves.push(save); } } });
      }
      function show() {
        switchTo();
        for (const save of own.saves.splice(0)) save();
        screen = render(input);
        return screen;
      }
      show();
      return {
        show,
        /** Types on the screen as it was last shown, which may be out of date. */
        edit(skuId: string, qty: string) {
          switchTo();
          screen.shop.props.controls!.quantity!(skuId, qty);
          show();
          return show().shop.props;
        },
        hearChange() {
          show();
          own.window.dispatchEvent(Object.assign(new Event("storage"), { key: workingCartKey(scope) }));
          return show().shop.props;
        },
        loadLatest() {
          (find(show().tree, p => p.children === "Load latest cart")!.props.onClick as () => void)();
          return show().shop.props;
        },
      };
    }
    const release = { [laterId]: releaseId };
    beforeEach(() => saveWorkingCart(() => local, scope, { fields, qty: { [laterId]: "3" }, offers: release }, items));

    it("shows the reorder in the other tab, and does not add it again when that tab takes the beer out", () => {
      const other = openTab(cart);
      const reordering = openTab(reorder);
      reordering.show();
      expect(other.hearChange().quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
      other.edit(stockId, "0");
      // The reorder address may not have changed yet.
      expect(reordering.hearChange().quantities).toEqual({ [stockId]: "0", [laterId]: "3" });
      expect(working()?.qty).toEqual({ [stockId]: "0", [laterId]: "3" });
      expect(transport.toast).toHaveBeenCalledTimes(1);
    });

    it("keeps the reorder when the other tab edits its old cart before it hears of it", () => {
      const other = openTab(cart);
      openTab(reorder).show();
      expect(other.edit(laterId, "9").locked).toBe(true);
      expect(working()?.qty).toEqual({ [stockId]: "2", [laterId]: "3" });
      expect(other.loadLatest()).toMatchObject({ quantities: { [stockId]: "2", [laterId]: "3" }, locked: false });
    });

    it("does not put the reorder over a cart the other tab changed while it was opening", () => {
      const reordering = openTab(reorder);
      saveWorkingCart(() => local, scope, { fields, qty: { [laterId]: "9" }, offers: release }, items);
      expect(reordering.show().shop.props.locked).toBe(true);
      expect(working()?.qty).toEqual({ [laterId]: "9" });
      expect(reordering.loadLatest()).toMatchObject({ quantities: { [laterId]: "9" }, locked: false });
    });
  });

  it("waits while an earlier request is unconfirmed", () => {
    session.setItem(portalAttemptKey(scope), JSON.stringify({
      scope, fields, purpose: "draft", command: "portal_create_order", requestId: crypto.randomUUID(),
      input: { ...fields, expectedIdentity: { actorId: scope.actorId, customerId: scope.customerId } },
    }));
    expect(render(reorder).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(transport.toast).not.toHaveBeenCalled();
    expect(transport.replace).not.toHaveBeenCalled();
  });
});

describe("unsaved edits to an opened draft (#2515)", () => {
  const reload = (input = props) => { hooks.values = []; hooks.effects = []; return render(input); };
  function edit() {
    render().shop.props.controls!.quantity!(stockId, "6");
    render().shop.props.controls!.po!("PO-8");
    render();
  }

  it.each([false, true])("restore pre-rollout unsaved edits only when their old version still matches (saved since: %s)", async changed => {
    const legacyVersion = JSON.stringify([shipTo, "PO-7", "Back door", null, [`${stockId},2,`, `${laterId},3,${releaseId}`].sort()]);
    const initial = reconcilePortalOrder({
      order: { id: orderId, order_no: 5, status: "draft", ship_to_id: shipTo, po_number: "PO-7", note: "Back door", requested_ship_date: null },
      lines: [
        { id: Object.keys(expectedLines)[0], sku_id: stockId, qty_ordered: changed ? 4 : 2 },
        { id: Object.keys(expectedLines)[1], sku_id: laterId, qty_ordered: 3, release_id: releaseId },
      ],
    }, items, shipTos);
    const input = { ...props, initial };
    saveWorkingCart(() => local, { ...scope, draft: { id: orderId, version: legacyVersion } },
      { fields: { ...fields, note: "My unsaved note" }, qty: { [stockId]: "6", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    expect(reload(input).shop.props).toMatchObject({
      quantities: { [stockId]: changed ? "4" : "6", [laterId]: "3" },
      model: { note: changed ? "Back door" : "My unsaved note" },
    });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[2]).toMatchObject({ orderId, expectedLines: initial.expectedLines, note: changed ? "Back door" : "My unsaved note" });
  });

  it("survive leaving the draft, apart from the buyer's own cart", () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "9" } }, items);
    edit();
    expect(reload({ ...props, initial: undefined }).shop.props.quantities).toEqual({ [stockId]: "9" });
    expect(reload().shop.props).toMatchObject({ quantities: { [stockId]: "6", [laterId]: "3" }, model: { po: "PO-8" } });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("still name what the saved draft lost, on every visit", () => {
    const lost = { ...props, initial: { ...props.initial!, removed: ["Old lager"], releasesClosed: ["IPA"] } };
    render(lost).shop.props.controls!.quantity!(stockId, "6");
    render(lost);
    const says = (text: string) => find(reload(lost).tree, p => typeof p.children === "string" && p.children.includes(text));
    expect(says("Removed unavailable or unpriced items: Old lager.")).toBeTruthy();
    expect(says("has closed for IPA.")).toBeTruthy();
  });

  it("take back a beer that left the catalog and returned, at the draft's quantity and release", async () => {
    const without = { ...props, items: [items[0]], initial: { ...props.initial!, fields: { ...fields, lines: [fields.lines[0]] }, removed: ["IPA"] } };
    render(without).shop.props.controls!.po!("PO-8");
    render(without);
    expect(reload().shop.props).toMatchObject({ quantities: { [stockId]: "2", [laterId]: "3" }, model: { po: "PO-8" } });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render().shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls[0][2].lines).toEqual(fields.lines);
  });

  it.each([["0", "0"], ["", "3"]])("reopen a line left at %j as %j", (left, reopened) => {
    render().shop.props.controls!.quantity!(laterId, left);
    render();
    expect(reload().shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: reopened });
  });

  it("keep a line on packaged stock when the draft had it on a release", async () => {
    const inStock = { ...props, items: items.map(item => ({ ...item, badge: "in" })) };
    render(inStock).shop.props.controls!.offer!(laterId, "");
    render(inStock);
    reload(inStock);
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(inStock).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls[0][2].lines).toEqual([{ skuId: stockId, qty: 2 }, { skuId: laterId, qty: 3 }]);
  });

  it("do not name a closed release for a beer taken out of the draft", () => {
    const closed = { ...props, initial: { ...props.initial!, releasesClosed: ["Pils", "IPA"] } };
    render(closed).shop.props.controls!.quantity!(laterId, "0");
    render(closed);
    const notice = find(reload(closed).tree, p => typeof p.children === "string" && p.children.includes("has closed for"));
    expect(notice?.props.children).toBe("The release you chose has closed for Pils. Check where each now orders from and the requested date.");
  });

  it("never take in the lines of another order's pending request", async () => {
    session.setItem(portalAttemptKey(scope), JSON.stringify({
      scope, fields: { ...fields, lines: [{ skuId: stockId, qty: 7 }] }, purpose: "draft", command: "portal_create_order", requestId: crypto.randomUUID(),
      input: { ...fields, lines: [{ skuId: stockId, qty: 7 }], expectedIdentity: { actorId: scope.actorId, customerId: scope.customerId } },
    }));
    expect(render().shop.props.quantities).toEqual({ [stockId]: "7" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry();
    render().shop.props.controls!.quantity!(laterId, "1");
    render();
    expect(reload().shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
  });

  it("give way to a draft saved again since, and are forgotten once saved", async () => {
    edit();
    expect(reload({ ...props, initial: { ...props.initial!, version: "v2" } }).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    reload(); edit();
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render().shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls[0][2]).toMatchObject({ poNumber: "PO-8", lines: [{ skuId: stockId, qty: 6 }, { skuId: laterId, qty: 3 }] });
    expect(reload().shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
  });
});

describe("portal cart draft retry", () => {
  it.each(["edited", "offline"].flatMap(source => [null, "2026-12-15", "2026-12-21", "clear"].map(date => ({ source, date }))))
  ("preserves the buyer's date through a mixed draft ($source, $date)", async ({ source, date }) => {
    const requested = date === "clear" ? null : date;
    const draftFields = { ...fields, requestedShipDate: date === "clear" ? "2026-12-21" : date };
    const input = { ...props, initial: source === "offline" ? undefined : { ...props.initial!, fields: draftFields } };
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
      order: { id: orderId, order_no: 5, status: "draft", ship_to_id: payload.shipToId, po_number: payload.poNumber, note: payload.note, requested_ship_date: payload.requestedShipDate },
      lines: payload.lines.map(line => ({ id: crypto.randomUUID(), sku_id: line.skuId, qty_ordered: line.qty, release_id: line.releaseId })),
    }, items, shipTos);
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
    const input = { ...props, initial: draftId ? props.initial : undefined };
    if (!draftId) saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    transport.send.mockRejectedValueOnce(new Error("response lost"));
    render(input).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope)?.purpose).toBe("draft"));
    await settled(input);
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
    const input = { ...props, items: catalog, initial: draft ? { ...props.initial!, fields: allFields } : undefined };
    if (draft) saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Independent" }, qty: { [stockId]: "9" } }, catalog);
    else saveWorkingCart(() => local, scope, { fields: allFields, qty: Object.fromEntries(allFields.lines.map(l => [l.skuId, String(l.qty)])), offers: Object.fromEntries(allFields.lines.map(l => [l.skuId, l.releaseId ?? ""])) }, catalog);
    let submits = 0;
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      if (++submits === 2) throw new Error("response lost");
      return { order_id: orderId };
    });
    await place(input);
    await settled(input);
    const pending = transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote")[1];
    expect(render(input).shop.props.quantities).toEqual({ [laterId]: "3", ...(third ? { [lastId]: "4" } : {}) });
    expect((draft ? rest(orderId, catalog) : restoreWorkingCart(() => local, scope, catalog, shipTos, Date.now()))?.qty ?? {}).toEqual(third ? { [lastId]: "4" } : {});
    if (reload) hooks.values = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("Rate limited", 429, "rate_limited"));
    await retry(input);
    expect(transport.send.mock.calls.at(-1)).toEqual(pending);
    expect(restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope)?.requestId).toBe(pending[3]);
    expect((draft ? rest(orderId, catalog) : restoreWorkingCart(() => local, scope, catalog, shipTos, Date.now()))?.qty ?? {}).toEqual(third ? { [lastId]: "4" } : {});
    await retry(input);
    expect(transport.send.mock.calls.at(-1)).toEqual(pending);
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    // The buyer is told that the rest of a split draft is not ordered, also when Retry was used after a reload.
    if (third && (draft || !reload)) {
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
    expect(rest()?.qty).toEqual({ [laterId]: "3" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render().shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[1]).toBe("portal_create_order");
    expect(rest()).toBeNull();
  });

  it("persists unsent release quantities before the saved draft's first submit reaches transport", async () => {
    submitWithLostResponse();
    const send = transport.send.getMockImplementation()!;
    let beforeTransport: unknown;
    transport.send.mockImplementation(async (...args) => {
      if (args[1] === "portal_submit_quote") {
        beforeTransport = { cart: rest(), attempt: restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope) };
      }
      return send(...args);
    });
    await place();
    await settled();
    expect(beforeTransport).toMatchObject({
      cart: { qty: { [laterId]: "3" }, offers: { [laterId]: releaseId } },
      attempt: { fields: { lines: [fields.lines[0]] } },
    });
    expect(rest()?.qty).toEqual({ [laterId]: "3" });
  });

  it.each([false, true])("retries only the uncertain first order and keeps the unsent cart (reload: %s)", async reload => {
    submitWithLostResponse();
    await place();
    await settled();
    const first = transport.send.mock.calls.find(call => call[1] === "portal_submit_quote")!;
    if (reload) hooks.values = [];
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    await retry();
    expect(transport.send.mock.calls.at(-1)).toEqual(first);
    expect(transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote")).toHaveLength(2);
    expect(rest()?.qty).toEqual({ [laterId]: "3" });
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
    await settled();
    const first = transport.send.mock.calls.find(call => call[1] === "portal_submit_quote")!;
    transport.send.mockRejectedValueOnce(new CommandResponseError("Rate limited", 429, "rate_limited"));
    await retry();
    expect(transport.send.mock.calls.at(-1)).toEqual(first);
    expect(restorePortalAttempt(session.getItem(portalAttemptKey(scope)), scope)?.requestId).toBe(first[3]);
    expect(rest()?.qty).toEqual({ [laterId]: "3" });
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
    await settled();
    expect(rest()).toBeNull();
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(render().shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
  });
});

describe("portal cart definitive retry refusal", () => {
  const reordered = { ...props, initial: undefined, reorder: { orderNo: "ORD-0005", shipToId: shipTo, lines: [{ skuId: stockId, qty: 2 }], removed: [] } };

  it("unlocks the unchanged cart and closes its expired review after an uncertain send", async () => {
    const input = reordered;
    submitWithLostResponse();
    await place(input);
    await settled(input);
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

  it("keeps the release that was reviewed, even when stock arrives after the refusal", async () => {
    const input = { ...props, initial: undefined };
    // The buyer never chose an offer: this beer was only sold from the release.
    saveWorkingCart(() => local, scope, { fields, qty: { [laterId]: "3" } }, items);
    submitWithLostResponse();
    await place(input);
    await settled(input);
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    expect(working()?.offers).toEqual({ [laterId]: releaseId });
  });

  it.each(["new", "draft", "reorder"].flatMap(source => [1, 2].flatMap(failedOrder => [false, true].map(reload => ({ source, failedOrder, reload })))))
  ("restores every unplaced split line ($source, failed order: $failedOrder, reload: $reload)", async ({ source, failedOrder, reload }) => {
    const lastId = "00000000-0000-4000-8000-000000000009";
    const lastRelease = "00000000-0000-4000-8000-000000000010";
    const catalog = [...items, { ...items[1], skuId: lastId, name: "Stout", releases: [{ ...items[1].releases[0], releaseId: lastRelease, shipsFrom: "2026-12-27" }] }];
    const allFields = { ...fields, lines: [...fields.lines, { skuId: lastId, qty: 4, releaseId: lastRelease }] };
    const allQty = { [stockId]: "2", [laterId]: "3", [lastId]: "4" };
    const input = { ...props, items: catalog, section: "pre-order" as const,
      initial: source === "draft" ? { ...props.initial!, fields: allFields } : undefined,
      reorder: source === "reorder" ? reordered.reorder : undefined };
    // Reorder adds stock to an earlier split draft's rest; the buyer's own cart is separate.
    if (source === "reorder") keepEarlier({
      fields, qty: { [laterId]: "3", [lastId]: "4" }, offers: { [laterId]: releaseId, [lastId]: lastRelease },
    }, catalog);
    const kept = () => source === "new" ? restoreWorkingCart(() => local, scope, catalog, shipTos, Date.now()) : rest(source === "draft" ? orderId : earlierId, catalog);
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
    await settled(input);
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
    const remainder = kept();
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
    expect(kept()).toBeNull();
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
    await settled(input);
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
    const input = source === "draft" ? { ...props, initial: { ...props.initial!, fields: { ...fields, lines: [fields.lines[0]] } } } : reordered;
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Browser" }, qty: { [stockId]: "9" } }, items);
    const earlier: Record<string, string> = source === "draft" ? { [laterId]: "8" } : { [stockId]: "1" };
    keepEarlier({ fields: { ...fields, poNumber: "Earlier split" }, qty: earlier, offers: { [laterId]: releaseId } });
    const refusal = new CommandResponseError("quote expired; review the order again", 409, "conflict");
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      throw resumed ? new Error("response lost") : refusal;
    });
    await place(input);
    await settled(input);
    const reopened = resumed ? { ...props, initial: undefined } : input;
    if (resumed) {
      hooks.values = []; hooks.effects = [];
      transport.send.mockRejectedValueOnce(refusal);
      await retry(reopened);
    }
    const cart = render(reopened);
    expect(cart.shop.props.quantities).toEqual({ [stockId]: "2" });
    expect(cart.shop.props.locked).toBe(false);
    expect(rest(earlierId)).toMatchObject({ fields: { poNumber: "Earlier split" }, qty: source === "draft" ? earlier : { [stockId]: "2" } });
    expect(working()).toMatchObject({ fields: { poNumber: "Browser" }, qty: { [stockId]: "9" } });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    cart.shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    expect(transport.send.mock.calls.at(-1)?.[1]).toBe(source === "draft" ? "portal_update_draft_order" : "portal_create_order");
    expect(rest(earlierId)?.qty).toEqual(source === "draft" ? earlier : undefined);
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
    await settled();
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
    expect(rest()).toBeNull();
    expect(working()?.fields.poNumber).toBe("Independent");
  });

  it("keeps a refused split draft as that draft when retried on Order now", async () => {
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "9" } }, items);
    submitWithLostResponse();
    await place();
    await settled();
    hooks.values = []; hooks.effects = [];
    const reopened = { ...props, initial: undefined };
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(reopened);
    expect(render(reopened).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(rest()).toBeNull();
    render(reopened).shop.props.controls!.quantity!(stockId, "4");
    render(reopened);
    expect(rest()).toBeNull();
    expect(working()?.qty).toEqual({ [stockId]: "9" });
    transport.send.mockResolvedValueOnce({ order_id: orderId });
    render(reopened).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    const saved = transport.send.mock.calls.at(-1)!;
    expect(saved[1]).toBe("portal_update_draft_order");
    expect(saved[2]).toMatchObject({ orderId, expectedLines, lines: [{ skuId: stockId, qty: 4 }, { skuId: laterId, qty: 3, releaseId }] });
  });

  it.each(["draft", "reorder"] as const)("restores the new cart even when its pending request is opened on a %s page", async source => {
    const input = { ...props, initial: undefined };
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId } }, items);
    submitWithLostResponse();
    await place(input);
    await settled(input);
    hooks.values = []; hooks.effects = [];
    const reopened = source === "draft"
      ? { ...props, initial: { ...props.initial!, fields: { ...fields, poNumber: "Different order", lines: [fields.lines[1]] } } }
      : { ...reordered, reorder: { ...reordered.reorder, lines: [{ skuId: stockId, qty: 9 }] } };
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(reopened);
    expect(render(reopened).shop.props.quantities).toEqual({ [stockId]: "2", [laterId]: "3" });
    expect(working()).toMatchObject({ fields: { poNumber: "PO-7" }, qty: { [stockId]: "2", [laterId]: "3" } });
    expect(rest()).toBeNull();
  });

  it("keeps a combined shipment and the buyer's undated choice when no later order was staged", async () => {
    const input = { ...props, initial: undefined };
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "2", [laterId]: "3" }, offers: { [laterId]: releaseId }, shipWith: { "": "2026-12-20" } }, items);
    submitWithLostResponse();
    await place(input);
    await settled(input);
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("quote expired; review the order again", 409, "conflict"));
    await retry(input);
    expect(working()).toMatchObject({ fields: { requestedShipDate: null }, shipWith: { "": "2026-12-20" } });
    expect(render(input).shop.props.model.summary.shipments).toHaveLength(1);
  });

  it.each([[429, "rate_limited"], [503, "admission_unavailable"]] as const)("keeps a still-valid review after first-send admission refusal %s", async (status, code) => {
    const input = reordered;
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      throw new CommandResponseError("Try again later", status, code);
    });
    await place(input);
    await settled(input);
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
    await settled(input);
    hooks.values = []; hooks.effects = [];
    transport.send.mockRejectedValueOnce(new CommandResponseError("Only 2 left in this release", 400, "bad_request"));
    await retry(input);
    expect(render(input).shop.props.quantities).toEqual({ [laterId]: "3" });
    expect(render(input).shop.props.locked).toBe(false);
    expect(working()?.qty).toEqual({ [stockId]: "9" });
    expect(rest()).toBeNull();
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

describe("a draft discarded while its request has no answer (#2533)", () => {
  const newCart = { ...props, initial: undefined };
  const reload = (input: ComponentProps<typeof Cart>) => { hooks.values = []; hooks.effects = []; return render(input); };
  /** The buyer opens the page of an order that was cancelled while still a draft. */
  function openDiscarded(id = orderId) {
    hooks.cursor = 0; hooks.values = []; hooks.effects = [];
    ForgetDiscardedDraft({ orderId: id, scope });
    for (const effect of hooks.effects.splice(0)) effect();
  }
  const locked = () => reload(newCart).shop.props.locked;
  beforeEach(() => {
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Mine" }, qty: { [stockId]: "9" } }, items);
  });

  it("drops the request and the staged rest of a split draft, and shows the buyer's own cart again", async () => {
    submitWithLostResponse();
    await place();
    await settled();
    expect(rest()?.qty).toEqual({ [laterId]: "3" });
    expect(locked()).toBe(true);
    openDiscarded();
    expect(locked()).toBe(false);
    expect(render(newCart).shop.props).toMatchObject({ quantities: { [stockId]: "9" }, model: { po: "Mine" } });
    expect(rest()).toBeNull();
  });

  it("clears that draft only: the cart shared with other tabs stays as another tab last left it", async () => {
    submitWithLostResponse();
    await place();
    await settled();
    saveWorkingCart(() => local, scope, { fields, qty: { [stockId]: "7" } }, items);
    const writes = [vi.spyOn(local, "setItem"), vi.spyOn(local, "removeItem")];
    openDiscarded();
    expect(rest()).toBeNull();
    for (const write of writes) expect(write).not.toHaveBeenCalledWith(workingCartKey(scope), expect.anything());
    expect(writes[1]).not.toHaveBeenCalledWith(workingCartKey(scope));
    expect(reload(newCart).shop.props).toMatchObject({ locked: false, quantities: { [stockId]: "7" } });
  });

  it("drops an unanswered save", async () => {
    transport.send.mockRejectedValueOnce(new Error("response lost"));
    render().shop.props.controls!.saveDraft!();
    await settled();
    expect(locked()).toBe(true);
    openDiscarded();
    expect(locked()).toBe(false);
    expect(working()?.qty).toEqual({ [stockId]: "9" });
  });

  it("leaves another order's request and its staged rest alone", async () => {
    submitWithLostResponse();
    await place();
    await settled();
    const kept = () => [session.getItem(portalAttemptKey(scope)), local.getItem(workingCartKey({ ...scope, draft: { id: orderId } }))];
    const before = kept();
    openDiscarded("00000000-0000-4000-8000-000000000012");
    expect(kept()).toEqual(before);
    expect(before).not.toContain(null);
    expect(locked()).toBe(true);
  });

  it("keeps the rest of an earlier split order when the discarded draft staged nothing", async () => {
    // Left by an order that was placed; this draft ships on one date, so it has no rest of its own.
    keepEarlier({ fields, qty: { [laterId]: "3" }, offers: { [laterId]: releaseId } });
    const oneDate = { ...props, initial: { ...props.initial!, fields: { ...fields, lines: [{ skuId: stockId, qty: 2 }] } } };
    submitWithLostResponse();
    await place(oneDate);
    await settled(oneDate);
    openDiscarded();
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    expect(reload(newCart).shop.props).toMatchObject({ locked: false, quantities: { [laterId]: "3" } });
  });

  it("changes nothing when this browser kept nothing for it", () => {
    keepEarlier({ fields, qty: { [laterId]: "3" }, offers: { [laterId]: releaseId } });
    openDiscarded();
    expect(rest(earlierId)?.qty).toEqual({ [laterId]: "3" });
    expect(working()?.qty).toEqual({ [stockId]: "9" });
    // The cart reports a request it cannot read; dropping it here would hide that.
    session.setItem(portalAttemptKey(scope), "broken");
    openDiscarded();
    expect(session.getItem(portalAttemptKey(scope))).toBe("broken");
  });
});

describe("the unsent rest of a split draft (#2871, #2872, #2873)", () => {
  const orderNow = { ...props, initial: undefined };
  const otherDraft = "00000000-0000-4000-8000-000000000012";
  const draftB = { ...props, initial: { ...props.initial!, draftId: otherDraft, fields: { ...fields, lines: [{ skuId: stockId, qty: 4 }, { skuId: laterId, qty: 5, releaseId }] } } };
  const refusal = new CommandResponseError("Only 0 left in this release", 400, "bad_request");
  const ok = { order_id: orderId };

  function reload(input: ComponentProps<typeof Cart> = orderNow) { hooks.values = []; hooks.effects = []; return render(input); }
  /** The buyer closes this tab and opens the page in a new one: only the browser's storage is still there. */
  function newTab(input: ComponentProps<typeof Cart> = orderNow) {
    session = storage();
    vi.stubGlobal("sessionStorage", session);
    return reload(input);
  }
  /** Answers each order in turn; an Error is thrown, as a refusal or a lost answer is. */
  function answers(...outcomes: (Error | typeof ok)[]) {
    transport.send.mockImplementation(async (_brewery: string, name: string, payload: Parameters<typeof quote>[0]) => {
      if (name === "portal_quote_order") return quote(payload);
      const outcome = outcomes.shift()!;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
  }
  const sentOrders = () => transport.send.mock.calls.filter(call => call[1] === "portal_submit_quote");
  const restKey = workingCartKey({ ...scope, draft: { id: orderId } });
  /** What `turnTo` needs to go back to the tab that is open now, which hears of storage changes from here on. */
  function thisTab() {
    const tab = { session, hooks: hooks.values, window: new EventTarget() };
    vi.stubGlobal("window", tab.window);
    return tab;
  }
  function turnTo(tab: ReturnType<typeof thisTab>) {
    session = tab.session; hooks.values = tab.hooks; hooks.effects = [];
    vi.stubGlobal("sessionStorage", session); vi.stubGlobal("window", tab.window);
  }
  /** The browser tells a tab that another one changed the unsent rest. */
  const hear = () => window.dispatchEvent(Object.assign(new Event("storage"), { key: restKey }));
  const button = (input: ComponentProps<typeof Cart>, label: string) => find(render(input).tree, p => p.children === label);
  const press = (input: ComponentProps<typeof Cart>, label: string) => (button(input, label)!.props.onClick as () => void)();
  /** Whether the page says that its cart is left from an earlier order. */
  const saysLeft = (page: ReturnType<typeof render>) => renderToStaticMarkup(page.shop.props.messages).includes("left from an earlier order");
  /** The page load that a draft's page asks for. The server then opens the order instead, once the draft is placed. */
  let pageLoad: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    saveWorkingCart(() => local, scope, { fields: { ...fields, poNumber: "Mine" }, qty: { [stockId]: "9" } }, items);
    pageLoad = vi.fn();
    vi.stubGlobal("location", { reload: pageLoad });
  });
  afterEach(() => {
    // The buyer's own cart is never written to.
    expect(working()).toMatchObject({ fields: { poNumber: "Mine" }, qty: { [stockId]: "9" } });
  });

  it("is on Order now in a new tab, and gives way to the buyer's own cart once it is placed", async () => {
    answers(ok, refusal, ok);
    await place();
    await settled();
    const opened = newTab();
    // Pre-order may open another draft's rest, so the page does not call its cart the same one.
    expect(opened.shop.props).toMatchObject({ quantities: { [laterId]: "3" }, locked: false, sharedCart: false, model: { po: "PO-7" } });
    expect(saysLeft(opened)).toBe(true);
    await place(orderNow);
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalledWith(`/portal/orders/${orderId}`));
    expect(sentOrders().at(-1)![2]).not.toHaveProperty("orderId");
    const own = newTab();
    expect(own.shop.props).toMatchObject({ quantities: { [stockId]: "9" }, sharedCart: true });
    expect(saysLeft(own)).toBe(false);
  });

  it("is kept for each draft, and the one set aside first opens first", async () => {
    answers(ok, refusal, ok, refusal);
    await place();
    await settled();
    reload(draftB);
    await place(draftB);
    await settled(draftB);
    expect(reload().shop.props.quantities).toEqual({ [laterId]: "3" });
  });

  it("keeps what the buyer changed after a successful Retry", async () => {
    answers(new Error("response lost"), ok);
    await place();
    await settled();
    await retry();
    expect(render().shop.props.quantities).toEqual({ [laterId]: "3" });
    render().shop.props.controls!.quantity!(laterId, "4");
    render();
    expect(reload().shop.props.quantities).toEqual({ [laterId]: "4" });
  });

  it.each(["place", "saveDraft"] as const)("is not saved again by a change made after %s, before the next page opens", async action => {
    answers(ok, refusal, ok);
    await place();
    await settled();
    reload();
    if (action === "place") await place(orderNow);
    else render(orderNow).shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalledWith(`/portal/orders/${orderId}`));
    expect(transport.toast).toHaveBeenCalledOnce();
    const kept = [...Array(local.length).keys()].map(index => local.getItem(local.key(index)!));
    render(orderNow).shop.props.controls!.quantity!(laterId, "7");
    expect(render(orderNow).shop.props.locked).toBe(true);
    expect(saysLeft(render(orderNow))).toBe(false);
    expect([...Array(local.length).keys()].map(index => local.getItem(local.key(index)!))).toEqual(kept);
    expect(reload().shop.props.quantities).toEqual({ [stockId]: "9" });
  });

  it("stays when the first order of another draft is refused, and that draft keeps its edits", async () => {
    answers(ok, refusal, refusal);
    await place();
    await settled();
    reload(draftB).shop.props.controls!.note!("Side door");
    await place(draftB);
    await settled(draftB);
    expect(reload().shop.props.quantities).toEqual({ [laterId]: "3" });
    expect(reload(draftB).shop.props).toMatchObject({ quantities: { [stockId]: "4", [laterId]: "5" }, model: { note: "Side door" }, locked: false, sharedCart: false });
  });

  it.each([{ page: "Order now", input: orderNow }, { page: "the draft's page", input: props }])("opens the buyer's own cart from $page once all its beer is taken out, not before the buyer asks", async ({ input }) => {
    answers(ok, refusal);
    await place();
    await settled();
    if (input === orderNow) reload();
    const quantity = (skuId: string, value: string) => { render(input).shop.props.controls!.quantity!(skuId, value); render(input); };
    expect(button(input, "Open your cart")).toBeUndefined();
    // On the way to another quantity the page stays as it is, and so does whose beer it is.
    quantity(laterId, "0");
    expect(button(input, "Open your cart")).toBeDefined();
    quantity(stockId, "2");
    expect(button(input, "Open your cart")).toBeUndefined();
    expect(rest()?.qty).toEqual({ [stockId]: "2" });
    quantity(stockId, "0");
    press(input, "Open your cart");
    expect(render(input).shop.props.quantities).toEqual({ [stockId]: "9" });
    expect(render(input).shop.props.sharedCart).toBe(true);
    expect(newTab().shop.props.quantities).toEqual({ [stockId]: "9" });
    expect(pageLoad).not.toHaveBeenCalled();
  });

  it("never opens the placed draft again from its own page, even when the browser keeps nothing", async () => {
    answers(ok, refusal);
    await place();
    await settled();
    render().shop.props.controls!.quantity!(laterId, "0");
    render();
    local.removeItem(restKey);
    press(props, "Open your cart");
    expect(render().shop.props.quantities).toEqual({ [stockId]: "9" });
    expect(render().shop.props.model.po).toBe("Mine");
  });

  it.each(["place", "saveDraft"] as const)("does not open a draft again on its own page after %s of all its beer", async action => {
    answers(ok, refusal, ok);
    await place();
    await settled();
    if (action === "place") await place();
    else render().shop.props.controls!.saveDraft!();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    // Browser Back can show the page as it was loaded, with the draft in it.
    const back = reload(props);
    expect(back.shop.props.quantities).toEqual({ [stockId]: "9" });
    expect(back.shop.props.model.po).toBe("Mine");
  });

  it("is named when none of it is for sale, but not as beer that left the buyer's own cart", () => {
    keepEarlier({ fields, qty: { [laterId]: "3" } });
    const page = reload({ ...orderNow, items: [items[0]] });
    expect(page.shop.props.quantities).toEqual({ [stockId]: "9" });
    const messages = renderToStaticMarkup(page.shop.props.messages);
    expect(messages).toContain("Left from an earlier order, but not for sale now: IPA.");
    expect(messages).not.toContain("Removed unavailable");
  });

  it.each(["ordered", "refused", "discarded"] as const)("left in the tab by an earlier version, is offered only when the draft's first order went through (%s)", async outcome => {
    answers(new Error("response lost"), outcome === "ordered" ? ok : refusal);
    await place();
    await settled();
    // What that version stored for the same moment: another shape of cart, and the rest in the tab.
    const key = portalAttemptKey(scope);
    session.setItem(key, JSON.stringify({ ...JSON.parse(session.getItem(key)!), cart: { fields, qty: {}, storage: "tab", ownsStorage: true } }));
    session.setItem(workingCartKey(scope), JSON.stringify({ ...JSON.parse(local.getItem(restKey)!), leftSince: undefined, pending: undefined, stagedFor: orderId }));
    local.removeItem(restKey);
    reload();
    if (outcome === "discarded") {
      hooks.cursor = 0; hooks.values = [];
      ForgetDiscardedDraft({ orderId, scope });
      for (const effect of hooks.effects.splice(0)) effect();
    } else await retry(orderNow);
    expect(reload().shop.props.quantities).toEqual(outcome === "ordered" ? { [laterId]: "3" } : { [stockId]: "9" });
  });

  // ab543b8c saved only the first quote's lines with the attempt. An unrelated remainder
  // from a previous order could have exactly the same fields as this draft's later beer.
  function productionRest() {
    return {
      savedAt: Date.now(), fields: { shipToId: shipTo, poNumber: "PO-7", note: "Back door", requestedShipDate: null },
      lines: [{ skuId: laterId, qty: "3", name: "IPA", offer: releaseId }], shipWith: {},
    };
  }

  it.each(["ordered", "refused", "expired", "discarded"] as const)("recovers the production tab after reload: %s", async outcome => {
    const requestId = crypto.randomUUID();
    const pending = {
      scope, requestId, purpose: "submit", command: "portal_submit_quote", fields: { ...fields, lines: [fields.lines[0]] },
      input: { orderId, quoteId: crypto.randomUUID(), expectedIdentity: { actorId: scope.actorId, customerId: scope.customerId } },
    };
    session.setItem(portalAttemptKey(scope), JSON.stringify(pending));
    const copy = JSON.stringify(productionRest());
    session.setItem(workingCartKey(scope), copy);
    expect(reload().shop.props.locked).toBe(true);
    if (outcome === "discarded") {
      hooks.cursor = 0; hooks.values = [];
      ForgetDiscardedDraft({ orderId, scope });
      for (const effect of hooks.effects.splice(0)) effect();
      expect(sentOrders()).toHaveLength(0);
    } else {
      const expired = new CommandResponseError("quote expired; review the order again", 409, "conflict");
      answers(outcome === "ordered" ? ok : outcome === "expired" ? expired : refusal);
      await retry(orderNow);
      expect(sentOrders()).toEqual([[scope.breweryId, pending.command, pending.input, requestId, scope]]);
    }
    expect(session.getItem(portalAttemptKey(scope))).toBeNull();
    const page = reload();
    if (outcome === "ordered") {
      expect(page.shop.props.quantities).toEqual({ [laterId]: "3" });
      return;
    }
    expect(find(page.tree, p => p.controls !== undefined)).toBeUndefined();
    expect(find(page.tree, p => p.href === "/portal/orders")).toBeDefined();
    expect(button(orderNow, "Restore older cart")).toBeDefined();
    const dismiss = find(page.tree, p => p.title === "Dismiss older cart")!;
    await (dismiss.props.onDelete as () => Promise<boolean>)();
    // A duplicated tab cannot put the dismissed beer back.
    session.setItem(workingCartKey(scope), copy);
    expect(reload().shop.props.quantities).toEqual({ [stockId]: "9" });
  });

  it("keeps an unrelated, already adopted tab separate until restored, including across accounts", async () => {
    const saved = productionRest();
    const key = workingCartKey({ ...scope, draft: { id: `tab-${saved.savedAt}` } });
    const raw = JSON.stringify({ ...saved, leftSince: saved.savedAt });
    local.setItem(key, raw);
    for (const field of ["actorId", "customerId", "breweryId"]) {
      const other = { ...orderNow, scope: { ...scope, [field]: otherDraft } };
      expect(reload(other).shop.props.quantities).toEqual({});
    }
    const page = reload();
    expect(find(page.tree, p => p.controls !== undefined)).toBeUndefined();
    expect(local.getItem(key)).toBe(raw);
    await press(orderNow, "Restore older cart");
    expect(newTab().shop.props.quantities).toEqual({ [laterId]: "3" });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("stays after Save draft gets no answer, because saving orders nothing", async () => {
    answers(ok, refusal, new Error("response lost"), ok);
    await place();
    await settled();
    reload().shop.props.controls!.saveDraft!();
    await settled(orderNow);
    expect(render(orderNow).shop.props.locked).toBe(true);
    const own = session;
    expect(newTab().shop.props).toMatchObject({ quantities: { [laterId]: "3" }, locked: false });
    // The tab that sent it still confirms the same draft, and then the beer is no longer unsent.
    vi.stubGlobal("sessionStorage", own);
    reload();
    await retry(orderNow);
    expect(transport.push).toHaveBeenCalledWith(`/portal/orders/${orderId}`);
    expect(newTab().shop.props.quantities).toEqual({ [stockId]: "9" });
  });

  describe("when a later order gets no answer", () => {
    const lastId = "00000000-0000-4000-8000-000000000009";
    const lastRelease = "00000000-0000-4000-8000-000000000010";
    const catalog = [...items, { ...items[1], skuId: lastId, name: "Stout", releases: [{ ...items[1].releases[0], releaseId: lastRelease, shipsFrom: "2026-12-27" }] }];
    const threeDates = { ...props, items: catalog, initial: { ...props.initial!, fields: { ...fields, lines: [...fields.lines, { skuId: lastId, qty: 4, releaseId: lastRelease }] } } };
    const now = { ...orderNow, items: catalog };

    it.each(["ordered", "refused"] as const)("a new tab can only send that same request again (%s)", async outcome => {
      answers(ok, new Error("response lost"), outcome === "ordered" ? ok : refusal);
      await place(threeDates);
      await settled(threeDates);
      const uncertain = sentOrders()[1];
      expect(saysLeft(render(threeDates))).toBe(false);

      const opened = newTab(now);
      expect(opened.shop.props).toMatchObject({ quantities: { [laterId]: "3" }, locked: true, disabled: true });
      await retry(now);
      expect(sentOrders().at(-1)).toEqual(uncertain);
      expect(sentOrders()).toHaveLength(3);
      // Ordered: only the beer after it is left. Refused: nothing was ordered, so all of it is.
      const left = outcome === "ordered" ? { [lastId]: "4" } : { [laterId]: "3", [lastId]: "4" };
      expect(render(now).shop.props).toMatchObject({ quantities: left, locked: false });
      expect(transport.push).not.toHaveBeenCalled();
      expect(newTab(now).shop.props).toMatchObject({ quantities: left, locked: false });
    });

    it("the last one leaves nothing to order again once it is confirmed", async () => {
      answers(ok, new Error("response lost"), ok);
      await place();
      await settled();
      expect(newTab().shop.props).toMatchObject({ quantities: { [laterId]: "3" }, locked: true });
      await retry(orderNow);
      expect(transport.push).toHaveBeenCalledWith(`/portal/orders/${orderId}`);
      expect(newTab().shop.props.quantities).toEqual({ [stockId]: "9" });
    });

    it("the draft's own order, refused in a new tab, leaves the draft as it was edited", async () => {
      answers(new Error("response lost"), refusal);
      render().shop.props.controls!.note!("Side door");
      await place();
      await settled();
      expect(newTab().shop.props).toMatchObject({ quantities: { [stockId]: "2" }, locked: true });
      await retry(orderNow);
      expect(newTab().shop.props.quantities).toEqual({ [stockId]: "9" });
      expect(reload(props).shop.props).toMatchObject({ quantities: { [stockId]: "2", [laterId]: "3" }, model: { note: "Side door" }, locked: false });
    });

    it.each([
      { outcome: "ordered", reloaded: true }, { outcome: "ordered", reloaded: false },
      { outcome: "refused", reloaded: true }, { outcome: "refused", reloaded: false },
    ] as const)("is not sent or offered again by its first tab once another tab has finished it ($outcome, reloaded: $reloaded)", async ({ outcome, reloaded }) => {
      answers(ok, new Error("response lost"), outcome === "ordered" ? ok : refusal, ok, ok, ok);
      await place(threeDates);
      await settled(threeDates);
      const first = thisTab();
      // The second tab gets the answer, then places all that is left.
      newTab(now);
      await retry(now);
      await place(now);
      await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
      const sent = sentOrders().length;

      turnTo(first);
      const again = reloaded ? now : threeDates;
      if (reloaded) reload(now);
      // A refused order is not kept by the server: sent again, it could order beer the other tab has placed since.
      await retry(again);
      expect(sentOrders()).toHaveLength(sent);
      expect(rest(orderId, catalog)).toBeNull();
      press(again, "Load latest cart");
      expect(render(again).shop.props).toMatchObject({ quantities: { [stockId]: "9" }, locked: false });
      expect(pageLoad).not.toHaveBeenCalled();
    });

    it.each(["it expired", "the browser was full"].flatMap(why => (["ordered", "refused"] as const).map(outcome => ({ why, outcome }))))("is sent again when the kept beer is gone because $why, and the beer left is kept again ($outcome)", async ({ why, outcome }) => {
      answers(ok, new Error("response lost"), outcome === "ordered" ? ok : refusal);
      const setItem = local.setItem;
      if (why === "the browser was full") local.setItem = (key, value) => { if (value.includes('"pending"')) throw new Error("full"); setItem(key, value); };
      await place(threeDates);
      await settled(threeDates);
      local.setItem = setItem;
      if (why === "it expired") local.setItem(restKey, JSON.stringify({ ...JSON.parse(local.getItem(restKey)!), savedAt: Date.now() - WORKING_CART_TTL_MS - 1 }));
      else expect(local.getItem(restKey)).toBeNull();
      const uncertain = sentOrders()[1];

      expect(reload(now).shop.props.locked).toBe(true);
      await retry(now);
      expect(sentOrders().slice(2)).toEqual([uncertain]);
      const left = outcome === "ordered" ? { [lastId]: "4" } : { [laterId]: "3", [lastId]: "4" };
      expect(render(now).shop.props).toMatchObject({ quantities: left, locked: false });
      expect(newTab(now).shop.props.quantities).toEqual(left);
    });

    it.each([true, false])("the draft's own order is safe to send again, and leaves what another tab did with the rest (reloaded: %s)", async reloaded => {
      answers(new Error("response lost"), ok, ok);
      await place(threeDates);
      await settled(threeDates);
      const first = thisTab();
      newTab(now);
      await retry(now);
      render(now).shop.props.controls!.quantity!(lastId, "6");
      render(now);

      turnTo(first);
      if (reloaded) reload(threeDates);
      await retry(threeDates);
      expect(sentOrders()[2]).toEqual(sentOrders()[0]);
      press(threeDates, "Load latest cart");
      expect(render(threeDates).shop.props).toMatchObject({ quantities: { [laterId]: "3", [lastId]: "6" }, locked: false });
      expect(pageLoad).not.toHaveBeenCalled();
    });

    it.each([{ page: "Order now", input: now }, { page: "the draft's page", input: threeDates }])("follows the answer another tab gets on $page, and never overwrites it", async ({ input }) => {
      answers(ok, new Error("response lost"), ok);
      await place(threeDates);
      await settled(threeDates);
      const first = thisTab();
      expect(newTab(input).shop.props.locked).toBe(true);
      const second = thisTab();
      render(input);
      // The first tab gets its answer, and the second one is told.
      turnTo(first);
      await retry(threeDates);
      expect(render(threeDates).shop.props.quantities).toEqual({ [lastId]: "4" });
      turnTo(second);
      hear();
      expect(render(input).shop.props).toMatchObject({ quantities: { [lastId]: "4" }, locked: false });
      expect(sentOrders()).toHaveLength(3);
      expect(pageLoad).not.toHaveBeenCalled();
    });

    it("locks the page that placed the draft while another tab waits for the answer", async () => {
      answers(ok, refusal, new Error("response lost"));
      await place(threeDates);
      await settled(threeDates);
      const first = thisTab();
      render(threeDates);
      newTab(now);
      await place(now);
      await settled(now);
      turnTo(first);
      hear();
      expect(render(threeDates).shop.props).toMatchObject({ quantities: { [laterId]: "3" }, locked: true });
      expect(pageLoad).not.toHaveBeenCalled();
    });
  });

  it.each([{ answer: ok, loads: 0, quantities: { [laterId]: "3" } }, { answer: refusal, loads: 1, quantities: { [stockId]: "2", [laterId]: "3" } }])("loads the draft's page anew only while it may still be a draft (page loads: $loads)", async ({ answer, loads, quantities }) => {
    // Set aside earlier, so Order now would open this beer first.
    keepEarlier({ fields, qty: { [stockId]: "1" } });
    answers(new Error("response lost"), answer);
    await place();
    await settled();
    const first = thisTab();
    expect(newTab(props).shop.props.locked).toBe(true);
    const second = thisTab();
    render();
    turnTo(first);
    await retry();
    turnTo(second);
    hear();
    expect(pageLoad).toHaveBeenCalledTimes(loads);
    if (loads) reload(props);
    expect(render().shop.props).toMatchObject({ quantities, locked: false });
  });

  it("loads the draft's page anew when another tab has placed the whole draft, so the buyer sees that order", async () => {
    answers(ok, ok);
    render().shop.props.controls!.note!("Side door");
    render();
    const first = thisTab();
    newTab(props);
    await place();
    await vi.waitFor(() => expect(transport.push).toHaveBeenCalled());
    turnTo(first);
    render().shop.props.controls!.note!("Back door");
    render();
    press(props, "Load latest cart");
    expect(pageLoad).toHaveBeenCalledOnce();
  });

  it.each(["3", "4"])("opens what is left when the draft's order was refused in one tab and then went through in another (later beer: %s)", async later => {
    answers(new Error("response lost"), refusal, ok);
    await place();
    await settled();
    const first = thisTab();
    newTab();
    await retry(orderNow);
    // What the other tab made of the draft since is kept, without the beer now ordered.
    if (later !== "3") { render(orderNow).shop.props.controls!.quantity!(laterId, later); render(orderNow); }
    turnTo(first);
    await retry();
    press(props, "Load latest cart");
    expect(render().shop.props).toMatchObject({ quantities: { [laterId]: later }, locked: false });
    expect(render().shop.props.quantities).not.toHaveProperty(stockId);
    expect(newTab().shop.props.quantities).toEqual({ [laterId]: later });
    expect(pageLoad).not.toHaveBeenCalled();
  });

  it("opens what is left when the other tab also saved the refused draft", async () => {
    answers(new Error("response lost"), refusal, ok);
    await place();
    await settled();
    const first = thisTab();
    newTab();
    await retry(orderNow);
    // Saving clears the kept entry, and the accepted order then replaces the lines of the saved draft.
    local.removeItem(restKey);
    turnTo(first);
    await retry();
    press(props, "Load latest cart");
    expect(render().shop.props).toMatchObject({ quantities: { [laterId]: "3" }, locked: false });
    expect(newTab().shop.props.quantities).toEqual({ [laterId]: "3" });
  });

  it.each(["edited", "placed"] as const)("stays on the draft's own page when another tab has %s it", async change => {
    answers(ok, refusal, ok);
    await place();
    await settled();
    const first = thisTab();
    render();
    newTab();
    if (change === "edited") { render(orderNow).shop.props.controls!.quantity!(laterId, "4"); render(orderNow); }
    else { await place(orderNow); await vi.waitFor(() => expect(transport.push).toHaveBeenCalled()); }
    turnTo(first);
    // No click: the page is told.
    hear();
    expect(render().shop.props.quantities).toEqual(change === "edited" ? { [laterId]: "4" } : { [stockId]: "9" });
    expect(render().shop.props.locked).toBe(false);
    expect(pageLoad).not.toHaveBeenCalled();
  });

  it("changed in two tabs shows a conflict instead of overwriting the other change", async () => {
    answers(ok, refusal);
    await place();
    await settled();
    // The page that placed the draft, still open on the draft's address.
    const first = thisTab();
    newTab().shop.props.controls!.quantity!(laterId, "4");
    render(orderNow);
    turnTo(first);
    vi.stubGlobal("window", undefined);
    render().shop.props.controls!.quantity!(laterId, "8");
    render();
    expect(rest()?.qty).toEqual({ [laterId]: "4" });
    // What the page shows is out of date and locked, so only the warning speaks.
    expect(saysLeft(render())).toBe(false);
    press(props, "Load latest cart");
    expect(render().shop.props).toMatchObject({ quantities: { [laterId]: "4" }, locked: false });
    expect(pageLoad).not.toHaveBeenCalled();
  });
});

// tests/ship-draft.test.ts — what is entered on Ship is kept in the tab until the order ships, and comes back
// only while the order's lines, its pick and the stock it draws on are what they were.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const harness = vi.hoisted(() => ({ checked: true, slots: [] as unknown[], next: 0, key: null as string | null, effects: [] as (() => void)[], run: vi.fn(), setError: vi.fn(), refresh: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between the renders of one form; effects run once, after its first render.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => { harness.slots[slot] = typeof value === "function" ? value(harness.slots[slot]) : value; }];
  },
  useEffect: (effect: () => void) => { harness.effects.push(effect); },
}));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => harness.checked }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: harness.refresh }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: harness.run, setError: harness.setError }) }));

import { ShipForm, type ShippingSnapshot } from "@/app/(app)/orders/[id]/ship-form";
import type { ShipSources } from "@/lib/commands/orders";
import { setShipmentDestination, ShipmentSourcesView, type ShipmentAllocations } from "@/components/mgr/views/shipment-sources";

const key = "mgr:ship:actor:brewery:order";
const line = { id: "a", sku_id: "sku", qty_ordered: 6, qty_picked: 6, qty_shipped: null, skus: { name: "Hazy IPA case" } };
const order = { id: "order", order_no: 7, kind: "wholesale", from_location_id: "w", to_location_id: null };
const snapshot = { order, lines: [line], locations: [{ id: "w", name: "Warehouse" }] } as ShippingSnapshot;
const lot = (lotId: string, qty: number) => ({ stock_id: "sku", bin_id: "bin", lot_id: lotId, kind: "sku" as const, keg_size: null, name: "Hazy IPA case", unit: "case", lot_code: lotId, qty });
const available: ShipSources = { bins: [{ id: "bin", name: "Cold", location_id: "w" }], destinationBins: [], stock: [lot("one", 4), lot("two", 5)] };

type View = {
  quantities: Record<string, string>; carrier: string; tracking: string; shippedOn: string; notice: ReactElement<{ onStartOver?: () => void }>;
  onQuantity: (id: string, value: string) => void; onReason: (id: string, value: string) => void; onCarrier: (value: string) => void; onShippedOn: (value: string) => void;
  reason: string | null; messages: ReactNode;
  sources: ReactElement<{ allocations: ShipmentAllocations; onChange: (value: ShipmentAllocations) => void }>;
};
let tab: Map<string, string>;
/** ShipForm and the form it draws, as React does: ShipForm again after it sets state, and a new key drops the inner state. */
function renderShipForm(props: ComponentProps<typeof ShipForm>) {
  harness.next = 0;
  ShipForm(props);
  harness.next = 0;
  const inner = ShipForm(props);
  if (inner.key !== harness.key) harness.slots.length = harness.next;
  harness.key = inner.key;
  return (inner.type as (props: unknown) => ReactElement)(inner.props);
}
/** Draw the form on its stored state. */
function draw(current = snapshot, stock = available, { canCancel = false, canReturn = false } = {}) {
  const form = renderShipForm({ snapshot: current, available: stock, timeZone: "UTC", canCancel, canReturn }) as ReactElement<{ onSubmit: (event: unknown) => void; children: ReactElement<View> }>;
  return { ...form.props.children.props, submit: () => form.props.onSubmit({ preventDefault: () => {} }) };
}
/** Load the page afresh, as a reload does. */
function load(current = snapshot, stock = available, canReturn = false) {
  harness.slots = []; harness.effects = [];
  draw(current, stock, { canReturn });
  harness.effects.forEach(effect => effect());
  return draw(current, stock, { canReturn });
}
const notice = (view: { notice: ReactNode }) => view.notice ? renderToStaticMarkup(view.notice) : "";
const split: ShipmentAllocations = { a: [{ key: "bin:one", qty: "3", toBinId: "" }, { key: "bin:two", qty: "2", toBinId: "" }] };
function enter() {
  load().onQuantity("a", "5");
  draw().onReason("a", "one case dented");
  draw().sources.props.onChange(split);
  draw().onCarrier("Own truck");
  draw().onShippedOn("2026-12-30");
}

beforeEach(() => {
  tab = new Map();
  harness.checked = true;
  harness.run.mockReset();
  harness.setError.mockReset();
  harness.refresh.mockReset();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});

it("keeps a source row open when its missing details become complete", () => {
  const sourceLine = { key: "a", name: "Hazy IPA case", qty: 6, options: [{ key: "bin:one", label: "Cold · 10 available" }] };
  const drawSources = (rows: ShipmentAllocations["a"], requiresDestination = false) => {
    harness.next = 0;
    const view = ShipmentSourcesView({ lines: [sourceLine], allocations: { a: rows }, onChange: () => {}, requiresDestination }) as ReactElement<{ children: [ReactNode, ReactNode, ReactElement<{ open: boolean; onToggle: (event: { currentTarget: { open: boolean } }) => void }>[]] }>;
    return view.props.children[2][0].props;
  };
  harness.slots = [];
  expect(drawSources([]).open).toBe(true);
  expect(drawSources([{ key: "bin:one", qty: "6", toBinId: "" }]).open).toBe(true);

  harness.slots = [];
  expect(drawSources([{ key: "bin:one", qty: "6", toBinId: "" }], true).open).toBe(true);
  expect(drawSources([{ key: "bin:one", qty: "6", toBinId: "dest" }], true).open).toBe(true);

  harness.slots = [];
  const complete = [{ key: "bin:one", qty: "6", toBinId: "" }];
  const closed = drawSources(complete);
  expect(closed.open).toBe(false);
  closed.onToggle({ currentTarget: { open: true } });
  expect(drawSources([{ ...complete[0], qty: "" }]).open).toBe(true);
  expect(drawSources(complete).open).toBe(true);
  drawSources(complete).onToggle({ currentTarget: { open: false } });
  expect(drawSources(complete).open).toBe(false);
});

it.each(["wholesale", "taproom_transfer"])("keeps a single source in step with the %s quantity, but leaves split sources alone", kind => {
  const current = { ...snapshot, order: { ...order, kind } };
  const stock = { ...available, stock: [lot("one", 10)], destinationBins: [{ id: "dest", name: "Taproom cold", location_id: "t" }] };
  load(current, stock).onQuantity("a", "4");
  expect(draw(current, stock).sources.props.allocations.a).toEqual([{ key: "bin:one", qty: "4", toBinId: "dest" }]);
  expect(load(current, stock).sources.props.allocations.a[0].qty).toBe("4");
  draw(current, stock).sources.props.onChange(split);
  draw(current, stock).onQuantity("a", "3");
  expect(draw(current, stock).sources.props.allocations).toEqual(split);
});

it.each([false, true])("preserves return permission %s on the confirmation drawn immediately after shipping", canReturn => {
  const stock = { ...available, stock: [lot("one", 10)] };
  load(snapshot, stock, canReturn).submit();
  harness.run.mock.calls[0][2]({ invoice_id: "invoice" });
  const result = renderShipForm({ snapshot, available: stock, timeZone: "UTC", canCancel: false, canReturn }) as ReactElement<{ model: { returnHref?: string; info: string } }>;
  expect(result.props.model.returnHref).toBe(canReturn ? "/invoices/invoice/return" : undefined);
  expect(result.props.model.info.includes("ask Admin or Sales")).toBe(!canReturn);
});

it("brings back the quantities, bins, lots and shipping details after a reload, and says so", () => {
  enter();
  const view = load();
  expect(view.quantities).toEqual({ a: "5" });
  expect(view.sources.props.allocations).toEqual(split);
  expect(view).toMatchObject({ carrier: "Own truck", shippedOn: "2026-12-30" });
  expect(notice(view)).toContain("Restored what you had entered");
  expect(notice(view)).toContain("Start over");
});

it("restores copied transfer destinations and individual overrides without filling a cleared choice (#2482)", () => {
  const transfer = { ...snapshot, order: { ...order, kind: "taproom_transfer", to_location_id: "t" } } as ShippingSnapshot;
  const stock = { ...available, destinationBins: ["cooler", "dry"].map(id => ({ id, name: id, location_id: "t" })) };
  const copied = setShipmentDestination(split, "a", 0, "cooler");
  const overridden = setShipmentDestination(copied, "a", 1, "dry");
  load(transfer, stock).sources.props.onChange(overridden);
  expect(load(transfer, stock).sources.props.allocations).toEqual(overridden);
  expect(notice(draw(transfer, stock))).toContain("Restored what you had entered");

  const cleared = setShipmentDestination(overridden, "a", 0, "");
  draw(transfer, stock).sources.props.onChange(cleared);
  expect(load(transfer, stock).sources.props.allocations).toEqual(cleared);
});

it.each([
  ["a line was added", { ...snapshot, lines: [line, { ...line, id: "b" }] }, available],
  ["the pick changed", { ...snapshot, lines: [{ ...line, qty_picked: 5 }] }, available],
  ["the ordered quantity changed", { ...snapshot, lines: [{ ...line, qty_ordered: 8 }] }, available],
  ["stock of a chosen lot moved", snapshot, { ...available, stock: [lot("one", 3), lot("two", 5)] }],
  ["a new lot arrived", snapshot, { ...available, stock: [...available.stock, lot("three", 9)] }],
])("starts over, and says why, when %s", (_, current, stock) => {
  enter();
  const view = load(current as ShippingSnapshot, stock);
  expect(view.quantities.a).toBe(String(current.lines[0].qty_picked));
  expect(view.sources.props.allocations.a ?? []).not.toEqual(split.a);
  expect(view.carrier).toBe("");
  expect(notice(view)).toContain("changed since");
  expect(notice(view)).not.toContain("Start over");
  // It is gone, not waiting for the old stock to come back.
  expect(tab.has(key)).toBe(false);
});

it("Start over brings back the defaults, and clears a refused ship's error and what was kept", () => {
  enter();
  load().notice.props.onStartOver!();
  const view = draw();
  expect(view).toMatchObject({ quantities: { a: "6" }, carrier: "" });
  expect(view.notice).toBeNull();
  expect(harness.setError).toHaveBeenLastCalledWith(null);
  expect(tab.has(key)).toBe(false);
});

it("keeps what was entered when a destination bin is only renamed, and drops it when one is added", () => {
  const to = (...ids: string[]) => ({ ...available, destinationBins: ids.map(id => ({ id, name: id, location_id: "t" })) });
  const enterWith = () => load(snapshot, to("x", "y")).onCarrier("Own truck");
  enterWith();
  expect(load(snapshot, to("y", "x")).carrier).toBe("Own truck"); // A new name sorts the bins differently.
  expect(notice(load(snapshot, to("x", "y", "z")))).toContain("stock or bins changed since");
});

it("never ties an old choice to stock that changed while the page was open", () => {
  enter();
  const moved = { ...available, stock: [lot("one", 3), lot("two", 5)] };
  // The server refreshed the page's stock, then one more field was typed.
  draw(snapshot, moved).onCarrier("Another truck");
  expect(notice(load(snapshot, moved))).toContain("changed since");
});

it("is private to one order, and leaves with a shipped order or an untouched form", () => {
  enter();
  expect([...tab.keys()]).toEqual([key]);
  expect(load({ ...snapshot, order: { ...order, id: "other" } } as ShippingSnapshot).quantities).toEqual({ a: "6" });

  const view = load();
  view.submit();
  expect(tab.has(key)).toBe(true); // Kept until the answer comes back.
  harness.run.mock.calls[0][2]({ invoice_id: null });
  expect(tab.has(key)).toBe(false);

  load().onCarrier("Own truck");
  expect(tab.has(key)).toBe(true);
  draw().onCarrier("");
  expect(tab.has(key)).toBe(false);

  // A source added and then removed leaves its line with an empty list.
  load().sources.props.onChange({ a: [] });
  expect(tab.has(key)).toBe(false);
});

it("holds a short order until its line has a reason (#2528)", () => {
  enter();
  draw().onReason("a", " ");
  draw().submit();
  expect(harness.run).not.toHaveBeenCalled();
  draw().onReason("a", "one case dented");
  draw().submit();
  expect(harness.run).toHaveBeenCalledOnce();
});

it("says when kept choices cannot be read or kept", () => {
  tab.set(key, "not-json");
  expect(notice(load())).toContain("could not be restored");
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
  load().onCarrier("Own truck");
  expect(notice(draw())).toContain("could not be kept");
  expect(draw().carrier).toBe("Own truck");
});

it("does not bring back older entries after a later one could not be kept", () => {
  enter();
  const form = load();
  vi.stubGlobal("sessionStorage", { ...sessionStorage, setItem: () => { throw new Error("full"); } });
  form.onCarrier("Another truck");
  expect(notice(draw())).toContain("could not be kept");
  expect(tab.has(key)).toBe(false);
});

it("restores nothing over a copy of the page that is not checked yet, and leaves the kept entries alone", () => {
  enter();
  harness.checked = false;
  const view = load();
  expect(view.quantities).toEqual({ a: "6" });
  expect(notice(view)).toBe("");
  expect([...tab.keys()]).toEqual([key]);
});

it.each(["wholesale", "taproom_transfer"])("reads a %s order again when its shipment is refused, not when the outcome is unknown (#2783)", kind => {
  const current = { ...snapshot, order: { ...order, kind } } as ShippingSnapshot;
  const stock = { ...available, stock: [lot("one", 9)], destinationBins: [{ id: "t", name: "t", location_id: "t" }] };
  load(current, stock).submit();
  const { onFailure } = harness.run.mock.calls[0][3];
  onFailure({ kind: "unknown" });
  expect(harness.refresh).not.toHaveBeenCalled();
  onFailure({ kind: "definitive" });
  expect(harness.refresh).toHaveBeenCalledOnce();
});

it("keeps what was entered when a refused ship only finds other stock (#2783)", () => {
  enter();
  const view = draw(snapshot, { ...available, stock: [lot("one", 3), lot("two", 5)] });
  expect(view).toMatchObject({ quantities: { a: "5" }, carrier: "Own truck" });
  expect(notice(view)).toBe("");
});

it("starts over from the order's current lines when they changed while Ship was open (#2783)", () => {
  enter();
  const repicked = { ...snapshot, lines: [{ ...line, qty_ordered: 8, qty_picked: 8 }, { ...line, id: "b", sku_id: "other", qty_picked: 2 }] } as ShippingSnapshot;
  draw(repicked);
  const view = draw(repicked);
  expect(view).toMatchObject({ quantities: { a: "8", b: "2" }, carrier: "" });
  expect(notice(view)).toContain("changed since");
  // Beside the button, the refusal described the old quantities; it now says what happened to them.
  expect(harness.setError).toHaveBeenLastCalledWith("This order was changed after you opened it. Check the current lines and counts before shipping.");
});

it.each(["wholesale", "taproom_transfer"].flatMap(kind => [
  [kind, "gained a line that sorts first", [{ ...line, id: "0", sku_id: "other", qty_picked: 2 }, line], { 0: "2", a: "6" }],
  [kind, "had its only line swapped", [{ ...line, id: "0", sku_id: "other", qty_picked: 2 }], { 0: "2" }],
  [kind, "lost a line", [{ ...line, id: "b", qty_picked: 4 }], { b: "4" }],
] as const))("draws a %s order that %s while Ship was open, on a page that had other lines (#2783)", (kind, _, lines, quantities) => {
  const opened = { ...snapshot, order: { ...order, kind }, lines: [line, { ...line, id: "b", qty_picked: 4 }].slice(0, lines[0].id === "b" ? 2 : 1) } as ShippingSnapshot;
  load(opened);
  expect(draw({ ...opened, lines: [...lines] } as ShippingSnapshot).quantities).toEqual(quantities);
});

it.each(["wholesale", "taproom_transfer"])("sends the reviewed %s pick and starts over after a recount", kind => {
  const opened = { ...snapshot, order: { ...order, kind }, lines: [{ ...line, qty_ordered: 10, short_reason: "Four missing" }] } as ShippingSnapshot;
  const stock = { ...available, stock: [lot("one", 10)], destinationBins: [{ id: "tap", name: "Tap", location_id: "t" }] };
  load(opened, stock).submit();
  expect(harness.run.mock.calls[0][1].ship).toMatchObject([{ lineId: "a", qty: 6, ordered: 10, picked: 6 }]);
  const recounted = { ...opened, lines: [{ ...opened.lines[0], qty_picked: 10 }] };
  expect(draw(recounted, stock).quantities).toEqual({ a: "10" });
});

it.each(["wholesale", "taproom_transfer"])("withholds a %s order with nothing on it and says who can cancel it (#2784)", kind => {
  const current = { ...snapshot, order: { ...order, kind }, lines: [line, { ...line, id: "b", qty_picked: 0 }] } as ShippingSnapshot;
  load(current).onQuantity("a", "0");
  const view = draw(current);
  expect(view.reason).toBe("Nothing to ship. Ask Admin or Sales to cancel this order.");
  expect(renderToStaticMarkup(view.messages)).not.toContain("<a");
  const cancels = draw(current, available, { canCancel: true });
  expect(cancels.reason).toBe("Nothing to ship. Cancel this order instead.");
  expect(renderToStaticMarkup(cancels.messages)).toMatch(/<a[^>]*href="\/orders\/order#cancel-order"[^>]*>Go to Cancel order<\/a>/);
  for (const drawn of [view, cancels]) drawn.submit();
  expect(harness.run).not.toHaveBeenCalled();
  // A cleared quantity is not a 0: the field itself asks for it. One line that ships brings back the usual needs.
  draw(current).onQuantity("a", "");
  expect(draw(current).reason).not.toBe("Nothing to ship. Ask Admin or Sales to cancel this order.");
  draw(current).onQuantity("a", "1");
  expect(draw(current).reason).toMatch(/^Still needed: /);
  expect(renderToStaticMarkup(draw(current, available, { canCancel: true }).messages)).not.toContain("<a");
});

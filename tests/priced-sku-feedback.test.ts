// Adapter wiring with its state hooks fixed, plus one rendered shared-view error case.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, isValidElement } from "react";
const state = vi.hoisted(() => ({ queryCalls: [] as unknown[][], data: undefined as unknown, error: null as Error | null, paused: false, fetching: false, retry: vi.fn(), submit: vi.fn(), useState: vi.fn() }));
vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof import("react")>(), useState: state.useState, useId: () => "test-error" }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: (...args: unknown[]) => { state.queryCalls.push(args); return ({ data: state.data, error: state.error, isPaused: state.paused, isFetching: state.fetching, dataUpdatedAt: state.data ? 1000 : 0, refetch: state.retry }); } }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ run: state.submit, busy: false, error: null }) }));
import { OrderForm } from "@/app/(app)/orders/order-form";
import { NewOrderView, OrderSkuPicker } from "@/components/mgr/views/new-order";
vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
const customers = [
  { id: "a", name: "Buyer A", sale_channel_id: "a", sale_channels: { name: "Wholesale" }, shipTos: [{ id: "dock", label: "Dock" }] },
  { id: "b", name: "Buyer B", sale_channel_id: "b", sale_channels: { name: "Distributor" }, shipTos: [{ id: "dock-b", label: "Dock B" }] },
];
const skus = [{ id: "sku", label: "Fixture Beer Keg" }, { id: "other", label: "Other Keg" }];
let customer = "a";
let kind = "wholesale";
const setDraft = (next: { order: { customerId: string } }) => { customer = next.order.customerId; };
function form(catalog = skus) {
  // OrderForm holds the whole order in one state hook, then the id of an order it could not submit; fail fast if its state contract changes.
  state.useState.mockReset();
  state.useState.mockReturnValueOnce([{ notice: null, order: {
    kind, customerId: customer, shipToId: "dock", fromLocationId: "source", toLocationId: "", requestedShipDate: "",
    poNumber: "", pickup: false, lines: [{ skuId: "sku", qty: "3" }], note: "",
  } }, setDraft]).mockReturnValueOnce([null, vi.fn()]);
  const rendered = OrderForm({ timeZone: "America/Los_Angeles", fractional: false, customers, locations: [{ id: "source", name: "Source", kind: "warehouse" }], skus: catalog });
  expect(state.useState).toHaveBeenCalledTimes(2);
  return rendered;
}
function view() { return form().props.children.props as Parameters<typeof NewOrderView>[0]; }
beforeEach(() => { customer = "a"; kind = "wholesale"; state.queryCalls = []; state.data = undefined; state.error = null; state.paused = false; state.fetching = false; state.retry.mockClear(); state.submit.mockClear(); });
it("distinguishes cold loading, offline, failure and genuine empty pricing", () => {
  expect(renderToStaticMarkup(view().skuFeedback)).toContain("Loading customer-priced SKUs");
  expect(view().skuOptionsReady).toBe(false);
  state.paused = true;
  expect(renderToStaticMarkup(view().skuFeedback)).toContain("Waiting for connection");
  state.paused = false; state.error = new Error("Pricing unavailable");
  const failed = view();
  expect(renderToStaticMarkup(failed.skuFeedback)).toContain("Pricing unavailable");
  expect(renderToStaticMarkup(failed.skuFeedback)).toContain("Try again");
  expect(failed.skuOptionsReady).toBe(false);
  state.error = null; state.data = [];
  expect(view().skuOptionsReady).toBe(true);
  customer = "b";
  const empty = renderToStaticMarkup(view().skuEmptyMessage);
  expect(empty).toContain("No SKUs have a Distributor price yet.");
  expect(empty).toContain('href="/pricing?channel=b"');
});
it("offers catalog recovery rather than pricing advice when no active catalog exists", () => {
  state.data = [];
  const props = form([]).props.children.props as Parameters<typeof NewOrderView>[0];
  expect(props.skuEmptyMessage).toBeUndefined();
  expect(props.model.catalogHref).toBe("/catalog");
});
it("keeps cached eligible choices on failed refetch with recovery feedback", () => {
  state.data = [{ id: "sku", name: "Keg", brands: null }]; state.error = new Error("Refresh failed");
  const props = view();
  expect(props.reason).toBeNull();
  expect(props.model.skus).toHaveLength(1);
  expect(renderToStaticMarkup(props.skuFeedback)).toContain("Showing last-known data");
  expect(renderToStaticMarkup(props.skuFeedback)).not.toContain("Last checked");
  if (!isValidElement<{ retry: () => void }>(props.skuFeedback)) throw new Error("Missing pricing feedback");
  props.skuFeedback.props.retry(); expect(state.retry).toHaveBeenCalledOnce();
});
it("flags customer-incompatible selections without deleting IDs or quantities and guards actual submission", () => {
  state.data = [{ id: "sku", name: "Keg", brands: null }];
  view().controls!.customer!("b");
  state.data = [{ id: "other", name: "Other Keg", brands: null }];
  const props = view();
  expect(props.model.lines[0]).toMatchObject({ skuId: "sku", qty: "3", name: "Fixture Beer Keg", skuError: expect.stringContaining("unavailable") });
  expect(props.reason).toBe("Still needed: an available SKU on each line.");
  const blocked = { preventDefault: vi.fn(), stopPropagation: vi.fn() }; form().props.onSubmit(blocked);
  expect(state.submit).not.toHaveBeenCalled(); expect(blocked.preventDefault).toHaveBeenCalled(); expect(blocked.stopPropagation).toHaveBeenCalled();
  state.data = [{ id: "sku", name: "Keg", brands: null }];
  expect(view().reason).toBeNull();
  expect(view().model.lines[0].skuError).toBeUndefined();
  form().props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
  expect(state.submit).toHaveBeenCalledWith("create_order", expect.objectContaining({ customerId: "b", lines: [{ skuId: "sku", qty: 3 }] }), expect.any(Function), { refresh: true });
});
it("guards submission during a cold customer transition", () => {
  view().controls!.customer!("b");
  state.error = new Error("Pricing unavailable");
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() }; form().props.onSubmit(event);
  expect(state.submit).not.toHaveBeenCalled(); expect(event.preventDefault).toHaveBeenCalled();
});
it("links a retained SKU error to its picker trigger without unsupported button validity", () => {
  state.useState.mockReturnValue([false, vi.fn()]);
  const picker = OrderSkuPicker({ value: "sku", label: "Line 1 SKU", options: [], selectedLabel: "Fixture Beer Keg", errorId: "sku-error" });
  expect(picker.props.trigger.props["aria-describedby"]).toBeTruthy();
  expect(picker.props.trigger.props["aria-invalid"]).toBeUndefined();
  expect(picker.props.trigger.props["aria-describedby"]).toBe("sku-error");
});
it("shared picker does not label a pending request as no matching SKUs", () => {
  state.useState.mockReturnValue([false, vi.fn()]);
  const picker = OrderSkuPicker({ value: "sku", label: "Line 1 SKU", options: [], selectedLabel: "Fixture Beer Keg", optionsReady: false, feedback: createElement("p", null, "Loading customer-priced SKUs") });
  expect(renderToStaticMarkup(picker.props.trigger)).toContain("Fixture Beer Keg");
  expect(renderToStaticMarkup(picker.props.children)).not.toContain("No matching SKUs");
  expect(renderToStaticMarkup(picker.props.children)).toContain("Loading customer-priced SKUs");
});

it("asks the existing query for each customer channel and disables it without a wholesale customer", () => {
  form(); expect(state.queryCalls.at(-1)).toEqual(["list_skus", { saleChannelId: "a" }, true]);
  customer = "b"; form(); expect(state.queryCalls.at(-1)).toEqual(["list_skus", { saleChannelId: "b" }, true]);
  kind = "taproom_transfer"; const transfer = view();
  expect(transfer.model.skus).toEqual(skus);
  expect(transfer.skuOptionsReady).toBe(true);
  expect(transfer.skuFeedback).toBeUndefined();
  expect(state.queryCalls.at(-1)).toEqual(["list_skus", { saleChannelId: undefined }, false]);
  kind = "wholesale"; customer = ""; form(); expect(state.queryCalls.at(-1)).toEqual(["list_skus", { saleChannelId: undefined }, false]);
});
it("renders error linkage and genuine empty guidance through the actual shared view", () => {
  state.data = [];
  // The shared view's own state (picker open, touched lines) starts at its real initial value.
  const props = view(); state.useState.mockImplementation((initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()]);
  const html = renderToStaticMarkup(createElement(NewOrderView, props));
  expect(html).toContain('id="test-error-sku-0"');
  expect(html).toContain('aria-describedby="test-error-sku-0"');
  expect(html).toContain("This SKU is unavailable");
  const picker = OrderSkuPicker({ value: "", label: "SKU", options: [], emptyMessage: props.skuEmptyMessage });
  const empty = renderToStaticMarkup(picker.props.children);
  expect(empty).toContain("No SKUs have a Wholesale price yet.");
  expect(empty).toMatch(/href="\/pricing\?channel=a"[^>]*>Price groups<\/a>/);
});

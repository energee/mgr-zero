// tests/order-lines-draft.test.ts — unsaved line changes on a confirmed or picked order are kept in the
// tab (#2457): they come back with a notice, Discard changes and a save clear them, and they are dropped
// when the order's saved lines are no longer the ones they were typed against.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const harness = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => void)[], run: vi.fn(), setError: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between renders of one editor; `slots = []` is a fresh visit to the order.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => { harness.slots[slot] = typeof value === "function" ? value(harness.slots[slot]) : value; }];
  },
  useEffect: (effect: () => void) => { harness.effects.push(effect); },
  useId: () => "draft",
}));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: harness.run, setError: harness.setError }) }));

import { OrderLinesEditor, SaveLinesActions, useLineQuantities } from "@/app/(app)/orders/[id]/order-lines-form";
import { E } from "@/components/mgr/e";
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";
import { SaveBar } from "@/components/mgr/views/brew-prep";
import { OrderView } from "@/components/mgr/views/order";
import { toOrderViewProps } from "@/lib/mgr/order-view";
import { orderConfirmedWholesale } from "./fixtures/orders";

type Node = ReactElement<Record<string, unknown> & { children?: unknown }>;
/** The first drawn element of `type` under `node`. */
function find(node: unknown, type: unknown): Node | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as Node;
  return element.type === type ? element : find(element.props.children, type);
}
/** The words drawn under `node`, without rendering its components. */
function words(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(words).join(" ");
  return node && typeof node === "object" && "props" in node ? words((node as Node).props.children) : "";
}

const lines = [{ id: "ipa", sku_id: "sku-ipa", qty_ordered: 500 }, { id: "stout", sku_id: "sku-stout", qty_ordered: 12 }];
const onSaved = vi.fn();
function submitFocus(onSubmit: ReturnType<typeof useLineQuantities>["onSubmit"]) {
  let focused: string | undefined;
  const target = { querySelector: (selector: string) => ({ focus: () => { focused = selector; } }) };
  onSubmit({ preventDefault() {}, target, currentTarget: target } as never);
  return focused;
}
function render(saved = lines, editable = true) {
  harness.next = 0;
  harness.effects = [];
  const form = OrderLinesEditor({ orderId: "order", lines: saved, editable, skus: [], warnings: [], onSaved, model: toOrderViewProps(orderConfirmedWholesale) });
  const view = find(form, OrderView)!.props as unknown as Parameters<typeof OrderView>[0];
  const submit = () => submitFocus(form.props.onSubmit);
  const bar = find(form, SaveBar);
  const edit = find(bar, SaveLinesActions)?.props.edit as ReturnType<typeof useLineQuantities> | undefined;
  return { form, view, submit, bar: bar && words(bar), edit };
}
/** Open the order again in the same tab: new state, then what runs once it has loaded. */
function visit(saved?: typeof lines, editable?: boolean) {
  harness.slots = [];
  render(saved, editable);
  harness.effects.forEach(effect => effect());
  return render(saved, editable);
}
const kept = () => [...tab.keys()];
let tab: Map<string, string>;

beforeEach(() => {
  tab = new Map();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => { tab.set(key, value); }, removeItem: (key: string) => { tab.delete(key); } });
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllGlobals(); });

it("shows the save bar as soon as a quantity changes, and nothing before", () => {
  const order = visit();
  expect(order.bar).toBeUndefined();
  expect(kept()).toEqual([]);
  order.view.onQuantity!("ipa", "60");
  expect(render().bar).toContain("Unsaved line changes");
  expect(kept()).toEqual(["mgr:order-lines:actor:brewery:order"]);
});

it("prints that the changes are unsaved, not the buttons that save or discard them (#2874)", () => {
  visit().view.onQuantity!("ipa", "60");
  const bar = renderToStaticMarkup(find(render().form, SaveBar)!);
  // Pinned, it would cover an order line.
  expect(bar).toMatch(/^<div class="sticky [^"]*print:static/);
  expect(bar).toMatch(/<p role="status" class="(?![^"]*print:hidden)[^"]*">Unsaved line changes<\/p>/);
  expect(bar).toMatch(/<div class="[^"]*print:hidden[^"]*"><button[^>]*>Save lines<\/button><button[^>]*>Discard changes<\/button><\/div>/);
});

it("brings back every unsaved change with a notice", () => {
  visit().view.onQuantity!("ipa", "60");
  render().view.lineEdit!.onRemove!("stout");
  render().view.lineEdit!.onAdd!();
  const key = render().view.lineEdit!.added[0].key;
  render().view.lineEdit!.onSku!(key, "sku-lager");
  render().view.onQuantity!(key, "3");
  render().view.onReasonCode!("customer_request");
  render().view.onReason!("Called back");
  const again = visit();
  expect(again.bar).toContain("Restored your unsaved line changes");
  expect(again.view.quantities).toMatchObject({ ipa: "60", [key]: "3" });
  expect(again.view.lineEdit!.added).toEqual([{ key, skuId: "sku-lager" }]);
  expect(again.edit!.removed).toEqual(["stout"]);
  expect([again.view.reasonCode, again.view.reason]).toEqual(["customer_request", "Called back"]);
});

it("keeps nothing once the quantity is typed back, or the changes are discarded", () => {
  visit().view.onQuantity!("ipa", "60");
  render().view.onQuantity!("ipa", "500");
  expect(render().bar).toBeUndefined();
  expect(kept()).toEqual([]);
  render().view.onQuantity!("ipa", "60");
  render().edit!.discard();
  expect(kept()).toEqual([]);
  expect(visit().view.quantities).toEqual({ ipa: "500", stout: "12" });
});

it("clears the kept change once it is saved, not before", () => {
  visit().view.onQuantity!("ipa", "60");
  render().view.onReasonCode!("customer_request");
  render().submit();
  expect(harness.run).toHaveBeenCalledOnce();
  expect(kept()).toHaveLength(1);
  harness.run.mock.calls[0][2]({ warnings: [] });
  expect(kept()).toEqual([]);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith({ warnings: [] });
});

it("drops the change and says so when someone else changed the saved lines", () => {
  visit().view.onQuantity!("ipa", "60");
  const now = [{ ...lines[0], qty_ordered: 450 }, lines[1]];
  const again = visit(now);
  expect(again.view.quantities).toEqual({ ipa: "450", stout: "12" });
  expect(again.bar).toContain("were not restored");
  expect(again.edit).toBeUndefined();
  expect(kept()).toEqual([]);
});

it("says nothing when the order now holds the change: a save whose answer was lost, then retried", () => {
  visit().view.onQuantity!("ipa", "60");
  render().view.lineEdit!.onRemove!("stout");
  render().view.lineEdit!.onAdd!();
  const key = render().view.lineEdit!.added[0].key;
  render().view.lineEdit!.onSku!(key, "sku-lager");
  render().view.onQuantity!(key, "3");
  // A kept SKU keeps its line id and an added one gets a new id; their order is not promised.
  const again = visit([{ id: "new-2", sku_id: "sku-lager", qty_ordered: 3 }, { id: "ipa", sku_id: "sku-ipa", qty_ordered: 60 }]);
  expect(again.bar).toBeUndefined();
  expect(kept()).toEqual([]);
});

it("says so when a change cannot be read or kept", () => {
  tab.set("mgr:order-lines:actor:brewery:order", "{");
  expect(visit().bar).toContain("could not be read");
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem() {}, setItem() { throw new Error("full"); } });
  visit().view.onQuantity!("ipa", "60");
  expect(render().bar).toContain("could not be kept in this tab");
});

it("restores nothing where the lines cannot be edited", () => {
  visit().view.onQuantity!("ipa", "60");
  const shipped = visit(lines, false);
  expect(shipped.bar).toBeUndefined();
  expect(shipped.view.quantities).toEqual({ ipa: "500", stout: "12" });
});

it("focuses the required free-text reason on Confirm order without submitting", () => {
  harness.slots = [];
  harness.next = 0;
  useLineQuantities("order", lines).setQty("ipa", "60");
  harness.next = 0;
  expect(submitFocus(useLineQuantities("order", lines).onSubmit)).toBe("#line-change-reason");
  expect(harness.setError).toHaveBeenLastCalledWith("Reason required");
  expect(harness.run).not.toHaveBeenCalled();
});

it("omits an untouched draft note but sends an edit and an explicit clear", () => {
  harness.slots = [];
  const onSave = vi.fn();
  const field = vi.spyOn(E, "edit");
  function save() {
    harness.next = 0;
    const form = EditDraftOrderView({ model: editDraftOrder, onSave });
    form.props.onSubmit({ preventDefault() {} });
    return onSave.mock.lastCall![0].note;
  }
  try {
    expect(save()).toBeUndefined();
    const changeNote = field.mock.calls.find(([label]) => label === "Note")![4]!.onChange!;
    changeNote("Side door");
    expect(save()).toBe("Side door");
    changeNote("");
    expect(save()).toBe("");
  } finally {
    field.mockRestore();
  }
});

it("focuses the missing reason or Other note without a browser prompt or a save", () => {
  visit().view.onQuantity!("ipa", "60");
  // The browser's prompt scrolls to the hidden select behind Reason and shifts the whole page.
  expect((render().form.props as { noValidate?: boolean }).noValidate).toBe(true);
  expect(render().submit()).toBe("#line-change-code");
  expect(harness.setError).toHaveBeenLastCalledWith("Choose a reason");
  render().view.onReasonCode!("other");
  expect(render().submit()).toBe("#line-change-reason");
  expect(harness.setError).toHaveBeenLastCalledWith("Add a note for Other");
  expect(harness.run).not.toHaveBeenCalled();
  // Choosing one, or dropping the change, answers it.
  render().view.onReasonCode!("short");
  expect(harness.setError).toHaveBeenLastCalledWith(null);
  render().submit();
  harness.setError.mockClear();
  render().edit!.discard();
  expect(harness.setError).toHaveBeenLastCalledWith(null);
});

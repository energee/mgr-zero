// tests/unsaved-sheet.test.ts — closing a customer or brand sheet asks before it drops unsaved changes (#2530):
// Close, Escape and a click outside (one onClose), a link in the sheet, the browser's Back, what counts as unsaved on each form,
// a removal inside the sheet, and Save customer's pinned bar.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import type * as CommandFormModule from "@/lib/commands/use-command-form";

const harness = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => () => void)[], replace: vi.fn(), push: vi.fn(), run: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useId: () => "id",
  // State kept between draws of one component; `slots = []` opens it again.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => { harness.slots[slot] = typeof value === "function" ? value(harness.slots[slot]) : value; }];
  },
  useEffect: (effect: () => () => void) => { harness.effects.push(effect); },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/customers", useSearchParams: () => new URLSearchParams("q=al&customer=c1"), useRouter: () => ({ replace: harness.replace, push: harness.push }),
}));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/components/mgr/similar-names", () => ({ useSimilarNames: () => ({ check() {}, note: null }) }));
vi.mock("@/lib/commands/use-command-form", async importOriginal => ({
  ...await importOriginal<typeof CommandFormModule>(),
  useCommandAction: () => ({ busy: false, error: null, fieldErrors: {}, run: harness.run }),
}));

import { BrandPage } from "@/app/(app)/catalog/brands/[id]/brand-page";
import { DeleteCommandButton } from "@/app/(app)/delete-command-button";
import { DiscardChanges } from "@/components/mgr/discard-changes";
import { AddressSheet } from "@/components/mgr/order-sheet-link";
import { RecordSheet } from "@/components/mgr/record-sheet";
import { BrandView } from "@/components/mgr/views/brand";
import { SaveBar } from "@/components/mgr/views/brew-prep";
import { CustomerLicenseField, CustomerSaleChannelField, CustomerView } from "@/components/mgr/views/customer";
import { Button } from "@/components/ui/button";
import { toCustomerViewProps } from "@/lib/mgr/customer-view";
import { brandHazy } from "./fixtures/catalog";
import { customerRidgeline } from "./fixtures/customers";

type Node = ReactElement<Record<string, unknown> & { children?: unknown }>;
/** Every drawn element under `node` that `is` accepts. */
function all(node: unknown, is: (element: Node) => boolean): Node[] {
  if (Array.isArray(node)) return node.flatMap(child => all(child, is));
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Node;
  return [...(is(element) ? [element] : []), ...all(element.props.children, is)];
}
const find = (node: unknown, type: unknown) => all(node, element => element.type === type)[0];
function draw<Props>(component: (props: Props) => unknown, props: Props) {
  harness.next = 0;
  harness.effects = [];
  return component(props) as Node;
}

beforeEach(() => { harness.slots = []; vi.clearAllMocks(); harness.run.mockResolvedValue(true); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the sheet", () => {
  const HERE = "https://mgr.test/customers?q=al&customer=c1", LIST = "https://mgr.test/customers?q=al";
  let unsaved: "true" | "saving" | undefined, history: EventTarget & { traverseTo: ReturnType<typeof vi.fn> };
  function sheet() {
    const drawn = draw(AddressSheet, { param: "customer", title: "Customer", children: "the record" });
    const question = DiscardChanges(find(drawn, DiscardChanges).props as Parameters<typeof DiscardChanges>[0]);
    const press = (label: string) => (all(question, element => element.type === Button && element.props.children === label)[0].props.onClick as () => void)();
    return {
      close: find(drawn, RecordSheet).props.onClose as () => void,
      click: all(drawn, element => element.props.children === "the record")[0].props.onClickCapture as (event: unknown) => void,
      title: question.props.title, asking: question.props.open, dismiss: () => (question.props.onOpenChange as (open: boolean) => void)(false), press,
    };
  }
  /** The browser is about to go to another entry of the tab's history. Returns whether the page stopped it. */
  function travel(url: string, more: { navigationType?: string; cancelable?: boolean } = {}) {
    const event = Object.assign(new Event("navigate", { cancelable: more.cancelable ?? true }), { navigationType: more.navigationType ?? "traverse", destination: { url, key: "list" } });
    history.dispatchEvent(event);
    return event.defaultPrevented;
  }
  /** Clicks a link in the sheet. Returns whether the page stopped it. */
  function follow(href: string, more: { target?: string; metaKey?: boolean } = {}) {
    const preventDefault = vi.fn();
    sheet().click({ target: { closest: () => ({ href, target: more.target ?? "" }) }, metaKey: more.metaKey ?? false, preventDefault, stopPropagation() {} });
    return preventDefault.mock.calls.length > 0;
  }
  beforeEach(() => {
    unsaved = undefined;
    history = Object.assign(new EventTarget(), { traverseTo: vi.fn() });
    vi.stubGlobal("window", { navigation: history });
    vi.stubGlobal("document", { querySelector: (selector: string) => selector === "[data-unsaved]" && unsaved ? { dataset: { unsaved } } : null });
    sheet();
    harness.effects[0]();
  });

  it("closes at once when nothing is unsaved", () => {
    expect(travel(LIST)).toBe(false);
    expect(follow("https://mgr.test/customers")).toBe(false);
    sheet().close();
    expect(harness.replace).toHaveBeenCalledExactlyOnceWith("/customers?q=al", { scroll: false });
    expect(sheet().asking).toBe(false);
  });

  it("asks Discard changes? first; Keep editing and Escape leave the sheet open, Discard closes it", () => {
    unsaved = "true";
    for (const answer of [() => sheet().press("Keep editing"), () => sheet().dismiss()]) {
      sheet().close();
      expect(sheet()).toMatchObject({ asking: true, title: "Discard changes?" });
      answer();
      expect(sheet().asking).toBe(false);
    }
    expect(harness.replace).not.toHaveBeenCalled();
    sheet().close();
    sheet().press("Discard");
    expect(harness.replace).toHaveBeenCalledExactlyOnceWith("/customers?q=al", { scroll: false });
    expect(sheet().asking).toBe(false);
  });

  it("stops Back and asks, each time, then goes back on Discard", () => {
    unsaved = "true";
    for (let press = 0; press < 2; press++) {
      expect(travel(LIST)).toBe(true);
      expect(sheet().asking).toBe(true);
      if (press === 0) sheet().press("Keep editing");
    }
    expect(history.traverseTo).not.toHaveBeenCalled();
    sheet().press("Discard");
    expect(history.traverseTo).toHaveBeenCalledExactlyOnceWith("list");
    expect(travel(LIST)).toBe(false);
    expect(sheet().asking).toBe(false);
  });

  it("does not ask for a move within the open sheet, the app's own navigation, or a Back the browser will not hold", () => {
    unsaved = "true";
    expect(travel(`${HERE}#compliance`)).toBe(false);
    expect(travel(LIST, { navigationType: "replace" })).toBe(false);
    expect(travel(LIST, { cancelable: false })).toBe(false);
    expect(sheet().asking).toBe(false);
  });

  it("asks before a link in the sheet leaves it, but not for a jump or a new tab", () => {
    unsaved = "true";
    expect(follow(`${HERE}#compliance`)).toBe(false);
    expect(follow("https://mgr.test/customers", { metaKey: true })).toBe(false);
    expect(follow("https://mgr.test/customers", { target: "_blank" })).toBe(false);
    expect(sheet().asking).toBe(false);
    expect(follow("https://mgr.test/customers")).toBe(true);
    expect(sheet().asking).toBe(true);
    sheet().press("Discard");
    expect(harness.push).toHaveBeenCalledExactlyOnceWith("https://mgr.test/customers");
  });

  it("stays open and asks nothing while the change is being saved, because Discard could not take it back", () => {
    unsaved = "saving";
    sheet().close();
    expect(travel(LIST)).toBe(true);
    expect(follow("https://mgr.test/customers")).toBe(true);
    expect(sheet().asking).toBe(false);
    expect(harness.replace).not.toHaveBeenCalled();
    unsaved = undefined;
    sheet().close();
    expect(harness.replace).toHaveBeenCalledOnce();
  });

  it("opens in a browser without the Navigation API", () => {
    vi.stubGlobal("window", {});
    sheet();
    expect(() => harness.effects[0]()()).not.toThrow();
  });
});

describe("what counts as unsaved", () => {
  it("a customer field that differs from the saved one, until it is put back or saved", async () => {
    const model = toCustomerViewProps(customerRidgeline);
    const onSave = vi.fn(async () => true);
    const view = (busy = false) => draw(CustomerView, { model, onSave, busy });
    const license = (value: string) => (find(view(), CustomerLicenseField).props.controls as { onChange: (value: string) => void }).onChange(value);
    const saved = model.editValues.licenseNumber;
    expect(view().props["data-unsaved"]).toBeUndefined();
    license(`${saved}9`);
    expect(view().props["data-unsaved"]).toBe("true");
    license(saved);
    expect(view().props["data-unsaved"]).toBeUndefined();
    license(`${saved}9`);
    const save = () => (find(view(), "form").props.onSubmit as (event: unknown) => unknown)({ preventDefault() {} });
    expect(view(true).props["data-unsaved"]).toBe("saving");
    // Put back while the save runs: the earlier value is still on its way, so the sheet must not close.
    license(saved);
    expect(view(true).props["data-unsaved"]).toBe("saving");
    license(`${saved}9`);
    onSave.mockResolvedValueOnce(false);
    await save();
    expect(view().props["data-unsaved"]).toBe("true");
    await save();
    expect(view().props["data-unsaved"]).toBeUndefined();
  });

  it("a sale channel a Pricing manager changed, until it is saved; a refused save keeps it", async () => {
    const onSaveSaleChannel = vi.fn(async () => true);
    const view = () => draw(CustomerView, { model: toCustomerViewProps(customerRidgeline), canWrite: false, canPrice: true, onSaveSaleChannel });
    const save = () => (find(view(), "form").props.onSubmit as (event: unknown) => unknown)({ preventDefault() {} });
    expect(all(find(view(), SaveBar), element => element.props.label === "Save sale channel")).toHaveLength(1);
    expect(view().props["data-unsaved"]).toBeUndefined();
    (find(view(), CustomerSaleChannelField).props.controls as { onChange: (value: string) => void }).onChange("channel-2");
    expect(view().props["data-unsaved"]).toBe("true");
    onSaveSaleChannel.mockResolvedValueOnce(false);
    await save();
    expect(view().props["data-unsaved"]).toBe("true");
    await save();
    expect(onSaveSaleChannel).toHaveBeenLastCalledWith("channel-2");
    expect(view().props["data-unsaved"]).toBeUndefined();
  });

  it("a brand field, but not the category renamed on every brand at once", async () => {
    const brand = { ...brandHazy.brand, id: "b1", category: "Core" };
    const props = { brand, styles: [], categories: ["Core"], priceGroups: [], compliance: undefined, cost: undefined, pools: [], canSell: true, canManageFormats: true, canPrice: true, today: "2026-12-29" } as unknown as Parameters<typeof BrandPage>[0];
    const page = () => draw(BrandPage, props);
    const controls = () => find(page(), BrandView).props.controls as Record<string, (value: string) => void>;
    const saved = brand.description ?? "";
    expect(page().props["data-unsaved"]).toBeUndefined();
    controls().description(`${saved}!`);
    expect(page().props["data-unsaved"]).toBe("true");
    controls().description(saved);
    expect(page().props["data-unsaved"]).toBeUndefined();

    harness.run.mockImplementation(async (_name: string, _input: unknown, onSuccess?: (data: unknown) => void) => { onSuccess?.({}); return true; });
    const categories = find(page(), BrandView).props.categoryAction as Node;
    await (categories.props.onSave as (name: string, previous?: string) => Promise<boolean>)("Year-round", "Core");
    expect(find(page(), BrandView).props.model).toMatchObject({ category: "Year-round" });
    expect(page().props["data-unsaved"]).toBeUndefined();

    controls().description(`${saved}!`);
    const save = () => (page().props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
    // Refused, because someone else changed the brand since: what was typed is still not saved.
    harness.run.mockResolvedValueOnce(false);
    await save();
    expect(page().props["data-unsaved"]).toBe("true");
    await save();
    expect(page().props["data-unsaved"]).toBeUndefined();
  });
});

it("a removal without a redirect leaves the sheet open", async () => {
  harness.run.mockImplementation(async (_name: string, _input: unknown, onSuccess?: (data: unknown) => void) => { onSuccess?.({}); return true; });
  const remove = (redirect?: string) => (draw(DeleteCommandButton, { control: () => null, command: "delete_ship_to", input: { shipToId: "s1" }, name: "Dock door", redirect }).props.onDelete as () => Promise<boolean>)();
  await remove();
  expect(harness.replace).not.toHaveBeenCalled();
  await remove("/customers");
  expect(harness.replace).toHaveBeenCalledExactlyOnceWith("/customers");
});

it("keeps Save customer in the bar stuck to the bottom of the scroll", () => {
  const model = toCustomerViewProps(customerRidgeline);
  const saves = (node: unknown) => all(node, element => element.props.label === "Save customer").length;
  const view = draw(CustomerView, { model });
  expect(saves(find(view, SaveBar))).toBe(1);
  harness.slots = [];
  expect(find(draw(CustomerView, { model, canWrite: false }), SaveBar)).toBeUndefined();
});

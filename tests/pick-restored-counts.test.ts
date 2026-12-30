// Counts typed on Pick stay in the tab until the pick is saved or the picker starts over, and coming back says so (#2785).
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const harness = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => void)[], setError: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between the renders of one form; effects run once, after its first render.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => { harness.slots[slot] = typeof value === "function" ? value(harness.slots[slot]) : value; }];
  },
  useRef: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = { current: initial };
    return harness.slots[slot];
  },
  useEffect: (effect: () => void) => { harness.effects.push(effect); },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: vi.fn(), setError: harness.setError }) }));

import { PickForm } from "@/app/(app)/orders/[id]/pick-form";
import type { PickView } from "@/components/mgr/views/pick";

const key = "mgr:pick-counts:actor:brewery:order";
const line = { id: "a", sku_id: "sku-a", qty_ordered: 5, qty_picked: null as number | null, skus: null };
const lines = [line, { ...line, id: "b", sku_id: "sku-b", qty_ordered: 4 }];
let tab: Map<string, string>;

type Form = ReactElement<{ onClickCapture?: (event: MouseEvent) => void; children: ReactElement<ComponentProps<typeof PickView>> }>;
function draw(current = lines) {
  harness.next = 0;
  const page = PickForm({ snapshot: { backHref: "/orders/order", order: { id: "order", order_no: 1, from_location_id: "source" }, lines: current, locations: [] } });
  const form = page.props.children[0] as Form;
  return { ...form.props.children.props, click: form.props.onClickCapture };
}
/** Open the page afresh, as a reload or a second visit does. */
function open(current = lines) {
  harness.slots = []; harness.effects = [];
  draw(current);
  harness.effects.forEach(effect => effect());
  return draw(current);
}
const notice = (view: { notice?: ReactNode }) => view.notice ? renderToStaticMarkup(view.notice) : "";
const startOver = (view: { notice?: ReactNode }) => (view.notice as ReactElement<{ onStartOver: () => void }>).props.onStartOver();

beforeEach(() => {
  tab = new Map();
  harness.setError.mockReset();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});

it("keeps the counts when the picker leaves by the back link, and says so on return", () => {
  open().onQuantity!("a", "2");
  const back = { target: { closest: () => ({ getAttribute: () => "/orders/order" }) }, button: 0, preventDefault() {} } as unknown as MouseEvent;
  draw().click?.(back);
  const view = open();
  expect(view.quantities).toEqual({ a: "2", b: "4" });
  expect(notice(view)).toContain("Restored your counts. Check them before you save.");
});

it("Start over returns to the starting counts and forgets the kept ones", () => {
  open().onQuantity!("a", "2");
  startOver(open());
  const view = draw();
  expect(view.quantities).toEqual({ a: "5", b: "4" });
  expect(notice(view)).toBe("");
  expect(tab.has(key)).toBe(false);
  expect(harness.setError).toHaveBeenLastCalledWith(null);
  // The next edit builds on the starting counts, not on the ones just dropped.
  view.onQuantity!("b", "3");
  expect(draw().quantities).toEqual({ a: "5", b: "3" });
});

it("says nothing when no kept count differs from what the page starts with", () => {
  expect(notice(open())).toBe("");
  open().onQuantity!("a", "2");
  draw().onQuantity!("a", "5");
  expect(notice(open())).toBe("");
  // A line changed on the server wins, so its old count is not restored.
  open().onQuantity!("a", "2");
  const view = open([{ ...line, qty_ordered: 3 }, lines[1]]);
  expect(view.quantities).toEqual({ a: "3", b: "4" });
  expect(notice(view)).toBe("");
});

it("keeps the counts on screen when they cannot be discarded", () => {
  open().onQuantity!("a", "2");
  const view = open();
  vi.stubGlobal("sessionStorage", { ...sessionStorage, removeItem: () => { throw Error("blocked"); } });
  startOver(view);
  expect(draw().quantities).toEqual({ a: "2", b: "4" });
  expect(harness.setError).toHaveBeenLastCalledWith("Working counts could not be discarded. Try again.");
});

// tests/receive-draft.test.ts — what is entered while receiving a purchase order is kept in the tab until the receipt
// is saved (#2769), and comes back only while the order still waits for the same goods.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => void)[], actorId: "actor", checked: true, run: vi.fn(), setError: vi.fn(), push: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between the renders of one page load; effects run once, after its first render.
  useState: (initial: unknown) => {
    const slot = h.next++;
    if (!(slot in h.slots)) h.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [h.slots[slot], (value: unknown) => { h.slots[slot] = value; }];
  },
  useEffect: (effect: () => void) => { h.effects.push(effect); },
}));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => h.checked }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: h.actorId, breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: h.run, setError: h.setError }) }));

import { ReceiveForm } from "@/app/(app)/purchase-orders/[id]/po-actions";
import type { ReceivePoView } from "@/components/mgr/views/receive-po";

type Props = Parameters<typeof ReceiveForm>[0];
const line = (id: string, qty_open: number) => ({ id, material_id: id, qty_ordered: 8, qty_received: 8 - qty_open, qty_open, expected_lot_code: "EXP", unit_cost_cents: 2850,
  material: { name: id, purchase_uom: "sack", purchase_uom_factor: 55, base_uom: "lb", lot_tracked: true } });
const receipt = (key: string) => ({ key, label: key, detail: "", href: `/${key}` });
const page: Props = {
  poId: "po", today: "2026-12-30", lines: [line("malt", 8), line("hops", 4)], onHand: [{ material_id: "malt", location_id: "loc", bin_id: "bin", qty: 20 }],
  locations: [{ id: "loc", name: "Warehouse" }, { id: "other", name: "Cold room" }],
  bins: [{ id: "bin", location_id: "loc", name: "Shelf" }, { id: "cold", location_id: "other", name: "Cold shelf" }],
  model: { title: "PO-0001", state: "sent", closure: "cancel", history: [] },
};
const key = "mgr:receive:actor:brewery:po";

type View = Required<Parameters<typeof ReceivePoView>[0]> & { notice: ReactElement<{ onStartOver?: () => void }> | null };
function draw(input = page) {
  h.next = 0;
  const [form] = (ReceiveForm(input) as ReactElement<{ children: ReactElement<{ onSubmit: (event: unknown) => void; children: ReactElement<View> }>[] }>).props.children;
  const { model, controls, notice } = form.props.children.props;
  return { model, controls, notice, said: notice ? renderToStaticMarkup(notice) : "", lines: model.lines!.map(row => [row.qty, row.lot, row.bestBy, row.cropYear, row.cost]),
    submit: () => form.props.onSubmit({ preventDefault() {} }) };
}
/** Load the page afresh, as a reload or Back does. */
function load(input = page) {
  h.slots = []; h.effects = [];
  draw(input);
  h.effects.forEach(effect => effect());
  return draw(input);
}
const opened = [["8", "EXP", "", "", "28.50"], ["4", "EXP", "", "", "28.50"]];
function enter(input = page) {
  load(input).controls.quantity("malt", "6");
  draw(input).controls.lot("malt", "NL26-M1");
  draw(input).controls.bestBy("malt", "2028-01-01");
  draw(input).controls.cropYear("hops", "2025");
  draw(input).controls.cost("hops", "31");
  draw(input).controls.location("other");
  draw(input).controls.receivedOn("2026-12-29");
}

let tab: Map<string, string>;
beforeEach(() => {
  tab = new Map();
  h.actorId = "actor"; h.checked = true;
  h.run.mockReset();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});

it("brings everything entered back after a reload and says so; Start over returns to the amounts due", () => {
  enter();
  const view = load({ ...page, today: "2026-12-31" });
  expect(view.lines).toEqual([["6", "NL26-M1", "2028-01-01", "2026", "28.50"], ["4", "EXP", "", "2025", "31"]]);
  expect(view.model).toMatchObject({ locationId: "other", binId: "cold", receivedOn: "2026-12-29" });
  expect(view.said).toContain("Restored what you had entered. Check it before you receive.");
  view.notice!.props.onStartOver!();
  expect(draw().lines).toEqual(opened);
  expect(draw().model).toMatchObject({ locationId: "loc", binId: "bin", receivedOn: "2026-12-30" });
  expect(draw().said).toBe("");
  expect(h.setError).toHaveBeenLastCalledWith(null);
  expect(tab.size).toBe(0);
});

it("keeps nothing once the form is back to how it opened", () => {
  load().controls.quantity("malt", "6");
  expect(tab.size).toBe(1);
  draw().controls.quantity("malt", "8");
  expect(tab.size).toBe(0);
});

it("never brings them back for another order or person", () => {
  enter();
  expect([...tab.keys()]).toEqual([key]);
  expect(load({ ...page, poId: "other" }).lines).toEqual(opened);
  h.actorId = "other";
  expect(load().lines).toEqual(opened);
});

it.each([
  ["part of it was received", { ...page, lines: [line("malt", 2), line("hops", 4)] }],
  ["a receipt was saved and corrected back", { ...page, model: { ...page.model, history: [receipt("one"), receipt("two")] } }],
])("starts over, and says so, once %s", (_name, now) => {
  enter();
  const view = load(now);
  expect(view.lines[0][0]).toBe(String(now.lines[0].qty_open));
  expect(view.said).toContain("This order changed since you counted, so the page starts over.");
  expect(view.said).not.toContain("Start over");
  expect(tab.size).toBe(0);
});

it("asks again for a location or bin that is no longer offered", () => {
  enter();
  expect(load({ ...page, bins: page.bins.slice(0, 1) }).model).toMatchObject({ locationId: "other", binId: "" });
  expect(load({ ...page, locations: page.locations.slice(0, 1) }).model).toMatchObject({ locationId: "", binId: "" });
});

it("forgets them once the receipt is saved, and keeps them when it is refused", () => {
  enter();
  draw().submit();
  expect(tab.size).toBe(1);
  h.run.mock.calls[0][2]({ receipt_id: "receipt" });
  expect(tab.size).toBe(0);
  expect(h.push).toHaveBeenCalledWith("/purchase-orders/po?receipt=receipt");
});

it("restores the same input a request was sent with, so a retry cannot receive twice", () => {
  enter();
  draw().submit();
  load();
  draw().submit();
  expect(h.run.mock.calls[1].slice(0, 2)).toEqual(h.run.mock.calls[0].slice(0, 2));
});

it("keeps nothing from a correction or a draft order", () => {
  for (const state of ["correction", "draft"]) {
    const other = { ...page, model: { ...page.model, state } };
    load(other).controls.quantity("malt", "6");
    expect(draw(other).lines[0][0]).toBe("6");
    expect(tab.size).toBe(0);
  }
  enter();
  expect(load({ ...page, model: { ...page.model, state: "correction" } }).said).toBe("");
  expect(tab.size).toBe(1);
});

it("says when they cannot be read or kept, and still takes them", () => {
  tab.set(key, "not-json");
  expect(load().said).toMatch(/role="alert"[\s\S]*could not be restored/);
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
  load().controls.quantity("malt", "6");
  expect(draw().said).toContain("could not be kept in this tab");
  expect(draw().lines[0][0]).toBe("6");
});

it("restores nothing over a copy of the page that is not checked yet, and leaves the kept entries alone", () => {
  enter();
  h.checked = false;
  const view = load();
  expect(view.lines).toEqual(opened);
  expect(view.said).toBe("");
  expect([...tab.keys()]).toEqual([key]);
});

it.each(["received", "cancelled"])("drops them and says so once the order is %s", state => {
  enter();
  const over = { ...page, model: { ...page.model, state } };
  // Retry saved request may have recorded this very count, so the message must not claim that it is lost.
  expect(load(over).said).toContain("no longer waiting for goods, so what you had entered was dropped. If you had sent it, it may be a receipt below.");
  expect(tab.size).toBe(0);
  expect(load(over).said).toBe("");
});

it("drops a record that cannot be read on a received order, so it is not checked at every visit", () => {
  tab.set(key, "{");
  load({ ...page, model: { ...page.model, state: "received" } });
  expect(tab.size).toBe(0);
});

it("asks nobody to enter a count again on a received order when storage is blocked", () => {
  vi.stubGlobal("sessionStorage", { getItem() { throw new Error("blocked"); } });
  expect(load({ ...page, model: { ...page.model, state: "received" } }).said).toBe("");
});

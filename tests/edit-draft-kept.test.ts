// tests/edit-draft-kept.test.ts — what is changed on Edit draft is kept in the tab until it is saved (#2757), and comes
// back only while the saved draft is what it was.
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
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ isFetchedAfterMount: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: h.actorId, breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, succeeded: null, run: h.run, setError: h.setError }) }));

import { EditDraftForm } from "@/app/(app)/orders/[id]/edit-draft-form";
import type { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { editDraftOrder as saved } from "./fixtures/edit-draft-order";

const key = "mgr:edit-draft:actor:brewery:order";
type View = Required<Parameters<typeof EditDraftOrderView>[0]> & { notice: ReactElement<{ onStartOver?: () => void }> | null };
function draw(model = saved, orderId = "order", expectedLines: Record<string, number> = { line: 3 }) {
  h.next = 0;
  const view = (EditDraftForm({ orderId, expectedLines, model, timeZone: "UTC" }) as ReactElement<View>).props;
  return { ...view, said: view.notice ? renderToStaticMarkup(view.notice) : "", change: (patch: object) => view.onChange({ ...view.fields, ...patch }) };
}
/** Load the page afresh, as a reload or Back does. */
function load(model = saved, orderId = "order") {
  h.slots = []; h.effects = [];
  draw(model, orderId);
  h.effects.forEach(effect => effect());
  return draw(model, orderId);
}
const typed = { shipToId: "shop", poNumber: "PO-43", lines: [{ skuId: "pils", qty: "5" }, { skuId: "", qty: "" }] };
const opened = { shipToId: "dock", requestedShipDate: "2026-10-12", poNumber: "PO-42", note: saved.note, pickup: false, lines: saved.lines };
const enter = () => load().change(typed);

let tab: Map<string, string>;
beforeEach(() => {
  tab = new Map();
  h.actorId = "actor"; h.checked = true;
  h.run.mockReset();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});

it("brings the changes back after a reload and says so; Start over returns to the saved draft", () => {
  enter();
  const view = load();
  expect(view.fields).toEqual({ ...opened, ...typed });
  expect(view.said).toContain("Restored the changes you had not saved.");
  view.notice!.props.onStartOver!();
  expect(draw().fields).toEqual(opened);
  expect(draw().said).toBe("");
  expect(h.setError).toHaveBeenLastCalledWith(null);
  expect(tab.size).toBe(0);
});

it("restores a cleared note unless someone changed the saved note", () => {
  load().change({ note: "" });
  expect(load().fields.note).toBe("");
  const updated = load({ ...saved, note: "Use the side door" });
  expect(updated.fields.note).toBe("Use the side door");
  expect(updated.said).toContain("This draft changed");
});

it("keeps nothing once the form is back to the saved draft", () => {
  enter();
  draw().change(opened);
  expect(tab.size).toBe(0);
});

it("never brings them back for another order or person", () => {
  enter();
  expect([...tab.keys()]).toEqual([key]);
  expect(load(saved, "other").fields).toEqual(opened);
  h.actorId = "other";
  expect(load().fields).toEqual(opened);
});

it("drops them, and says so, when the draft was changed by someone else", () => {
  enter();
  const view = load({ ...saved, lines: [{ skuId: "pils", qty: "4" }] });
  expect(view.fields.lines).toEqual([{ skuId: "pils", qty: "4" }]);
  expect(view.said).toContain("This draft changed since you edited it");
  expect(view.said).not.toContain("Start over");
  expect(tab.size).toBe(0);
});

it("does not call a different line order or a rewritten number a change", () => {
  enter();
  expect(load({ ...saved, lines: [{ skuId: "stout", qty: "2.0" }, { skuId: "pils", qty: "3" }] }).fields.poNumber).toBe("PO-43");
});

it("drops them quietly when the draft already holds them, as after a save whose answer never came", () => {
  load().change({ poNumber: " PO-43 ", lines: [{ skuId: "stout", qty: "2" }, { skuId: "pils", qty: "05" }] });
  const view = load({ ...saved, poNumber: "PO-43", lines: [{ skuId: "pils", qty: "5" }, { skuId: "stout", qty: "2" }] });
  expect(view.said).toBe("");
  expect(tab.size).toBe(0);
});

it("forgets them once the draft is saved, and keeps them when it is refused", () => {
  enter();
  draw().onSave({ requestedShipDate: null, poNumber: "PO-43", lines: [{ skuId: "pils", qty: 5 }] });
  expect(tab.size).toBe(1);
  h.run.mock.calls[0][2]();
  expect(tab.size).toBe(0);
  expect(h.push).toHaveBeenCalledWith("/orders/order");
});

it("says when they cannot be read or kept, and still takes them", () => {
  tab.set(key, "not-json");
  expect(load().said).toMatch(/role="alert"[\s\S]*could not be restored/);
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
  load().change(typed);
  expect(draw().said).toContain("could not be kept in this tab");
  expect(draw().fields.poNumber).toBe("PO-43");
});

it("restores nothing over a copy of the page that is not checked yet, and leaves the kept changes alone", () => {
  enter();
  h.checked = false;
  const view = load();
  expect(view.fields).toEqual(opened);
  expect(view.said).toBe("");
  expect([...tab.keys()]).toEqual([key]);
});

// Every save gives the lines new ids, so naming the newer ones would carry older changes past the server's check.
it("saves against the lines it was opened on, even after a refresh with the form open", () => {
  enter();
  const refreshed = draw(saved, "order", { newer: 3 });
  refreshed.onSave({ poNumber: "PO-43" } as never);
  expect(h.run.mock.lastCall![1]).toMatchObject({ expectedLines: { line: 3 } });
});

// tests/bin-count-draft.test.ts — a bin count is kept in the tab until it is saved (#2747), and comes back only for the
// same person, brewery and bin, without the rows whose stock moved.
import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import type * as KeptEntriesModule from "@/components/mgr/kept-entries";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  slots: [] as unknown[], next: 0, actorId: "actor",
  blocks: [] as { sku_id: string; reason: string }[],
  opts: {} as { build: () => unknown; onSuccess: (data: unknown) => void; target: string },
  submit: vi.fn(async () => {}), setOpen: vi.fn(), setError: vi.fn(),
  /** Whether the stock was read again (useFreshPage), and what the next read comes to. */
  page: "idle", answer: "fresh", effects: [] as (() => void)[],
}));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between the renders of one page load.
  useState: (initial: unknown) => {
    const slot = h.next++;
    if (!(slot in h.slots)) h.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [h.slots[slot], (value: unknown) => { h.slots[slot] = value; }];
  },
  // Only the last draw's effects, run when the sheet has opened.
  useEffect: (effect: () => void) => { h.effects.push(effect); },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: h.blocks }) }));
vi.mock("@/components/mgr/kept-entries", async importOriginal => ({
  ...await importOriginal<typeof KeptEntriesModule>(),
  useFreshPage: () => ({ state: h.page, read: () => { h.page = h.answer; } }),
}));
vi.mock("sonner", () => ({ toast: { success() {} } }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: h.actorId, breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, opts: typeof h.opts) => { h.opts = opts; return { open: true, setOpen: h.setOpen, submit: h.submit, setError: h.setError, submitting: false, error: null, failure: null }; },
}));

import { BinCountForm } from "@/app/(app)/locations/bin-count-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import type { BinMoveStock } from "@/lib/commands/inventory";
import { beginRecovery, finishRecovery } from "@/lib/commands/recovery";

const beer = (stock_id: string, name: string, qty: number): BinMoveStock =>
  ({ bin_id: "cold", kind: "sku", stock_id, lot_id: null, keg_size: null, name, unit: "case", lot_code: null, qty });
const stock = [beer("pils", "Pils case", 10), beer("stout", "Stout case", 6)];
const key = "mgr:bin-count:actor:brewery:cold";

type Node = ReactElement<Record<string, unknown> & { children?: unknown }>;
/** Every drawn element under `node` that `is` accepts. */
function all(node: unknown, is: (element: Node) => boolean): Node[] {
  if (Array.isArray(node)) return node.flatMap(child => all(child, is));
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Node;
  return [...(is(element) ? [element] : []), ...all(element.props.children, is)];
}
function draw(bin = "cold", rows = stock) {
  h.next = 0; h.effects = [];
  const sheet = BinCountForm({ bin: { id: bin, name: bin }, stock: rows.map(row => ({ ...row, bin_id: bin })), timeZone: "UTC" }) as Node;
  const form = all(sheet, element => element.type === "form")[0];
  const field = (label: string) => all(sheet, element => String(element.props["aria-label"] ?? element.props.label ?? "").startsWith(label))[0].props as { value: string; onChange: (value: string) => void };
  const [notice] = all(sheet, element => element.type === DraftNotice) as ReactElement<{ onStartOver?: () => void }>[];
  return {
    held: form.props.inert, field, notice: notice ? renderToStaticMarkup(notice) : "", startOver: notice?.props.onStartOver,
    open: (next: boolean) => (sheet.props.onOpenChange as (open: boolean) => void)(next),
    submit: () => (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }),
  };
}
/** Load the page afresh and open the sheet, as after a reload. */
function load(bin?: string, rows?: BinMoveStock[]) {
  h.slots = []; h.page = "idle";
  draw(bin, rows).open(true);
  draw(bin, rows);
  h.effects.forEach(effect => effect());
  return draw(bin, rows);
}
const input = () => h.opts.build() as { countedOn: string; lines: { skuId: string; qty: number }[] };
const counted = () => input().lines.map(line => [line.skuId, line.qty]);
const context = { actorId: "actor", breweryId: "brewery" };

let tab: Map<string, string>;
beforeEach(() => {
  tab = new Map();
  h.actorId = "actor"; h.answer = "fresh";
  h.blocks = [];
  h.submit.mockReset();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  vi.useFakeTimers({ now: new Date("2026-12-30T23:00:00Z") });
  return () => { vi.unstubAllGlobals(); vi.useRealTimers(); };
});
function enter() {
  load().field("Counted · Pils").onChange("8");
  draw().field("Counted · Stout").onChange("0");
}

it("brings back the counts and the day they were taken after a reload, and says so", () => {
  enter();
  vi.setSystemTime(new Date("2026-12-31T01:00:00Z"));
  const view = load();
  expect(counted()).toEqual([["pils", 8], ["stout", 0]]);
  expect(input().countedOn).toBe("2026-12-30");
  expect(view.notice).toContain("Restored the count");
  expect(view.notice).toContain("Start over");
});

it("does not submit a restored count for a beer now blocked by a transfer", () => {
  enter();
  h.blocks = [{ sku_id: "stout", reason: "Transfer not finished" }];
  expect(load().notice).toContain("Restored the count");
  expect(counted()).toEqual([["pils", 8]]);
});

it("leaves a row blank when its stock moved since", () => {
  enter();
  load("cold", [stock[0], { ...stock[1], qty: 5 }]);
  draw("cold", [stock[0], { ...stock[1], qty: 5 }]);
  expect(counted()).toEqual([["pils", 8]]);
});

it("opens empty on today, and says so, when the stock of every beer counted moved since", () => {
  enter();
  vi.setSystemTime(new Date("2026-12-31T01:00:00Z"));
  const moved = stock.map(row => ({ ...row, qty: row.qty - 1 }));
  const view = load("cold", moved);
  expect(view.notice).toContain("every beer you had counted has changed");
  expect(input()).toMatchObject({ countedOn: "2026-12-31", lines: [] });
  expect(tab.size).toBe(0);
});

it("still says a count may be saved when its own save moved every row, and starts on today", async () => {
  enter();
  h.submit.mockImplementation(async () => { beginRecovery(sessionStorage, context, "/locations/1", "record_bin_count", input(), { target: h.opts.target }); });
  await draw().submit();
  vi.setSystemTime(new Date("2026-12-31T01:00:00Z"));
  const view = load("cold", [{ ...stock[0], qty: 8 }]);
  expect(view.notice).toContain("may be saved already");
  expect(input()).toMatchObject({ countedOn: "2026-12-31", lines: [] });
});

it("says nothing when the sheet was only closed and opened again", () => {
  enter();
  draw().open(false);
  draw().open(true);
  expect(draw().notice).toBe("");
  expect(counted()).toEqual([["pils", 8], ["stout", 0]]);
});

it("keeps each bin and each person apart", () => {
  enter();
  expect([...tab.keys()]).toEqual([key]);
  load("dry");
  expect(counted()).toEqual([]);
  h.actorId = "other";
  expect(load().notice).toBe("");
  expect(counted()).toEqual([]);
});

it("Start over clears the counts, the day, a refusal's error and what was kept", () => {
  enter();
  vi.setSystemTime(new Date("2026-12-31T01:00:00Z"));
  load().startOver!();
  draw();
  expect(counted()).toEqual([]);
  expect(input().countedOn).toBe("2026-12-31");
  expect(draw().notice).toBe("");
  expect(h.setError).toHaveBeenLastCalledWith(null);
  expect(tab.size).toBe(0);
});

it("keeps nothing once every count is blank again, and leaves nothing after a save", async () => {
  enter();
  draw().field("Counted · Pils").onChange("");
  draw().field("Counted · Stout").onChange("");
  expect(tab.size).toBe(0);
  enter();
  h.submit.mockImplementation(async () => { h.opts.onSuccess({ counted: 2, adjusted: 2 }); });
  await draw().submit();
  expect(tab.size).toBe(0);
  expect(load().notice).toBe("");
});

it("keeps a refused count through a reload", async () => {
  enter();
  await draw().submit();
  await Promise.resolve();
  load();
  expect(counted()).toEqual([["pils", 8], ["stout", 0]]);
});

it("brings back a count sent without an answer until its request is settled, then clears it once and says so", async () => {
  enter();
  let attempt: Parameters<typeof finishRecovery>[1];
  h.submit.mockImplementation(async () => { ({ attempt } = beginRecovery(sessionStorage, context, "/locations/1", "record_bin_count", input(), { target: h.opts.target })); });
  await draw().submit();
  const sent = input();
  // It may be saved by now, so the notice must not say that it is not.
  expect(load().notice).toContain("may be saved already");
  expect(draw().notice).not.toContain("had not saved");
  // Unchanged, it is sent under the same request id, so it cannot be saved twice.
  expect(input()).toEqual(sent);
  // A change made while it waits does not make it a new count.
  draw().field("Counted · Pils").onChange("9");
  finishRecovery(sessionStorage, attempt!);
  expect(load().notice).toContain("has been settled since");
  expect(counted()).toEqual([]);
  expect(tab.size).toBe(0);
  expect(load().notice).toBe("");
});

// Discard saved request leaves this page, and the counts typed on it, as they are.
it("clears a sent count still on the page once its request is settled there", async () => {
  enter();
  let attempt: Parameters<typeof finishRecovery>[1];
  h.submit.mockImplementation(async () => { ({ attempt } = beginRecovery(sessionStorage, context, "/locations/1", "record_bin_count", input(), { target: h.opts.target })); });
  await draw().submit();
  const reopen = () => { draw().open(false); draw().open(true); return draw(); };
  expect(reopen().notice).toBe("");
  expect(counted()).toEqual([["pils", 8], ["stout", 0]]);
  finishRecovery(sessionStorage, attempt!);
  expect(reopen().notice).toContain("has been settled since");
  expect(counted()).toEqual([]);
  expect(tab.size).toBe(0);
});

it("keeps the counts on the page when the tab cannot be read as the sheet opens again", () => {
  enter();
  draw().open(false);
  vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); } });
  draw().open(true);
  expect(draw().notice).toContain("could not be kept in this tab");
  expect(counted()).toEqual([["pils", 8], ["stout", 0]]);
});

it("says when a kept count cannot be read or kept, and still takes the count", () => {
  tab.set(key, "not-json");
  expect(load().notice).toMatch(/role="alert"[\s\S]*could not be restored/);
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
  load().field("Counted · Pils").onChange("8");
  expect(draw().notice).toContain("could not be kept in this tab");
  expect(counted()).toEqual([["pils", 8]]);
  // Once there is room again, the count is kept and the notice goes.
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  draw().field("Counted · Pils").onChange("9");
  expect(draw().notice).toBe("");
});

it.each(["reading", "unanswered"])("holds the sheet and keeps the count while the stock is %s", answer => {
  enter();
  h.answer = answer;
  const view = load();
  expect(view.held).toBe(true);
  expect(view.field("Counted · Pils").value).toBe("");
  expect(tab.has(key)).toBe(true);
});
it("does not read the stock again when no count is kept", () => {
  h.answer = "reading";
  expect(load().held).toBe(false);
});

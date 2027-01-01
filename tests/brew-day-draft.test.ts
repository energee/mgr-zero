// tests/brew-day-draft.test.ts — what is entered on a planned batch's Brew day tab is kept in the browser tab until
// the brew is recorded (#2468). Ingredient lines come back only while the plan and saved Prep are what they were.
// A recorded batch's Add brew turn and Correct turn are kept the same way (#2730), for the turns they were typed over.
import { createElement, type ReactElement } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  actorId: "actor", checked: true, slots: [] as unknown[], next: 0, changed: false, effects: [] as (() => void)[],
  action: { busy: false, blocked: false, pending: null as object | null, succeeded: null as string | null, error: null, setError: vi.fn(), run: vi.fn() },
}));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State and effects kept between the renders of one visit to the page; `slots = []` is a fresh visit.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => {
      const next = typeof value === "function" ? value(harness.slots[slot]) : value;
      harness.changed ||= !Object.is(next, harness.slots[slot]);
      harness.slots[slot] = next;
    }];
  },
  useEffect: (effect: () => void, deps: unknown[]) => {
    const slot = harness.next++, before = harness.slots[slot] as unknown[] | undefined;
    if (!before || deps.some((dep, index) => !Object.is(dep, before[index]))) harness.effects.push(effect);
    harness.slots[slot] = deps;
  },
}));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => harness.checked }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: harness.actorId, breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => harness.action }));

import { PlannedBatchForms } from "@/app/(app)/batches/[id]/planned-batch-forms";
import type { PrepForm } from "@/app/(app)/batches/[id]/prep-form";
import { RecordBrewDayForm, RecordBrewTimelineForm } from "@/app/(app)/batches/[id]/record-brew-day-form";
import { Button } from "@/components/ui/button";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { brewCorrectionModel, brewTurnModel, type BrewDayViewModel, type BrewMaterialSource, type BrewPlanIngredient, type BrewPull, type BrewRecordView } from "@/lib/mgr/brew-day-view";
import { brewIngredients, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";

const key = "mgr:brew-day:actor:brewery:batch";
const malt: BrewPlanIngredient = { id: "malt", material_id: "m", materialName: "Malt", unit: "lb", stage: "mash", per_bbl_qty: 50, purchaseUomFactor: 50 };
const hops: BrewPlanIngredient = { id: "hops", material_id: "h", materialName: "Hops", unit: "lb", stage: "boil", per_bbl_qty: 1 };
const stock = (material_id: string, lot: string): BrewMaterialSource =>
  ({ material_id, material_name: material_id, unit: "lb", location_id: "l", location_name: "Brewery", bin_id: "b", bin_name: "Stock", lot_id: lot, lot_code: lot, qty: 1000 });
const pull = (ingredient: string, lot: string, qty: number): BrewPull => ({ ...stock(ingredient === "malt" ? "m" : "h", lot), id: ingredient, recipe_ingredient_id: ingredient, qty });
/** The page as the server draws it for this plan, saved Prep and stock. */
function page({ lines = [malt, hops], pulls = [] as BrewPull[], sources = [stock("m", "one"), stock("m", "two"), stock("h", "one")] } = {}): BrewTimelineViewModel {
  return {
    title: "B-0012 · Pils", vesselId: "fv1", targets: {}, later: [], initialBbl: "10", brewedOn: "2026-12-26", process: {}, sources,
    startingGravity: { text: "", unit: "plato" },
    vessels: [{ id: "fv1", name: "FV1", kind: "fermenter", capacity_bbl: 20 }, { id: "fv2", name: "FV2", kind: "fermenter", capacity_bbl: 20 }],
    ingredients: brewIngredients({ ingredients: lines }, pulls, sources, 10),
  };
}
const planned = page();

type Forms = ReactElement<Parameters<typeof PrepForm>[0] & Parameters<typeof RecordBrewTimelineForm>[0]>;
type Screen = ReactElement<{ children: unknown[] }>;
/** Draw a component until its effects and state settle, as React does before the next click. */
function settle<T>(component: () => T): T {
  for (;;) {
    harness.next = 0; harness.changed = false; harness.effects = [];
    const drawn = component();
    harness.effects.forEach(effect => effect());
    if (!harness.changed) return drawn;
  }
}
const forms = (tab: "prep" | "brew-day", model: BrewTimelineViewModel) =>
  PlannedBatchForms({ tab, batchId: "batch", tabHrefs: { Prep: "/p", "Brew day": "/b" }, prep: model, brewDay: model }) as Forms;
const prep = (model = planned) => settle(() => forms("prep", model)).props;
type Notice = ReactElement<{ onStartOver?: () => void }>;
/** The notices on screen: one is hidden, not removed, while a request is out, so that it does not scroll into view again. */
const shown = (parts: unknown[]) => (parts.filter(Boolean) as ReactElement<{ hidden?: boolean; children?: Notice }>[])
  .flatMap(part => part.props.hidden ? [] : part.type === "div" ? [part.props.children!] : [part as Notice]);
/** The Brew day tab: the timeline's props, and the notices drawn above it. */
function draw(model = planned) {
  const screen = settle(() => RecordBrewTimelineForm(forms("brew-day", model).props)) as Screen;
  const [view] = screen.props.children.filter(child => (child as ReactElement)?.type === BrewTimelineView) as ReactElement<Required<Parameters<typeof BrewTimelineView>[0]>>[];
  const notices = shown(screen.props.children.filter(child => child !== view));
  return { ...view.props, startOver: notices[0]?.props.onStartOver, notice: renderToStaticMarkup(createElement("div", null, ...notices)) };
}
/** Open the page afresh, as a reload or a return from another page does. */
function load(model?: BrewTimelineViewModel) { harness.slots = []; return draw(model); }
/** Enter one change, and let the page keep it. */
function enter(patch: Partial<BrewTimelineViewModel>, model?: BrewTimelineViewModel) { draw(model).onChange(patch); return draw(model); }

const readings = { mashWaterGal: "180", targetMashPh: "5.3" };
/** Malt confirmed at three packs from the second lot, chosen among two; hops left as planned. */
const pulled = (model: BrewTimelineViewModel) => model.ingredients.map(row => row.key === "malt"
  ? { ...row, packs: "3", confirmed: true, source: { materialId: "m", locationId: "l", binId: "b", lotId: "two", lot: "two", bin: "Brewery / Stock" } } : row);
function enterAll() {
  load();
  enter({ process: readings });
  enter({ ingredients: pulled(planned), confirmEmpty: false });
  enter({ vesselId: "fv2" });
  enter({ initialBbl: "9.5" });
  enter({ brewedOn: "2026-12-24" });
}
let tab: Map<string, string>;

beforeEach(() => {
  tab = new Map();
  harness.slots = [];
  harness.actorId = "actor"; harness.checked = true;
  Object.assign(harness.action, { busy: false, blocked: false, pending: null, succeeded: null, setError: vi.fn(), run: vi.fn() });
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});

it("brings back readings, confirmations, amounts, vessel, barrels and date after the page is left, and says so", () => {
  enterAll();
  const { model, notice } = load();
  expect(model).toEqual({ ...planned, process: readings, ingredients: pulled(planned), confirmEmpty: false, vesselId: "fv2", initialBbl: "9.5", brewedOn: "2026-12-24" });
  expect(notice).toContain("Restored what you had entered");
  expect(notice).toContain("Start over");
});

it("restores a starting gravity with the unit it was typed in", () => {
  load();
  enter({ startingGravity: { text: "12.5", unit: "plato" } });
  expect(load({ ...planned, startingGravity: { text: "", unit: "sg" } }).model.startingGravity).toEqual({ text: "12.5", unit: "plato" });
});

it("uses the new unit after clearing gravity while keeping other entries", () => {
  load();
  enter({ startingGravity: { text: "12.5", unit: "plato" } });
  enter({ startingGravity: { text: "", unit: "plato" } });
  enter({ initialBbl: "9" });
  const startingGravity = { text: "", unit: "sg" } as const;
  expect(load({ ...planned, startingGravity }).model).toMatchObject({ initialBbl: "9", startingGravity });
});

it("keeps nothing and says nothing until something is entered, or once it is put back", () => {
  expect(load().notice).toBe("<div></div>");
  expect(tab.size).toBe(0);
  enter({ process: { targetMashPh: "5.3" } });
  enter({ ingredients: planned.ingredients.map(row => ({ ...row, confirmed: true })), confirmEmpty: false });
  expect(tab.size).toBe(1);
  enter({ process: { targetMashPh: "" } });
  enter({ ingredients: planned.ingredients.map(row => ({ ...row, confirmed: false })), confirmEmpty: false });
  expect(tab.size).toBe(0);
  expect(load().notice).toBe("<div></div>");
});

it.each([
  ["the recipe gained a line", page({ lines: [malt, hops, { ...hops, id: "late", stage: "whirlpool" }] })],
  ["the plan's amount changed", page({ lines: [{ ...malt, per_bbl_qty: 60 }, hops] })],
  ["Prep was saved", page({ pulls: [pull("malt", "one", 400), pull("hops", "one", 10)] })],
])("keeps the readings, takes the ingredient lines from the new plan and says so when %s", (_, now) => {
  enterAll();
  const { model, notice } = load(now);
  expect(model).toEqual({ ...now, process: readings, vesselId: "fv2", initialBbl: "9.5", brewedOn: "2026-12-24" });
  expect(notice).toContain("ingredient lines come from the new plan");
  // Said for as long as the page is open, not only until the next entry.
  expect(enter({ process: { ...readings, knockoutTempF: "66" } }, now).notice).toContain("ingredient lines come from the new plan");
});

it("still says the plan changed when the batch was opened on Prep first, even with only ingredients entered", () => {
  load();
  enter({ ingredients: pulled(planned), confirmEmpty: false });
  const now = page({ lines: [{ ...malt, per_bbl_qty: 60 }, hops] });
  harness.slots = [];
  prep(now);
  const { model, notice } = load(now);
  expect(model).toEqual(now);
  expect(notice).toContain("ingredient lines come from the new plan");
});

it("keeps confirmed lines when only the stock they could come from changed", () => {
  enterAll();
  const restocked = page({ sources: [...planned.sources!, stock("h", "two")] });
  expect(load(restocked).model.ingredients).toEqual(pulled(planned));
});

it("does not call the brewer's own Prep save a change, and keeps what is confirmed after it", () => {
  load();
  enter({ process: readings });
  prep().onSaved();
  const saved = page({ pulls: [pull("malt", "one", 400), pull("hops", "one", 10)] });
  expect(draw(saved).notice).toBe("<div></div>");
  enter({ ingredients: pulled(saved), confirmEmpty: false }, saved);
  const { model, notice } = load(saved);
  expect(model).toEqual({ ...saved, process: readings, ingredients: pulled(saved), confirmEmpty: false });
  expect(notice).toContain("Restored what you had entered");
});

it("keeps a reading entered while a Prep save was still on its way", () => {
  load();
  const { onSaved } = prep();
  enter({ process: readings });
  onSaved();
  draw();
  expect(load().model.process).toEqual(readings);
});

it("clears the kept entries once the brew is recorded, even if the page was left first, and not before", () => {
  enterAll();
  draw().onRecord();
  expect(harness.action.run).toHaveBeenCalledOnce();
  expect(tab.has(key)).toBe(true);
  load();
  harness.action.run.mock.calls[0][2]({});
  expect(tab.size).toBe(0);
});

it("offers neither Start over nor a second record until an unanswered request is settled and the page is fresh", () => {
  enterAll();
  Object.assign(harness.action, { pending: {}, blocked: true });
  const waiting = load();
  expect(waiting.disabled).toBe(true);
  expect(waiting.model.process).toEqual(readings);
  expect(waiting.notice).toContain("may have completed");
  expect(waiting.notice).not.toContain("Restored");
  // Retried or discarded: this page still shows the batch as planned until its refresh lands.
  Object.assign(harness.action, { pending: null, blocked: false });
  expect(draw().disabled).toBe(true);
  expect(draw().notice).toBe("<div></div>");
  // Not recorded after all: the refreshed page offers the restored entries again.
  const refreshed = draw(page());
  expect(refreshed.disabled).toBe(false);
  expect(refreshed.notice).toContain("Restored what you had entered");
});

it("drops leftover entries on a recorded batch's page, as after Retry saved request", () => {
  enterAll();
  expect(tab.has(key)).toBe(true);
  harness.slots = [];
  settle(() => RecordBrewDayForm({ batchId: "batch", model: { title: "B-0012 · Pils", recorded: true, vesselId: "fv2", vessels: [], initialBbl: "9.5", brewedOn: "2026-12-24" } }));
  expect(tab.size).toBe(0);
});

it("starts over from the page, and clears a refused record's message", () => {
  enterAll();
  load().startOver!();
  const { model, notice } = draw();
  expect(model).toEqual(planned);
  expect(notice).toBe("<div></div>");
  expect(harness.action.setError).toHaveBeenCalledWith(null);
  expect(tab.size).toBe(0);
});

it("says so when entries cannot be read or kept", () => {
  tab.set(key, "{");
  const unread = load();
  expect(unread.notice).toContain("could not be restored");
  expect(unread.model).toEqual(planned);
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem() {}, setItem() { throw new Error("full"); } });
  load();
  expect(enter({ process: readings }).notice).toContain("could not be kept in this tab");
});

const turnKey = "mgr:brew-turn:actor:brewery:batch";
const plan = { version: { batch_bbl: 10 }, ingredients: [malt, hops] };
const turn = (id: string, corrects_id: string | null = null): BrewRecordView => ({
  id, turn: 1, initial_bbl: 9.5, brewed_on: "2026-12-24", created_at: "2026-12-24T20:00:00Z", correction_reason: null, corrects_id, plan_snapshot: plan, process: { boilMinutes: 60 },
  additions: [{ id: "used", material_name: "Malt", unit: "lb", confirmed_qty: 475, stage: "mash", recipe_ingredient_id: "malt", lot_code: "one", location_name: "Brewery", bin_name: "Stock", source: { material_id: "m", location_id: "l", bin_id: "b", lot_id: "one" } }],
});
/** A batch with one turn recorded, as its page reads it. */
const recorded: BrewDayViewModel = {
  title: "B-0012 · Pils", recorded: true, vesselId: "fv2", vessels: planned.vessels, initialBbl: "9.5", brewedOn: "2026-12-24", today: "2026-12-26", plannedBbl: 19,
  sources: planned.sources, plan, records: [turn("one")],
};
/** The page of a recorded batch: the editor or history, its Cancel button, and the notices above it. */
function drawTurn(model = recorded, batchId = "batch") {
  const screen = settle(() => RecordBrewDayForm({ batchId, model })) as Screen;
  const parts = screen.props.children.filter(Boolean) as ReactElement<Record<string, unknown>>[];
  const view = (parts.find(part => part.type === BrewDayView) as ReactElement<Required<Parameters<typeof BrewDayView>[0]>>).props;
  const notices = shown(parts.filter(part => part.type !== BrewDayView && part.type !== Button));
  return { ...view, cancel: parts.find(part => part.type === Button)?.props.onClick as (() => void) | undefined,
    startOver: notices[0]?.props.onStartOver, notice: renderToStaticMarkup(createElement("div", null, ...notices)) };
}
function loadTurn(model?: BrewDayViewModel, batchId?: string) { harness.slots = []; return drawTurn(model, batchId); }
function enterTurn(patch: Partial<BrewDayViewModel>, model?: BrewDayViewModel) { drawTurn(model).onChange(patch); return drawTurn(model); }
/** The second turn, typed at the kettle: a chosen lot, a typed amount, readings, barrels and the day. */
const used = (model: BrewDayViewModel) => model.actuals!.map(row => row.key === "malt" ? { ...row, qty: "480", source: "m/l/b/two" } : row);
function enterSecondTurn() {
  loadTurn();
  enterTurn(brewTurnModel(recorded));
  enterTurn({ actuals: used(brewTurnModel(recorded)), confirmEmpty: false });
  enterTurn({ process: readings });
  enterTurn({ initialBbl: "9" });
  enterTurn({ brewedOn: "2026-12-25" });
}

it("reopens a half-entered brew turn after the page is left, says so, and Start over leaves an empty turn open", () => {
  enterSecondTurn();
  expect(tab.has(turnKey)).toBe(true);
  const view = loadTurn();
  expect(view.model).toEqual({ ...brewTurnModel(recorded), actuals: used(brewTurnModel(recorded)), process: readings, initialBbl: "9", brewedOn: "2026-12-25" });
  expect(view.notice).toContain("Restored what you had entered. Check it before you record.");
  view.startOver!();
  expect(drawTurn().model).toEqual(brewTurnModel(recorded));
  expect(drawTurn().notice).toBe("<div></div>");
  expect(harness.action.setError).toHaveBeenCalledWith(null);
  expect(tab.size).toBe(0);
});

it("reopens a half-entered correction on its own turn, with only the changed fields kept", () => {
  loadTurn();
  enterTurn(brewCorrectionModel(recorded, turn("one")));
  enterTurn({ correctionReason: "Malt counted twice" });
  const view = loadTurn();
  expect(view.model).toEqual({ ...brewCorrectionModel(recorded, turn("one")), correctionReason: "Malt counted twice" });
  expect(view.notice).toContain("Restored what you had entered");
});

it("keeps nothing when a turn is opened and left as it opened, or is cancelled", () => {
  loadTurn();
  enterTurn(brewTurnModel(recorded));
  expect(tab.size).toBe(0);
  expect(loadTurn().model.recorded).toBe(true);
  enterSecondTurn();
  drawTurn().cancel!();
  expect(drawTurn().model).toEqual(recorded);
  expect(tab.size).toBe(0);
  expect(loadTurn().notice).toBe("<div></div>");
});

it("never reopens a turn on another batch or for another person", () => {
  enterSecondTurn();
  expect(loadTurn(recorded, "other").model).toEqual(recorded);
  harness.actorId = "other";
  expect(loadTurn().model).toEqual(recorded);
});

it.each<[string, BrewDayViewModel]>([
  ["the turn was recorded, as after a save whose answer never came", { ...recorded, records: [turn("one"), turn("two")] }],
  ["the batch was completed", { ...recorded, completion: { on: "2026-12-26", writeOffBbl: null, packagedBbl: 9 } }],
  ["the beer left the tank", { ...recorded, vesselId: "" }],
])("drops a new turn, and says so, once %s", (_name, now) => {
  enterSecondTurn();
  const view = loadTurn(now);
  expect(view.model).toEqual(now);
  expect(view.notice).toContain("This batch changed since you entered this turn");
  expect(view.startOver).toBeUndefined();
  expect(tab.size).toBe(0);
});

it("drops a correction whose turn was corrected since, but keeps a new turn when an earlier one was corrected", () => {
  const now = { ...recorded, records: [turn("one"), turn("fixed", "one")] };
  loadTurn();
  enterTurn(brewCorrectionModel(recorded, turn("one")));
  enterTurn({ correctionReason: "Malt counted twice" });
  expect(loadTurn(now).model).toEqual(now);
  expect(drawTurn(now).notice).toContain("This batch changed since you entered this turn");
  enterSecondTurn();
  expect(loadTurn(now).model).toMatchObject({ addingTurn: true, initialBbl: "9", process: readings });
});

it("takes a new turn's ingredient lines from a changed plan, keeps the rest and says so", () => {
  enterSecondTurn();
  const now = { ...recorded, plan: { ...plan, ingredients: [{ ...malt, per_bbl_qty: 60 }, hops] } };
  const view = loadTurn(now);
  expect(view.model).toEqual({ ...brewTurnModel(now), process: readings, initialBbl: "9", brewedOn: "2026-12-25" });
  expect(view.notice).toContain("ingredient lines come from the new plan");
});

it("clears a kept turn once it is recorded, and not before", () => {
  enterSecondTurn();
  drawTurn().onRecord();
  expect(tab.has(turnKey)).toBe(true);
  harness.action.run.mock.calls[0][2]({});
  expect(tab.size).toBe(0);
});

it("locks a restored turn until its unanswered request is settled and the page is fresh", () => {
  enterSecondTurn();
  drawTurn().onRecord();
  Object.assign(harness.action, { pending: {}, blocked: true });
  const waiting = loadTurn();
  expect(waiting.disabled).toBe(true);
  expect(waiting.model).toMatchObject({ addingTurn: true, initialBbl: "9" });
  expect(waiting.notice).toContain("may have completed");
  expect(waiting.notice).not.toContain("Restored");
  // Discarded: this page may still lack the turn until its refresh lands.
  Object.assign(harness.action, { pending: null, blocked: false });
  expect(drawTurn().disabled).toBe(true);
  const refreshed = { ...recorded, vessels: [...recorded.vessels] };
  expect(drawTurn(refreshed).disabled).toBe(false);
  // Not recorded after all: the same entries send the same turn.
  drawTurn(refreshed).onRecord();
  expect(harness.action.run.mock.calls[1].slice(0, 2)).toEqual(harness.action.run.mock.calls[0].slice(0, 2));
});

it("says so when a turn cannot be read or kept", () => {
  tab.set(turnKey, "{");
  expect(loadTurn().notice).toContain("could not be restored");
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem() {}, setItem() { throw new Error("full"); } });
  loadTurn();
  enterTurn(brewTurnModel(recorded));
  expect(enterTurn({ process: readings }).notice).toContain("could not be kept in this tab");
  expect(drawTurn().model.process).toEqual(readings);
});

it("restores neither a turn nor a planned brew over a copy of the page that is not checked yet", () => {
  enterSecondTurn();
  tab.set(key, JSON.stringify({ entries: { initialBbl: "8" } }));
  harness.checked = false;
  expect(loadTurn().model).toEqual(recorded);
  expect(tab.has(turnKey)).toBe(true);
  tab.set(key, JSON.stringify({ entries: { initialBbl: "8" } }));
  expect(load().model.initialBbl).toBe("10");
  expect(tab.has(key)).toBe(true);
});

it("restores a line pulled from two sources, and entries kept before a line could have two (#2731)", () => {
  load();
  const [first, ...rest] = planned.ingredients;
  const two = [first, { ...first, key: "added", lineId: first.key, loose: "5" }, ...rest];
  enter({ ingredients: two });
  expect(load().model.ingredients).toEqual(two);
  // Kept without lineId: each row is its own line, as it was.
  enter({ ingredients: pulled(planned) });
  expect(tab.get(key)).not.toContain("lineId");
  expect(load().model.ingredients).toEqual(pulled(planned));
});

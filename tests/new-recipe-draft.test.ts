// tests/new-recipe-draft.test.ts — a recipe being created is kept in the tab like a saved recipe's
// changes (#2467): fields and sheet come back, Discard and creating it clear them, and New recipe cannot
// create it twice: a recipe whose sheet failed to save is kept under the recipe that now exists, and one
// whose create got no answer is finished with the same request.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

const harness = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => void)[], run: vi.fn(), push: vi.fn(), refresh: vi.fn(), setError: vi.fn(), busy: false, refreshing: false }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between renders of one editor; `slots = []` is a fresh visit to the page, whose earlier editor keeps its own.
  useState: (initial: unknown) => {
    const slot = harness.next++, slots = harness.slots;
    if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial;
    return [slots[slot], (value: unknown) => { slots[slot] = typeof value === "function" ? value(slots[slot]) : value; }];
  },
  useRef: (initial: unknown) => harness.slots[harness.next++] ??= { current: initial },
  // Runs after a render, on the first one and whenever a dependency changed.
  useEffect: (effect: () => void, deps: unknown[]) => {
    const slot = harness.next++, before = harness.slots[slot] as unknown[] | undefined;
    if (!before || deps.some((dep, index) => !Object.is(dep, before[index]))) harness.effects.push(effect);
    harness.slots[slot] = deps;
  },
  // `refreshing` is what React reports until the page a transition asked for is ready.
  useTransition: () => [harness.refreshing, (action: () => void) => action()],
}));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: harness.push, refresh: harness.refresh, replace: vi.fn() }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: harness.busy, error: null, run: harness.run, setError: harness.setError }) }));

import { RecipeEditor } from "@/app/(app)/recipes/[id]/recipe-version-form";
import { NewRecipeFieldsView, type NewRecipeValues } from "@/components/mgr/views/new-recipe";
import { RecipeView } from "@/components/mgr/views/recipe";
import { InView } from "@/components/mgr/draft-notice";
import type { FermentationScheduleSheet, IngredientSheet, MashScheduleSheet, WaterSheet } from "@/app/(app)/recipes/[id]/schedule-sheets";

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
type Props = Parameters<typeof RecipeEditor>[0];
const page: Props = { title: "New recipe", backHref: "/recipes", brands: [{ id: "b1", name: "Hazy IPA" }], materials: [], profiles: [], unit: "plato", costs: {}, measurements: [] };

function render(props: Props = page) {
  harness.next = 0;
  harness.effects = [];
  const drawn = RecipeEditor(props);
  const view = find(drawn, RecipeView)!.props as unknown as Parameters<typeof RecipeView>[0];
  const fields = find(view.parentForm, NewRecipeFieldsView)?.props as unknown as (Parameters<typeof NewRecipeFieldsView>[0] & { values: NewRecipeValues; onChange: (values: NewRecipeValues) => void }) | undefined;
  harness.effects.forEach(effect => effect());
  const ferment = (view.slots!.sheet!("fermentation", null) as ReactElement<Parameters<typeof FermentationScheduleSheet>[0]>).props;
  const mash = (view.slots!.sheet!("mash", null) as ReactElement<Parameters<typeof MashScheduleSheet>[0]>).props;
  const water = (view.slots!.sheet!("water", null) as ReactElement<Parameters<typeof WaterSheet>[0]>).props;
  const ingredient = (view.slots!.addIngredient!("mash", null) as ReactElement<Parameters<typeof IngredientSheet>[0]>).props;
  const numbers = (view.slots!.sheet!("numbers", null) as Node).props as { onChange: (key: string, value: string) => void; onOpenChange: (open: boolean) => void };
  return { fields, ferment, mash, water, ingredient, numbers, model: view.model, controls: view.controls!, notice: words(view.parentForm), staysPut: find(view.parentForm, InView)?.props.whileTyping, inert: find(drawn, "div")!.props.inert };
}
/** Open the page again in the same tab: new state, then what runs once it has loaded. */
function visit(props?: Props) {
  harness.slots = [];
  render(props);
  return render(props);
}
const primary = { name: "Primary", kind: "primary", tempF: 66, days: 7 };
const typed: NewRecipeValues = { name: "Harvest ale", brandId: "", note: "Wet hops", baseId: "" };
const kept = () => [...tab.keys()];
let tab: Map<string, string>;

beforeEach(() => {
  tab = new Map();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => { tab.set(key, value); }, removeItem: (key: string) => { tab.delete(key); } });
  harness.run.mockReset(); harness.push.mockReset(); harness.refresh.mockReset(); harness.setError.mockReset(); harness.busy = false; harness.refreshing = false;
});
afterEach(() => { vi.unstubAllGlobals(); });

it.each(["", "1e1"])("keeps the water basis through %j, closing, reloading and typing a new size", invalid => {
  const props: Props = { ...page, recipeId: "pale", initial: {
    batchBbl: "15", numbers: { preBoil: "17", boilMin: "", whirlpoolMin: "", whirlpoolTemp: "", whirlpoolRest: "", knockoutTemp: "", efficiency: "75", attenuation: "78" },
    notes: "", lines: [], mashSchedule: [], fermentationSchedule: [], water: {
      mashGal: "400", spargeGal: "250", targetMashPh: "", targetProfileId: "", sourceProfileId: "",
      additions: [{ materialId: "gypsum", qty: 120, stage: "mash", unit: "g" }],
    },
  } };
  const sheet = () => render(props).numbers;
  visit(props).numbers.onChange("batchBbl", invalid);
  sheet().onOpenChange(false);
  visit(props).numbers.onOpenChange(true);
  for (const value of ["", "3", "30"]) sheet().onChange("batchBbl", value);
  expect(render(props).model).toMatchObject({ preBoil: "34", water: { mashGal: "800", spargeGal: "500", additions: [{ qty: 240 }] } });
  sheet().onOpenChange(false);
  sheet().onOpenChange(true);
  sheet().onChange("batchBbl", "");
  expect(render(props).model.water?.mashGal).toBe("800");
  sheet().onChange("batchBbl", "7");
  sheet().onOpenChange(false);
  sheet().onOpenChange(true);
  sheet().onChange("batchBbl", "15");
  expect(render(props).model).toMatchObject({ preBoil: "17", water: { mashGal: "400", spargeGal: "250", additions: [{ qty: 120 }] } });
  expect(kept()).toEqual([]);
  sheet().onChange("preBoil", "18");
  sheet().onChange("batchBbl", "30");
  expect(render(props).model.preBoil).toBe("36");
});

it("does not multiply existing totals while the first size is being typed", () => {
  visit().numbers.onChange("preBoil", "17");
  for (const value of ["1", "15"]) render().numbers.onChange("batchBbl", value);
  expect(render().model.preBoil).toBe("17");
  render().numbers.onOpenChange(false);
  render().numbers.onChange("batchBbl", "30");
  expect(render().model.preBoil).toBe("34");
});

it("edits one optional batch size from the new recipe fields and Recipe numbers", () => {
  visit().fields!.onBatchBblChange!("30");
  expect(render().fields!.batchBbl).toBe("30");
  expect(render().model.batchBbl).toBe("30");
  render().numbers.onChange("batchBbl", "15");
  expect(render().fields!.batchBbl).toBe("15");
  render().fields!.onBatchBblChange!("");
  expect(render().fields!.batchBbl).toBe("");
  expect(render().controls.blockedReason).not.toContain("batch size");
});

it("settles an inline first size on blur before scaling later edits", () => {
  visit().numbers.onChange("preBoil", "17");
  for (const value of ["1", "15"]) render().fields!.onBatchBblChange!(value);
  expect(render().model.preBoil).toBe("17");
  render().fields!.onBatchBblBlur?.();
  render().fields!.onBatchBblChange!("30");
  expect(render().model.preBoil).toBe("34");
});

it("does not restore discarded recipe contents when another inline size is typed", () => {
  visit().ferment.onChange([primary]);
  render().numbers.onChange("preBoil", "17");
  render().fields!.onBatchBblChange!("15");
  render().controls.onDiscard!();
  render().fields!.onBatchBblChange!("30");
  expect(render().model).toMatchObject({ batchBbl: "30", preBoil: "", fermentationSchedule: [] });
  expect(visit().model).toMatchObject({ batchBbl: "30", preBoil: "", fermentationSchedule: [] });
});

it("restores the fields and the sheet of a new recipe, and says so", () => {
  visit().fields!.onChange(typed);
  render().ferment.onChange([primary]);
  const again = visit();
  expect(again.fields!.values).toEqual(typed);
  expect(again.ferment.stages).toEqual([primary]);
  expect(again.notice).toContain("Restored your unsaved changes");
});

it("keeps nothing for an untouched page, which offers no Discard", () => {
  const { controls, notice } = visit();
  expect(kept()).toEqual([]);
  expect(controls.onDiscard).toBeUndefined();
  expect(notice).not.toContain("Restored");
});

it("Discard clears the kept recipe, so the page starts blank", () => {
  visit().fields!.onChange(typed);
  render().controls.onDiscard!();
  expect(kept()).toEqual([]);
  expect(render().fields!.values.name).toBe("");
  expect(visit().fields!.values.name).toBe("");
});

it("clears the kept recipe once it is created", async () => {
  visit().fields!.onChange(typed);
  harness.run.mockImplementation(async (name: string, _input: unknown, done: (data: unknown) => void) => { done(name === "create_recipe" ? { id: "r1" } : {}); return true; });
  render().controls.onSubmit();
  await vi.waitFor(() => expect(harness.push).toHaveBeenCalledWith("/recipes/r1"));
  expect(kept()).toEqual([]);
});

it("moves the sheet to the created recipe when only the sheet fails to save", async () => {
  visit().fields!.onChange(typed);
  render().ferment.onChange([primary]);
  harness.run.mockImplementation(async (name: string, _input: unknown, done: (data: unknown) => void) => { if (name === "create_recipe") done({ id: "r1" }); return name === "create_recipe"; });
  render().controls.onSubmit();
  await vi.waitFor(() => expect(harness.run).toHaveBeenCalledTimes(2));
  // New recipe is blank again, so it cannot create the same recipe twice.
  expect(visit().fields!.values.name).toBe("");
  const created = visit({ ...page, title: "Harvest ale", recipeId: "r1" });
  expect(created.ferment.stages).toEqual([primary]);
  expect(created.notice).toContain("Restored your unsaved changes");
});

type Options = { requestId?: string; onSent?: (id: string) => void; onFailure?: (failure: { kind: "definitive" | "unknown"; code?: string }) => void };
/** create_recipe goes out as `req-1` and ends as `kind`, with the refusal's `code`. */
function createFails(kind: "definitive" | "unknown", code?: string) {
  harness.run.mockImplementation(async (_name: string, _input: unknown, _done: unknown, options: Options) => { options.onSent!(options.requestId ?? "req-1"); options.onFailure!({ kind, code }); return false; });
}

it("finishes a recipe whose create got no answer with the same request, so there is never a second one", async () => {
  visit().fields!.onChange(typed);
  render().ferment.onChange([primary]);
  createFails("unknown");
  render().controls.onSubmit();
  expect(harness.run.mock.calls[0][3].requestId).toBeUndefined();
  // Retry saved request reloads the page: the recipe exists by then, but nothing here has its id.
  const again = visit();
  expect(again.fields!.values).toEqual(typed);
  expect(again.fields!.busy).toBe(true);
  expect(again.notice).toContain("no answer came back");
  expect(again.notice).not.toContain("Restored");
  harness.run.mockReset();
  harness.run.mockImplementation(async (name: string, _input: unknown, done: (data: unknown) => void) => { done(name === "create_recipe" ? { id: "r1" } : {}); return true; });
  again.controls.onSubmit();
  await vi.waitFor(() => expect(harness.push).toHaveBeenCalledWith("/recipes/r1"));
  expect(harness.run.mock.calls[0]).toMatchObject(["create_recipe", { name: "Harvest ale" }, expect.any(Function), { requestId: "req-1" }]);
  expect(harness.run.mock.calls[1][1]).toMatchObject({ recipeId: "r1", fermentationSchedule: [primary] });
  expect(kept()).toEqual([]);
});

it.each([["rate_limited", true], ["admission_unavailable", true], ["duplicate", false]])("after an unanswered create, a resend refused as %s keeps its request: %s", (code, keeps) => {
  visit().fields!.onChange(typed);
  createFails("unknown");
  render().controls.onSubmit();
  createFails("definitive", code);
  render().controls.onSubmit();
  expect(visit().fields!.busy).toBe(keeps);
  render().controls.onSubmit();
  expect(harness.run.mock.calls[2][3].requestId).toBe(keeps ? "req-1" : undefined);
});

it("unlocks the fields when the create is refused, and sends the corrected recipe as a new request", () => {
  visit().fields!.onChange(typed);
  createFails("definitive");
  render().controls.onSubmit();
  const refused = render();
  expect(refused.fields!.busy).toBe(false);
  expect(refused.notice).not.toContain("no answer came back");
  refused.fields!.onChange({ ...typed, name: "Harvest ale 2" });
  render().controls.onSubmit();
  expect(harness.run.mock.calls[1][3].requestId).toBeUndefined();
});

it.each([
  ["refused", { kind: "definitive" as const }],
  ["created", undefined],
])("keeps an edit made after leaving and coming back while the recipe is being sent, when it is then %s", async (_answer, failure) => {
  const conditioning = { name: "Conditioning", kind: "conditioning", tempF: 50, days: 5 };
  visit().fields!.onChange(typed);
  render().ferment.onChange([primary]);
  let answer = () => {};
  harness.run.mockImplementationOnce((_name: string, _input: unknown, done: (data: unknown) => void, options: Options) => new Promise(resolve => {
    options.onSent!("req-1");
    answer = () => { if (failure) options.onFailure!(failure); else done({ id: "r1" }); resolve(!failure); };
  }));
  harness.run.mockResolvedValue(false);
  render().controls.onSubmit();
  visit().ferment.onChange([primary, conditioning]);
  answer();
  if (failure) { expect(visit().ferment.stages).toEqual([primary, conditioning]); return; }
  await vi.waitFor(() => expect(harness.run).toHaveBeenCalledTimes(2));
  expect(harness.run.mock.calls[1][1]).toMatchObject({ recipeId: "r1", fermentationSchedule: [primary, conditioning] });
  expect(visit({ ...page, title: "Harvest ale", recipeId: "r1" }).ferment.stages).toEqual([primary, conditioning]);
});

const savedPage: Props = { ...page, recipeId: "pale", baseVersionId: "v1", initial: {
  batchBbl: "15",
  numbers: { preBoil: "17", boilMin: "60", whirlpoolMin: "", whirlpoolTemp: "", whirlpoolRest: "", knockoutTemp: "", efficiency: "75", attenuation: "78" },
  notes: "", lines: [{ materialId: "malt", perBblQty: "60", stage: "mash", timingMinutes: "" }],
  mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
  fermentationSchedule: [primary],
  water: { mashGal: "400", spargeGal: "250", targetMashPh: "", targetProfileId: "", sourceProfileId: "",
    additions: [{ materialId: "gypsum", qty: 120, unit: "g", stage: "mash" }, { materialId: "chloride", qty: 80, unit: "g", stage: "sparge" }],
  },
} };
const refreshed = (props = savedPage): Props => ({ ...props, initial: structuredClone(props.initial) });
const newer = (): Props => ({ ...savedPage, baseVersionId: "v2", initial: {
  ...structuredClone(savedPage.initial!),
  lines: [{ materialId: "replacement", perBblQty: "45", stage: "mash", timingMinutes: "" }],
  mashSchedule: [{ name: "New rest", kind: "infusion", tempF: 154, minutes: 45 }],
  fermentationSchedule: [{ ...primary, name: "New primary" }],
  water: { ...savedPage.initial!.water, additions: [{ materialId: "new-salt", qty: 25, unit: "g", stage: "kettle" }] },
} });

it("keeps in-memory edits on refresh when storage cannot write, even after another save", () => {
  visit(savedPage).controls.setNote!("Local changes");
  tab.clear();
  vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
  render(savedPage).controls.setNote!("Unstored changes");
  render(refreshed());
  expect(render(refreshed()).model.notes).toBe("Unstored changes");
  const next = newer();
  render(next);
  const returned = render(next);
  expect(returned.model.notes).toBe("Unstored changes");
  expect(returned.notice).toContain("The recipe has been saved again");
  expect(harness.setError).toHaveBeenCalledWith(expect.stringContaining("could not be kept"));
});

it("keeps Use this again on screen when its storage write fails and ?from is dropped", () => {
  vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
  visit({ ...savedPage, loaded: { draft: { ...savedPage.initial!, notes: "Earlier copy" }, notice: "Loaded copy 1" } });
  render(refreshed());
  const returned = render(refreshed());
  expect(returned.model.notes).toBe("Earlier copy");
  expect(returned.notice.trim()).toBe("Loaded copy 1");
});

it("can load an earlier copy into an already-mounted editor and keep it after ?from is dropped", () => {
  visit(savedPage).controls.setNote!("Previous local change");
  const loaded = { ...savedPage, loaded: { draft: { ...savedPage.initial!, notes: "Earlier copy" }, notice: "Loaded copy 1" } };
  render(loaded);
  expect(render(loaded).model.notes).toBe("Earlier copy");
  render(refreshed());
  expect(render(refreshed()).model.notes).toBe("Earlier copy");
});

it("does not claim to restore a still-mounted draft on an ordinary refresh", () => {
  visit(savedPage).controls.setNote!("Local changes");
  render(refreshed());
  expect(render(refreshed()).notice).toBe("");
  const next = newer();
  render(next);
  expect(render(next).notice).toContain("The recipe has been saved again");
});

it("scrolls to a notice the editor opens with, but not to one that a refresh brings while someone types", () => {
  visit(savedPage).controls.setNote!("Local changes");
  expect(visit(savedPage)).toMatchObject({ notice: expect.stringContaining("Restored your unsaved changes"), staysPut: false });
  expect(visit(newer()).staysPut).toBe(false);
  tab.clear();
  visit(savedPage).controls.setNote!("Local changes");
  const next = newer();
  render(next);
  const returned = render(next);
  expect(returned.notice).toContain("The recipe has been saved again");
  expect(returned.staysPut).toBe(true);
  // Use this again is pressed, not typed, so its notice is shown.
  const loaded = { ...next, loaded: { draft: { ...savedPage.initial!, notes: "Earlier copy" }, notice: "Loaded copy 1" } };
  render(loaded);
  expect(render(loaded).staysPut).toBe(false);
});

it.each(["water", "mash", "ferment", "ingredient"] as const)("keeps the original lists under an open %s sheet when another save replaces them", sheet => {
  const opened = visit(savedPage);
  opened[sheet].onOpenChange?.(true);
  expect(kept()).toEqual([]);
  const next = newer();
  render(next);
  const returned = render(next);
  expect(returned.water.water.additions).toEqual(savedPage.initial!.water.additions);
  expect(returned.mash.steps).toEqual(savedPage.initial!.mashSchedule);
  expect(returned.ferment.stages).toEqual(savedPage.initial!.fermentationSchedule);
  expect(returned.model.ingredients?.[0].key).toBe("0-malt");
  expect(returned.notice).toContain("The recipe has been saved again");
  const additions = returned.water.water.additions.map((addition, index) => index === 1 ? { ...addition, qty: 99 } : addition);
  returned.water.onChange({ ...returned.water.water, additions });
  expect(render(next).water.water.additions).toEqual([{ ...savedPage.initial!.water.additions[0] }, { ...savedPage.initial!.water.additions[1], qty: 99 }]);
});

it("adopts a remote copy when clean and clears a previous resize basis", () => {
  visit(savedPage).numbers.onChange("batchBbl", "30");
  render(savedPage).numbers.onChange("batchBbl", "15");
  expect(kept()).toEqual([]);
  const next = newer();
  render(next);
  expect(render(next).controls.dirty).toBe(false);
  render(next).numbers.onChange("batchBbl", "30");
  expect(render(next).model.ingredients?.[0]).toMatchObject({ key: "0-replacement" });
});

it("adopts its own successful save without restoring a stale draft or leaving the save bar up", async () => {
  visit(savedPage).controls.setNote!("Saved here");
  harness.run.mockImplementation(async (_name: string, _input: unknown, done: (data: unknown) => void) => { done({}); return true; });
  render(savedPage).controls.onSubmit();
  await vi.waitFor(() => expect(kept()).toEqual([]));
  const saved: Props = { ...savedPage, baseVersionId: "v2", initial: { ...savedPage.initial!, notes: "Saved here" } };
  render(saved);
  const returned = render(saved);
  expect(returned.model.notes).toBe("Saved here");
  expect(returned.controls.dirty).toBe(false);
  expect(returned.notice).toBe("");
});

it("holds the sheet still and offers no Discard while the recipe is being sent", () => {
  visit().fields!.onChange(typed);
  expect(render().inert).toBe(false);
  harness.busy = true;
  const sending = render();
  expect(sending.inert).toBe(true);
  expect(sending.controls.onDiscard).toBeUndefined();
});

const saved: Props = { ...page, title: "Pale", recipeId: "pale", baseVersionId: "copy-1", baseVersion: 1, initial: {
  batchBbl: "15", numbers: { preBoil: "17", boilMin: "", whirlpoolMin: "", whirlpoolTemp: "", whirlpoolRest: "", knockoutTemp: "", efficiency: "75", attenuation: "78" },
  notes: "", lines: [], mashSchedule: [], fermentationSchedule: [], water: { mashGal: "", spargeGal: "", targetMashPh: "", targetProfileId: "", sourceProfileId: "", additions: [] },
} };

// #2773: an edit made between Save changes and the saved copy arriving was lost, and a second press saved a second copy.
it("holds a saved recipe still, busy and with no Discard, from Save changes until the saved copy is on the page", () => {
  visit(saved).ferment.onChange([primary]);
  expect(render(saved)).toMatchObject({ inert: false, controls: { busy: false, onDiscard: expect.any(Function) } });
  harness.run.mockImplementation(async (_name: string, _input: unknown, done: (data: unknown) => void) => { done({}); return true; });
  render(saved).controls.onSubmit();
  // One refresh, asked for by the editor so React can say when it is done.
  expect(harness.run.mock.calls[0]).toMatchObject(["create_recipe_version", { recipeId: "pale", expectedVersion: 1 }, expect.any(Function), { refresh: false }]);
  expect(harness.refresh).toHaveBeenCalledTimes(1);
  for (const wait of ["busy", "refreshing"] as const) {
    harness[wait] = true;
    const held = render(saved);
    expect(held).toMatchObject({ inert: true, controls: { busy: true } });
    expect(held.controls.onDiscard).toBeUndefined();
    harness[wait] = false;
  }
});

function versionRefused(code: string) {
  harness.run.mockImplementation(async (_name: string, _input: unknown, _done: unknown, options: Options) => { options.onFailure!({ kind: "definitive", code }); return false; });
}

// #2771: the second of two brewers used to save the sheet as they opened it, over the first one's change.
it("a save refused because the recipe was saved again loads the newer copy, with the change kept and a notice", () => {
  visit(saved).ferment.onChange([primary]);
  versionRefused("conflict");
  render(saved).controls.onSubmit();
  expect(harness.refresh).toHaveBeenCalledTimes(1);
  const newer: Props = { ...saved, baseVersionId: "copy-2", baseVersion: 2 };
  const again = visit(newer);
  expect(again.ferment.stages).toEqual([primary]);
  expect(again.notice).toContain("The recipe has been saved again since you made them.");
  again.controls.onSubmit();
  expect(harness.run.mock.calls[1][1]).toMatchObject({ expectedVersion: 2, fermentationSchedule: [primary] });
});

it("stays on the page when the save is refused for another reason, or when the tab could not keep the change", () => {
  visit(saved).ferment.onChange([primary]);
  versionRefused("domain_error");
  render(saved).controls.onSubmit();
  expect(harness.refresh).not.toHaveBeenCalled();
  tab.clear();
  versionRefused("conflict");
  render(saved).controls.onSubmit();
  expect(harness.refresh).not.toHaveBeenCalled();
  expect(render(saved)).toMatchObject({ inert: false, ferment: { stages: [primary] } });
});

it("Refresh from Materials on an older copy loads the newer one, since it has nothing unsaved to keep", () => {
  visit(saved);
  versionRefused("conflict");
  render(saved).controls.onSubmit();
  expect(harness.refresh).toHaveBeenCalledTimes(1);
});

it("opens a recipe whose sheet turns out to be saved already, instead of saving a second copy", async () => {
  visit().fields!.onChange(typed);
  render().ferment.onChange([primary]);
  harness.run.mockImplementation(async (name: string, _input: unknown, done: (data: unknown) => void, options: Options) => {
    if (name === "create_recipe") { done({ id: "r1" }); return true; }
    options.onFailure!({ kind: "definitive", code: "conflict" });
    return false;
  });
  render().controls.onSubmit();
  await vi.waitFor(() => expect(harness.push).toHaveBeenCalledWith("/recipes/r1"));
  expect(harness.run.mock.calls[1][1]).toMatchObject({ recipeId: "r1", expectedVersion: 0 });
});

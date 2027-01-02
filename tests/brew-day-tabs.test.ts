// What a brewer typed on a planned batch's Prep or Brew day tab is still there after a look at the other tab.
// React keeps state only while the same component stays at the same place, so the page must draw both tabs
// with one component, and that component must hold what was typed.
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type * as ContextModule from "@/lib/commands/context";
import type * as RegistryModule from "@/lib/commands/registry";

// Retained state slots stand in for React keeping a mounted component's state; no DOM or database is needed.
const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[] }));
vi.mock("react", async original => ({ ...await original<typeof React>(), useState: (initial: unknown) => {
  const index = hooks.cursor++;
  if (!(index in hooks.values)) hooks.values[index] = initial;
  return [hooks.values[index], (next: unknown) => { hooks.values[index] = typeof next === "function" ? next(hooks.values[index]) : next; }];
}, useEffect: () => {} }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
const id = "11111111-1111-4111-8111-111111111111";
const answers = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "America/New_York" }) }));
vi.mock("@/lib/commands/context", async original => ({ ...await original<typeof ContextModule>(), buildContext: async () => ({ roles: ["brewer"] }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: async (name: string) => answers[name] ?? [] }));
vi.mock("@/lib/commands/registry", async original => ({ ...await original<typeof RegistryModule>(), breweryToday: async () => "2026-12-24" }));

const run = vi.hoisted(() => vi.fn());
vi.mock("@/components/mgr/kept-entries", async original => ({ ...await original<object>(), useKeptChecked: () => true }));
vi.mock("next/navigation", async original => ({ ...await original<object>(), useRouter: () => ({ push() {} }) }));
vi.mock("@/lib/commands/use-command-form", async original => ({ ...await original<object>(), useCommandAction: () => ({ busy: false, blocked: false, pending: null, succeeded: null, error: null, run }) }));

import BatchPage from "@/app/(app)/batches/[id]/page";
import { PlannedBatchForms } from "@/app/(app)/batches/[id]/planned-batch-forms";
import { PrepForm } from "@/app/(app)/batches/[id]/prep-form";
import { RecordBrewTimelineForm } from "@/app/(app)/batches/[id]/record-brew-day-form";
import type { BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";

beforeEach(() => {
  hooks.values = [];
  answers.list_vessels = ["fv1", "fv2"].map(tank => ({ id: tank, name: tank.toUpperCase(), kind: "fermenter", capacity_bbl: 20 }));
  answers.get_brew_day = {
    batch: { id, batch_no: 12, brand_name: "Pils", intended_brand_id: null, recipe_version_id: null, planned_on: "2026-12-24", planned_bbl: 10, brewed_on: null, closed_at: null, cancelled_at: null, note: null },
    occupancy: null, startedFrom: null, writeOffBbl: null, packagedBbl: null, packagingBrandIds: [], lossHistory: null,
  };
  answers.get_brew_day_plan = { batch: { planned_vessel_id: "fv1" }, plan: { version: null, materials: [], ingredients: [] }, sources: [], pulls: [] };
  answers.get_brew_record = { records: [] };
});

const openTab = async (tab: string) => await BatchPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ tab }) }) as ReactElement<{ children: ReactElement }>;

it("draws both tabs of a planned batch with one component, so a tab switch keeps its state", async () => {
  const [prep, brewDay] = [await openTab("prep"), await openTab("brew-day")];
  expect(prep.type).toBe(brewDay.type);
  expect(prep.props.children.type).toBe(brewDay.props.children.type);
});

it("marks a fixed salt dose when the recipe has no batch size", async () => {
  answers.get_brew_day_plan = { batch: { planned_vessel_id: null }, sources: [], pulls: [], plan: {
    version: { batch_bbl: null }, waterAdditions: [{ id: "salt", material_id: "gyp", materialName: "Gypsum", qty: 120, unit: "g", baseUnit: "g", stage: "mash" }],
  } };
  const markup = html(await openTab("brew-day"));
  expect(markup).toContain("not scaled");
  expect(markup).toContain("120 g");
});

const saved: BrewTimelineViewModel = {
  startingGravity: { text: "", unit: "plato" },
  title: "B-0012", planned: "10 bbl · Dec 15, 2026", vesselId: "fv1", targets: {}, later: [], initialBbl: "10", brewedOn: "2026-12-24", process: {},
  vessels: [{ id: "fv1", name: "FV1", kind: "fermenter", capacity_bbl: 20 }, { id: "fv2", name: "FV2", kind: "fermenter", capacity_bbl: 20 }],
  ingredients: [{ key: "malt", name: "Malt", materialId: "m", stage: "mash", plan: 10, unit: "lb", packSize: 1, packs: "9", loose: "0",
    source: { materialId: "m", locationId: "l", binId: "b", lotId: null, lot: null, bin: "Brewery / Stock" } }],
};
/** The mounted forms drawn on this tab: what the page passes now, over the state kept from earlier draws. */
function draw(tab: "prep" | "brew-day", model = saved) {
  hooks.cursor = 0;
  return PlannedBatchForms({ tab, batchId: id, tabHrefs: { Prep: "/p", "Brew day": "/b" }, prep: model, brewDay: model }) as ReactElement<Parameters<typeof PrepForm>[0] & Parameters<typeof RecordBrewTimelineForm>[0]>;
}
const typedPulls = saved.ingredients.map(row => ({ ...row, packs: "3" }));
/** Rendered markup; the drawn form's own state starts after PlannedBatchForms' three. */
const html = (node: ReactNode) => { hooks.values = hooks.values.slice(0, 3); hooks.cursor = 3; return renderToStaticMarkup(createElement("div", null, node)); };

it("keeps the Brew day values and Prep pulls typed before a look at the other tab", () => {
  draw("brew-day").props.onChange({ process: { knockoutTempF: "71" }, initialBbl: "8.5" });
  draw("prep").props.onChange({ vesselId: "fv2", ingredients: typedPulls });
  expect(draw("brew-day").type).toBe(RecordBrewTimelineForm);
  expect(draw("brew-day").props.model).toEqual({ ...saved, process: { knockoutTempF: "71" }, initialBbl: "8.5" });
  expect(draw("prep").type).toBe(PrepForm);
  expect(draw("prep").props.model).toEqual({ ...saved, vesselId: "fv2", ingredients: typedPulls });
});

it("starts Brew day's ingredients and vessel from a Prep save, and keeps its readings", () => {
  draw("brew-day").props.onChange({ process: { knockoutTempF: "71" }, vesselId: "fv2", ingredients: [], confirmEmpty: true, ingredientsPending: true });
  draw("prep").props.onSaved();
  expect(draw("brew-day").props.model).toEqual({ ...saved, process: { knockoutTempF: "71" } });
});

it("keeps Brew day readings typed while a Prep save was still on its way", () => {
  const { onSaved } = draw("prep").props;
  draw("brew-day").props.onChange({ process: { knockoutTempF: "71" } });
  onSaved();
  expect(draw("brew-day").props.model.process).toEqual({ knockoutTempF: "71" });
});

it("shows the page's pulls on Prep after a save, so a later save by someone else is not hidden", () => {
  draw("prep").props.onChange({ ingredients: typedPulls });
  draw("prep").props.onSaved();
  const theirs = { ...saved, ingredients: saved.ingredients.map(row => ({ ...row, packs: "5" })) };
  expect(draw("prep", theirs).props.model).toEqual(theirs);
});

it("keeps Prep amounts typed after the save that is answering was sent", () => {
  draw("prep").props.onChange({ vesselId: "fv2" });
  const { onSaved } = draw("prep").props;
  draw("prep").props.onChange({ ingredients: typedPulls });
  onSaved();
  expect(draw("prep").props.model.ingredients).toEqual(typedPulls);
});

it("shows a rescheduled date without losing typed pulls or readings", () => {
  draw("brew-day").props.onChange({ process: { knockoutTempF: "71" }, initialBbl: "8.5", vesselId: "fv2" });
  draw("prep").props.onChange({ ingredients: typedPulls });
  const rescheduled = { ...saved, planned: "10 bbl · Dec 22, 2026" };
  const brewDay = html(draw("brew-day", rescheduled));
  expect(brewDay).toContain("Dec 22, 2026");
  expect(brewDay).not.toContain("Dec 15, 2026");
  expect(brewDay).toContain('value="8.5"');
  expect(brewDay).toContain('value="71"');
  expect(brewDay.match(/<button\b[^>]*aria-label="Vessel"[^>]*>[\s\S]*?<\/button>/)?.[0]).toContain("FV2");
  const prep = html(draw("prep", rescheduled));
  expect(prep).toContain("Dec 22, 2026");
  expect(prep).toContain('value="3"');
  expect(prep).not.toContain('value="9"');
});

it("starts Prep's lines from new planned barrels, says so, and keeps the typed vessel", () => {
  const doubled = { ...saved, planned: "20 bbl · Dec 15, 2026", ingredients: saved.ingredients.map(row => ({ ...row, plan: 20, packs: "20" })) };
  draw("prep").props.onChange({ vesselId: "fv2", ingredients: typedPulls });
  draw("prep", doubled); // React draws again at once when a draw sets state.
  expect(draw("prep", doubled).props.model).toEqual({ ...doubled, vesselId: "fv2" });
  expect(draw("prep", doubled).props.notice).toContain("The plan, recipe or Prep changed");
  // Lines typed against the new plan stay, and a save ends the notice.
  draw("prep", doubled).props.onChange({ ingredients: typedPulls });
  expect(draw("prep", doubled).props.model.ingredients).toEqual(typedPulls);
  draw("prep", doubled).props.onSaved();
  expect(draw("prep", doubled).props.notice).toBeNull();
});

it("says nothing on Prep when no lines were typed before the plan changed", () => {
  const doubled = { ...saved, ingredients: saved.ingredients.map(row => ({ ...row, plan: 20 })) };
  draw("prep").props.onChange({ vesselId: "fv2" });
  draw("prep", doubled);
  expect(draw("prep", doubled).props.model).toEqual({ ...doubled, vesselId: "fv2" });
  expect(draw("prep", doubled).props.notice).toBeNull();
});

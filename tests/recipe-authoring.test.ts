// Recipe authoring defaults preserve brewer choices, timing units and repeated entry (#2494).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

const state = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, save: vi.fn(), options: undefined as unknown }));
vi.mock("react", async original => ({
  ...await original<typeof ReactModule>(),
  useId: () => "ingredient",
  useState: (initial: unknown) => {
    const index = state.next++;
    if (!(index in state.slots)) state.slots[index] = typeof initial === "function" ? initial() : initial;
    return [state.slots[index], (value: unknown) => { state.slots[index] = typeof value === "function" ? value(state.slots[index]) : value; }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {} }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (_name: string, options: unknown) => { state.options = options; return { open: true, setOpen() {}, error: null, submitting: false, submit() {} }; },
  useCommandAction: () => ({ busy: false, error: null, run: vi.fn() }),
}));

import { IngredientSheet } from "@/app/(app)/recipes/[id]/schedule-sheets";
import { IngredientView } from "@/components/mgr/views/ingredient";
import { MashStepView } from "@/components/mgr/views/mash-schedule";
import { FermentationStageView } from "@/components/mgr/views/fermentation-schedule";
import { ScheduleBatchView } from "@/components/mgr/views/schedule-batch";
import { NewBatchForm } from "@/app/(app)/batches/new-batch-form";
import { fromIngredientFields, mashStepReason, stageReason, toMashStepFields, toStageFields, type IngredientFields } from "@/lib/mgr/recipe-process-view";

type Node = ReactElement<Record<string, unknown> & { children?: unknown }>;
function find(node: unknown, matches: (node: Node) => boolean): Node | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, matches)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as Node;
  return matches(element) ? element : find(element.props.children, matches);
}
function draw<T>(render: () => T): T { state.next = 0; return render(); }
beforeEach(() => { state.slots = []; state.next = 0; state.save.mockReset(); vi.stubGlobal("requestAnimationFrame", vi.fn()); });
afterEach(() => { vi.unstubAllGlobals(); });
const materials = [
  { id: "malt", name: "Malt", category: "malt", unit: "lb" },
  { id: "hop", name: "Hop", category: "hop", unit: "lb" },
  { id: "yeast", name: "Yeast", category: "yeast", unit: "g" },
  { id: "sugar", name: "Sugar", category: "adjunct", unit: "lb" },
];
function ingredient(props: Partial<Parameters<typeof IngredientSheet>[0]> = {}) {
  const tree = draw(() => IngredientSheet({ materials, limits: { fermentationDays: 0 }, batchBbl: 30, cellarOnly: false, onSave: state.save, trigger: null, ...props }));
  const view = find(tree, node => node.type === IngredientView)!;
  return { tree, view: view.props as unknown as Parameters<typeof IngredientView>[0] };
}

it.each([
  ["mash", "hop", "boil"], ["mash", "yeast", "fermentation"], ["mash", "malt", "mash"],
  ["fermentation", "hop", "dry_hop"], ["fermentation", "yeast", "fermentation"],
] as const)("defaults a new %s line picked as %s to %s", (stage, materialId, expected) => {
  ingredient({ stage }).view.onChange!({ materialId });
  expect(ingredient({ stage }).view.fields.stage).toBe(expected);
});
it.each([
  ["mash", "hop", "3"], ["mash", "yeast", ""], ["fermentation", "hop", "3"],
] as const)("returns malt to the %s list's stage after picking %s", (stage, materialId, timing) => {
  const props = { stage };
  ingredient(props).view.onChange!({ materialId });
  ingredient(props).view.onChange!({ timing: "3" });
  ingredient(props).view.onChange!({ materialId: "malt" });
  expect(ingredient(props).view.fields).toMatchObject({ stage, timing });
});
it("saves malt on Mash after Save and add another on a boil hop", () => {
  ingredient().view.onChange!({ materialId: "hop", perBblQty: "1" });
  ingredient().view.onSaveAnother!();
  ingredient().view.onChange!({ materialId: "malt", perBblQty: "2" });
  ingredient().view.onSave!();
  expect(state.save).toHaveBeenLastCalledWith({ materialId: "malt", perBblQty: "2", stage: "mash", timingMinutes: "" });
});
it.each(["whirlpool", "boil"] as const)("keeps a manual %s for another hop but not for malt", stage => {
  ingredient().view.onChange!({ materialId: "hop", perBblQty: "1" });
  ingredient().view.onChange!({ stage });
  ingredient().view.onSaveAnother!();
  expect(ingredient().view.fields.stage).toBe(stage);
  ingredient().view.onChange!({ materialId: "hop", perBblQty: "2" });
  expect(ingredient().view.fields.stage).toBe(stage);
  ingredient().view.onSaveAnother!();
  ingredient().view.onChange!({ materialId: "malt" });
  expect(ingredient().view.fields.stage).toBe("mash");
  ingredient().view.onChange!({ materialId: "yeast" });
  expect(ingredient().view.fields.stage).toBe("fermentation");
});
it("honors a stage chosen on the new line before picking malt", () => {
  ingredient().view.onChange!({ materialId: "hop", perBblQty: "1", stage: "whirlpool" });
  ingredient().view.onSaveAnother!();
  ingredient().view.onChange!({ stage: "boil" });
  ingredient().view.onChange!({ materialId: "malt" });
  expect(ingredient().view.fields.stage).toBe("boil");
});
it("keeps an explicitly chosen stage, even when it is changed back to the starting stage", () => {
  ingredient().view.onChange!({ stage: "whirlpool" });
  ingredient().view.onChange!({ stage: "mash" });
  ingredient().view.onChange!({ materialId: "yeast" });
  expect(ingredient().view.fields.stage).toBe("mash");
});
it("never changes a saved line's stage when another material is picked", () => {
  const props = { line: { materialId: "hop", stage: "whirlpool" as const, perBblQty: "1", timingMinutes: "10" } };
  ingredient(props).view.onChange!({ materialId: "yeast" });
  expect(ingredient(props).view.fields).toMatchObject({ stage: "whirlpool", timing: "10" });
});
it.each([["boil", "dry_hop", ""], ["dry_hop", "boil", ""], ["boil", "whirlpool", "60"], ["dry_hop", "fermentation", "60"]] as const)("changes %s to %s without reinterpreting timing", (stage, next, expected) => {
  let fields: IngredientFields = { materialId: "hop", stage, perBblQty: "1", timing: "60" };
  const tree = draw(() => IngredientView({ fields, materials, onChange: patch => { fields = { ...fields, ...patch }; } }));
  const pick = find(tree, node => typeof node.props.onValueChange === "function")!;
  (pick.props.onValueChange as (value: string) => void)(next);
  expect(fields).toMatchObject({ stage: next, timing: expected });
  expect(fromIngredientFields(fields).timingMinutes).toBe(expected && next === "fermentation" ? "86400" : expected);
});
it("saves successive ingredients without closing and keeps the stage while clearing entry fields", () => {
  ingredient().view.onChange!({ materialId: "hop", perBblQty: "2", timing: "60" });
  const repeat = ingredient().view as Parameters<typeof IngredientView>[0] & { onSaveAnother?: () => void };
  expect(repeat.onSaveAnother).toBeTypeOf("function");
  repeat.onSaveAnother!();
  expect(state.save).toHaveBeenLastCalledWith({ materialId: "hop", perBblQty: "2", stage: "boil", timingMinutes: "60" });
  expect(ingredient().view.fields).toEqual({ materialId: "", perBblQty: "", timing: "", stage: "boil" });
  ingredient().view.onChange!({ materialId: "hop", perBblQty: "1" });
  ingredient().view.onSave!();
  expect(state.save).toHaveBeenLastCalledWith({ materialId: "hop", perBblQty: "1", timingMinutes: "", stage: "boil" });
  expect(ingredient().tree.props.open).toBe(false);
});
it.each(["mash", "fermentation"] as const)("keeps the retained stage and timing when a repeated %s entry picks an adjunct", stage => {
  const props = { stage };
  ingredient(props).view.onChange!({ materialId: "hop", perBblQty: "1" });
  const retained = ingredient(props).view.fields.stage;
  ingredient(props).view.onSaveAnother!();
  ingredient(props).view.onChange!({ timing: "3" });
  ingredient(props).view.onChange!({ materialId: "sugar", perBblQty: "2" });
  expect(ingredient(props).view.fields).toMatchObject({ stage: retained, timing: "3", materialId: "sugar" });
  ingredient(props).view.onSave!();
  expect(state.save).toHaveBeenLastCalledWith({
    materialId: "sugar", perBblQty: "2", stage: retained, timingMinutes: retained === "dry_hop" ? "4320" : "3",
  });
});

it("offers no repeated-entry action for an existing line", () => {
  const { view } = ingredient({ line: { materialId: "hop", stage: "boil", perBblQty: "1", timingMinutes: "60" } });
  expect(view).not.toHaveProperty("onSaveAnother", expect.any(Function));
});
it("names a mash step from its type until the brewer supplies a custom name", () => {
  let fields = { ...toMashStepFields(), tempF: "152", minutes: "60" };
  expect(fields.name).toBe("Infusion");
  expect(mashStepReason(fields)).toBeNull();
  const pick = () => find(MashStepView({ fields, onChange: patch => { fields = { ...fields, ...patch }; } }), node => typeof node.props.onValueChange === "function")!;
  (pick().props.onValueChange as (value: string) => void)("rest");
  expect(fields.name).toBe("Rest");
  fields.name = "Brewer's own rest";
  (pick().props.onValueChange as (value: string) => void)("infusion");
  expect(fields.name).toBe("Brewer's own rest");
});
it("names a fermentation stage from its type, including a blank name, but keeps custom names", () => {
  let fields = { ...toStageFields(), tempF: "34", days: "2" };
  expect(fields.name).toBe("Primary");
  expect(stageReason(fields)).toBeNull();
  const pick = () => find(FermentationStageView({ fields, onChange: patch => { fields = { ...fields, ...patch }; } }), node => typeof node.props.onValueChange === "function")!;
  (pick().props.onValueChange as (value: string) => void)("cold crash");
  expect(fields.name).toBe("Cold crash");
  fields.name = "Brewer's own rest";
  (pick().props.onValueChange as (value: string) => void)("primary");
  expect(fields.name).toBe("Brewer's own rest");
  fields.name = " ";
  (pick().props.onValueChange as (value: string) => void)("conditioning");
  expect(fields.name).toBe("Conditioning");
});

it("follows recipe batch sizes until the brewer types planned barrels, and resets for a fresh batch", () => {
  const recipes = [{ id: "v30", label: "Thirty", batchBbl: 30 }, { id: "v15", label: "Fifteen", batchBbl: 15 }, { id: "v0", label: "Unsized", batchBbl: null }];
  const batch = () => find(draw(() => NewBatchForm({ brands: [], recipeVersions: recipes, recipeVersionId: "v30", brandsHref: null })), node => node.type === ScheduleBatchView)!.props as unknown as Parameters<typeof ScheduleBatchView>[0];
  expect(batch().model.plannedBbl).toBe("30");
  batch().controls!.recipeId!("v15");
  expect(batch().model.plannedBbl).toBe("15");
  batch().controls!.recipeId!("v0");
  expect(batch().model.plannedBbl).toBe("");
  batch().controls!.plannedBbl!("22");
  batch().controls!.recipeId!("v30");
  expect(batch().model.plannedBbl).toBe("22");
  batch().controls!.plannedBbl!("");
  batch().controls!.recipeId!("v15");
  expect(batch().model.plannedBbl).toBe("");
  const options = state.options as { reset: () => void };
  options.reset();
  expect(batch().model.plannedBbl).toBe("30");
});

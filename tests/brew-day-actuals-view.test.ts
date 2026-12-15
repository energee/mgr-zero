import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { brewCorrectionModel, brewedAsPlanned, brewPlanActuals, brewTurnModel, canRecordBrewDay, currentBrewRecords, showsTurnKnockout, type BrewDayViewModel, type BrewRecordView } from "@/lib/mgr/brew-day-view";

describe("brew actual confirmation", () => {
  const source = { material_id: "m", material_name: "Malt", unit: "lb", location_id: "l", location_name: "Brewery", bin_id: "b", bin_name: "Stock", lot_id: "lot", lot_code: "M1", qty: 150 };
  it("prefills only brew-day stages and scales the pinned plan without later additions", () => {
    const rows = brewPlanActuals({ ingredients: [
      { id: "i", material_id: "m", materialName: "Malt", unit: "lb", stage: "mash", per_bbl_qty: 60 },
      { id: "later", material_id: "m", materialName: "Malt", unit: "lb", stage: "dry_hop", per_bbl_qty: 1 },
    ] }, 2, [source]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recipeIngredientId: "i", qty: "120", stage: "mash", source: "m/l/b/lot" });
  });
  it("requires explicit empty confirmation and rejects combined bucket overspend", () => {
    const model: BrewDayViewModel = { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 10 }], initialBbl: "2", brewedOn: "2026-10-01", sources: [source], actuals: [], process: {} };
    expect(canRecordBrewDay(model)).toBe(false);
    expect(canRecordBrewDay({ ...model, confirmEmpty: true })).toBe(true);
    const row = { key: "1", source: "m/l/b/lot", stage: "mash" as const, qty: "100" };
    expect(canRecordBrewDay({ ...model, actuals: [row] })).toBe(true);
    expect(canRecordBrewDay({ ...model, actuals: [row, { ...row, key: "2" }] })).toBe(false);
    expect(canRecordBrewDay({ ...model, actuals: [{ ...row, source: "" }] })).toBe(false);
  });
  it("accepts exact four-decimal source splits without floating point overspend", () => {
    const model: BrewDayViewModel = { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 10 }], initialBbl: "2", brewedOn: "2026-10-01", sources: [{ ...source, qty: 0.3 }], actuals: [
      { key: "1", source: "m/l/b/lot", stage: "mash", qty: "0.1" }, { key: "2", source: "m/l/b/lot", stage: "boil", qty: "0.2" },
    ] };
    expect(canRecordBrewDay(model)).toBe(true);
  });

  it("starts another turn from the remaining plan and the brewery-local day", () => {
    const original = { id: "first", turn: 1, initial_bbl: 2, brewed_on: "2026-10-01", created_at: "2026-10-01", correction_reason: null, corrects_id: null, plan_snapshot: {}, process: {}, additions: [] } satisfies BrewRecordView;
    const correction = { ...original, id: "correction", initial_bbl: 1.8, corrects_id: "first" };
    const records = [original, correction];
    expect(currentBrewRecords(records)).toEqual([correction]);
    const model: BrewDayViewModel = { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 10 }], initialBbl: "1.8", brewedOn: "2026-10-01", today: "2026-10-12", plannedBbl: 4, recorded: true, records, sources: [source], plan: { ingredients: [{ id: "i", material_id: "m", materialName: "Malt", unit: "lb", stage: "mash", per_bbl_qty: 60 }] } };
    expect(brewTurnModel(model)).toMatchObject({ recorded: false, addingTurn: true, vesselId: "v", initialBbl: "2.2", brewedOn: "2026-10-12", actuals: [expect.objectContaining({ qty: "132" })] });
  });

  it("restores exact old-source availability for correction without changing the supplied source list", () => {
    const model: BrewDayViewModel = { title: "Batch", vesselId: "v", vessels: [], initialBbl: "2", brewedOn: "2026-10-01", sources: [{ ...source, qty: 0.1 }], recorded: true };
    const record: BrewRecordView = { id: "record", turn: 1, initial_bbl: 2, brewed_on: "2026-10-01", created_at: "2026-10-01", correction_reason: null, corrects_id: null, plan_snapshot: { recipe: "Frozen recipe" }, process: { knockoutTempF: 68 }, additions: [
      { id: "addition", material_name: "Old malt", unit: "lb", confirmed_qty: 0.2, stage: "mash", recipe_ingredient_id: null, lot_code: "M1", location_name: "Brewery", bin_name: "Stock", source: { material_id: "m", location_id: "l", bin_id: "b", lot_id: "lot" } },
    ] };
    const correction = brewCorrectionModel(model, record);
    expect(correction.sources![0].qty).toBe(0.3);
    expect(model.sources![0].qty).toBe(0.1);
    expect(correction).toMatchObject({ recorded: false, correctionRecordId: "record", plan: { recipe: "Frozen recipe" }, process: { knockoutTempF: "68" } });
  });
});

describe("recorded batch facts (#1508)", () => {
  const turn = (id: string, bbl: number, corrects_id: string | null = null): BrewRecordView =>
    ({ id, turn: 1, initial_bbl: bbl, brewed_on: "2026-10-01", created_at: "2026-10-01", correction_reason: null, corrects_id, plan_snapshot: {}, process: {}, additions: [] });
  it("shows each turn's confirmed knockout only when it differs from Knockout or there are several turns", () => {
    expect(showsTurnKnockout([turn("a", 22)], "22")).toBe(false);
    expect(showsTurnKnockout([turn("a", 20)], "22")).toBe(true);
    expect(showsTurnKnockout([turn("a", 11), turn("b", 11)], "22")).toBe(true);
    expect(showsTurnKnockout([], "22")).toBe(false);
  });
  it("drops the Planned line when the batch knocked out the planned barrels on the planned day", () => {
    expect(brewedAsPlanned({ bbl: 22, on: "2026-10-22" }, { bbl: "22", on: "2026-10-22" })).toBe(true);
    expect(brewedAsPlanned({ bbl: 22, on: "2026-10-22" }, { bbl: "21.5", on: "2026-10-22" })).toBe(false);
    expect(brewedAsPlanned({ bbl: 22, on: "2026-10-22" }, { bbl: "22", on: "2026-10-23" })).toBe(false);
    expect(brewedAsPlanned({ bbl: 22, on: "2026-10-22" }, { bbl: "", on: "" })).toBe(false);
  });
});

// A batch started from a transfer has no brew record, so its page draws the recipe and the cellar plan itself.
describe("a batch started from a transfer", () => {
  const model: BrewDayViewModel = {
    title: "Compass Jellyfish · B-0262", vessels: [], vesselId: "fv11", vesselName: "FV11", initialBbl: "8", brewedOn: "2026-12-02", recorded: true, records: [],
    startedFrom: { label: "Sour Base · B-0203", bbl: 8 }, baseRecipe: "Sour Base",
    plan: { recipeBrand: { name: "Compass Jellyfish", alias: null }, version: { version: 2, fermentation_schedule: [] },
      ingredients: [{ id: "i", material_id: "m", materialName: "Passion fruit", unit: "lb", stage: "fermentation", per_bbl_qty: 10 }] },
  };
  it("names its recipe and base, and totals the cellar plan for the barrels transferred in", () => {
    const html = renderToStaticMarkup(createElement(BrewDayView, { model }));
    expect(html).toContain("Compass Jellyfish v2 · starts from Sour Base");
    expect(html).toContain("Cellar plan");
    expect(html).not.toContain("Later, in cellar");
    expect(html).toContain("80 lb for 8 bbl");
  });
  it("says it has no recipe, and draws no plan, when it has none", () => {
    const html = renderToStaticMarkup(createElement(BrewDayView, { model: { ...model, plan: {}, baseRecipe: undefined } }));
    expect(html).toContain("No recipe");
    expect(html).not.toContain("Cellar plan");
  });
});

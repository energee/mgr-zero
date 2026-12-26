import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { helpTexts } from "./help-texts";
import { brewCorrectionModel, brewedAsPlanned, brewPlanActuals, brewRecordPayload, brewTurnModel, canRecordBrewDay, currentBrewRecords, showsTurnKnockout, type BrewDayViewModel, type BrewRecordView } from "@/lib/mgr/brew-day-view";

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
  it("takes knockout barrels to three decimals on an added and a corrected turn, as the server does", () => {
    const added = (initialBbl: string): BrewDayViewModel => ({ title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }], initialBbl, brewedOn: "2026-10-01", addingTurn: true, actuals: [], confirmEmpty: true });
    const corrected = (initialBbl: string): BrewDayViewModel => ({ ...added(initialBbl), addingTurn: false, correctionRecordId: "record", correctionReason: "Misread the sight glass" });
    for (const turn of [added, corrected]) {
      expect(canRecordBrewDay(turn("10.333"))).toBe(true);
      expect(canRecordBrewDay(turn("10.3333"))).toBe(false);
      expect(renderToStaticMarkup(createElement(BrewDayView, { model: turn("10.3333") }))).toContain("Enter knockout barrels with at most three decimal places.");
      expect(renderToStaticMarkup(createElement(BrewDayView, { model: turn("10.3333") }))).not.toContain("Choose a vessel, positive barrels");
      expect(renderToStaticMarkup(createElement(BrewDayView, { model: turn("10.333") }))).not.toContain("Enter knockout barrels");
    }
  });
  it("says what an added turn's knockout still needs, and shows the baseline once it is set", () => {
    const page = (initialBbl: string) => renderToStaticMarkup(createElement(BrewDayView, { model: { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }], initialBbl, brewedOn: "2026-10-01", addingTurn: true, actuals: [] } }));
    expect(page("")).toContain("Still needed: knockout barrels above zero.");
    expect(page("21")).toContain("Still needed: at most 20 bbl into FV.");
    expect(page("10")).not.toContain("Still needed");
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

describe("ingredients pending", () => {
  const pending: BrewRecordView = {
    id: "pending", turn: 1, initial_bbl: 2, brewed_on: "2026-10-01", created_at: "2026-10-02",
    correction_reason: null, corrects_id: null, ingredients_pending: true, plan_snapshot: {},
    process: { knockoutTempF: 68, boilMinutes: 60 }, additions: [],
  };
  const model: BrewDayViewModel = {
    title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 10 }],
    initialBbl: "2", brewedOn: "2026-10-01", ingredientsPending: true, confirmEmpty: false,
    actuals: [{ key: "prefill", source: "", stage: "mash", qty: "unknown" }],
    process: { knockoutTempF: "68", boilMinutes: "60", preBoilBbl: " " },
  };

  it("records real knockout facts and process without evaluating or posting ingredient prefills", () => {
    expect(canRecordBrewDay(model)).toBe(true);
    expect(brewRecordPayload(model, "batch")).toEqual(["record_brew_day", {
      initialBbl: 2, ingredientsPending: true, process: { knockoutTempF: 68, boilMinutes: 60 },
      batchId: "batch", vesselId: "v", brewedOn: "2026-10-01",
    }]);
    expect(canRecordBrewDay({ ...model, ingredientsPending: false })).toBe(false);
    expect(canRecordBrewDay({ ...model, confirmEmpty: true })).toBe(false);
    expect(canRecordBrewDay({ ...model, actuals: [] })).toBe(true);
  });

  it("does not bypass the vessel, real date, volume, process or lifecycle checks", () => {
    const invalid: Partial<BrewDayViewModel>[] = [
      { vesselId: "" }, { initialBbl: "0" }, { initialBbl: "Infinity" }, { initialBbl: "11" }, { initialBbl: "1e1" },
      { brewedOn: "" }, { brewedOn: "2026-02-30" }, { process: { knockoutTempF: "300" } },
      { process: { boilMinutes: "1.5" } }, { recorded: true }, { cancelled: true },
      { completion: { on: "2026-10-03", writeOffBbl: null, packagedBbl: null } },
    ];
    for (const patch of invalid) expect(canRecordBrewDay({ ...model, ...patch })).toBe(false);
    const html = renderToStaticMarkup(createElement(BrewDayView, { model, error: "Save was refused" }));
    expect(html).toContain("Nothing comes off stock until you reconcile the ingredients here. Packages closed before then stay uncosted.");
    expect(html).toContain('value="68"');
    expect(html).toContain("Save was refused");
    expect(html).not.toContain("Actual quantity");
    expect(html).not.toContain("Confirm no ingredients used");
  });

  it("reconciles through a reasoned correction after completion, without preconfirming zero", () => {
    const completed = { ...model, recorded: true, ingredientsPending: false, records: [pending], vesselId: "", vessels: [],
      completion: { on: "2026-10-03", writeOffBbl: null, packagedBbl: 2 } };
    const correction = brewCorrectionModel(completed, pending);
    expect(correction).toMatchObject({ recorded: false, addingTurn: false, ingredientsPending: false, actuals: [], confirmEmpty: false, brewedOn: "2026-10-01", process: { knockoutTempF: "68", boilMinutes: "60" } });
    expect(canRecordBrewDay(correction)).toBe(false);
    expect(canRecordBrewDay({ ...correction, correctionReason: "Checked brew sheet" })).toBe(false);
    expect(canRecordBrewDay({ ...correction, confirmEmpty: true })).toBe(false);
    const zero = { ...correction, correctionReason: "Checked brew sheet; no ingredients used", confirmEmpty: true };
    expect(canRecordBrewDay(zero)).toBe(true);
    expect(brewRecordPayload(zero, "batch")).toEqual(["correct_brew_record", {
      recordId: "pending", reason: "Checked brew sheet; no ingredients used", initialBbl: 2,
      actuals: [], confirmEmpty: true, process: { knockoutTempF: 68, boilMinutes: 60 },
    }]);
    expect(canRecordBrewDay({ ...zero, ingredientsPending: true })).toBe(false);

    const source = { material_id: "m", material_name: "Malt", unit: "lb", location_id: "l", location_name: "Brewery", bin_id: "b", bin_name: "Stock", lot_id: null, lot_code: null, qty: 10 };
    const weighed = { ...correction, correctionReason: "Weighed the malt", sources: [source], actuals: [{ key: "m", source: "m/l/b/", stage: "mash" as const, qty: "5" }] };
    expect(canRecordBrewDay(weighed)).toBe(true);
    expect(brewRecordPayload(weighed, "batch")[1]).toMatchObject({
      recordId: "pending", confirmEmpty: false, actuals: [{ materialId: "m", locationId: "l", binId: "b", lotId: null, qty: 5, stage: "mash" }],
    });
    expect(canRecordBrewDay({ ...weighed, confirmEmpty: true })).toBe(false);
    const view = createElement(BrewDayView, { model: correction });
    expect(helpTexts(view)["reconciling ingredients"]).toBe("Saving adds a new revision and keeps the recorded process. Packages already closed stay uncosted. If nothing was used, remove every line and confirm it.");
    const html = renderToStaticMarkup(view);
    expect(html).toContain("Reconcile ingredients");
    expect(html).toContain("Correction reason");
    expect(html).toContain("Confirm no ingredients used");
    expect(html).not.toContain('aria-label="Ingredients pending"');
  });

  it("starts reconciliation from the turn's frozen plan at its own knockout, for the brewer to check", () => {
    const source = { material_id: "m", material_name: "Malt", unit: "lb", location_id: "l", location_name: "Brewery", bin_id: "b", bin_name: "Stock", lot_id: null, lot_code: null, qty: 500 };
    const line = { material_id: "m", materialName: "Malt", unit: "lb", per_bbl_qty: 60 };
    const record: BrewRecordView = { ...pending, plan_snapshot: { ingredients: [
      { ...line, id: "malt", stage: "mash" }, { ...line, id: "hop", material_id: "h", materialName: "Hop", stage: "boil", per_bbl_qty: 1 },
      { ...line, id: "dry", material_id: "h", materialName: "Hop", stage: "dry_hop", per_bbl_qty: 3 },
    ] } };
    const correction = brewCorrectionModel({ ...model, plannedBbl: 6, sources: [source], records: [record] }, record);
    expect(correction.actuals).toEqual([
      { key: "malt", recipeIngredientId: "malt", stage: "mash", qty: "120", source: "m/l/b/" },
      { key: "hop", recipeIngredientId: "hop", stage: "boil", qty: "2", source: "" },
    ]);
    // Planned amounts never save by themselves: a reason and every exact source are still needed.
    expect(canRecordBrewDay({ ...correction, correctionReason: "Checked brew sheet" })).toBe(false);
    expect(canRecordBrewDay({ ...correction, actuals: [correction.actuals![0]] })).toBe(false);
    expect(canRecordBrewDay({ ...correction, actuals: [correction.actuals![0]], correctionReason: "Checked brew sheet" })).toBe(true);
    const html = renderToStaticMarkup(createElement(BrewDayView, { model: correction }));
    expect(html).toContain("These are the recipe&#x27;s planned amounts, not what was used.");
  });

  it("offers reconciliation only for current pending revisions, including completed batches", () => {
    const recorded = { ...model, recorded: true, ingredientsPending: false, records: [pending], completion: { on: "2026-10-03", writeOffBbl: null, packagedBbl: 2 } };
    const currentHtml = renderToStaticMarkup(createElement(BrewDayView, { model: recorded }));
    expect(currentHtml).toContain("Reconcile ingredients · Turn 1");
    expect(currentHtml).toContain("amounts unknown, so nothing has come off stock yet");
    expect(currentHtml).not.toContain("No ingredients recorded.");
    expect(currentHtml).not.toContain("Add brew turn");

    const corrected = { ...pending, id: "reconciled", corrects_id: pending.id, ingredients_pending: false, correction_reason: "Confirmed zero" };
    const reconciled = { ...recorded, records: [pending, corrected] };
    const html = renderToStaticMarkup(createElement(BrewDayView, { model: reconciled }));
    expect(html).toContain("Ingredients were pending; a newer revision replaced this one.");
    expect(html).not.toContain("Reconcile ingredients · Turn 1");
    expect(html).not.toContain("Reconcile them below");
    expect(html).toContain("Correct turn 1");

    const secondTurn = { ...pending, id: "turn-2", turn: 2 };
    const mixedHtml = renderToStaticMarkup(createElement(BrewDayView, { model: { ...recorded, records: [pending, corrected, secondTurn] } }));
    expect(mixedHtml).not.toContain("Reconcile ingredients · Turn 1");
    expect(mixedHtml).toContain("Reconcile ingredients · Turn 2");
  });

  it("does not carry a previous turn's pending mode into a new turn", () => {
    const next = brewTurnModel({ ...model, recorded: true, records: [pending], plannedBbl: 4, today: "2026-10-04" });
    expect(next).toMatchObject({ ingredientsPending: false, confirmEmpty: false, initialBbl: "2", brewedOn: "2026-10-04" });
    expect(canRecordBrewDay(next)).toBe(false);
    expect(canRecordBrewDay({ ...next, ingredientsPending: true })).toBe(true);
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

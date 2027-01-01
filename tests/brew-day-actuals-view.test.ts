import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { E } from "@/components/mgr/e";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { helpTexts } from "./help-texts";
import { brewCorrectionModel, brewedAsPlanned, brewDayReason, brewPlanActuals, brewRecordPayload, brewTurnModel, canRecordBrewDay, currentBrewRecords, showsTurnKnockout, type BrewDayViewModel, type BrewRecordView } from "@/lib/mgr/brew-day-view";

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
  it("blocks a future new turn but leaves an existing future turn's ingredients correctable", () => {
    const turn: BrewDayViewModel = { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }], initialBbl: "2", brewedOn: "2026-10-23", today: "2026-10-22", addingTurn: true, actuals: [], confirmEmpty: true };
    expect(canRecordBrewDay(turn)).toBe(false);
    expect(canRecordBrewDay({ ...turn, brewedOn: turn.today! })).toBe(true);
    expect(canRecordBrewDay({ ...turn, addingTurn: false, correctionRecordId: "record", correctionReason: "Ingredient sheet arrived" })).toBe(true);
  });
  it("says what an added turn's knockout still needs, and shows the baseline once it is set", () => {
    const page = (initialBbl: string) => renderToStaticMarkup(createElement(BrewDayView, { model: { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }], initialBbl, brewedOn: "2026-10-01", addingTurn: true, actuals: [] } }));
    expect(page("")).toContain("Still needed: knockout barrels above zero.");
    expect(page("21")).toContain("Still needed: at most 20 bbl into FV.");
    expect(page("10")).toContain("Still needed: an ingredient or Confirm no ingredients used.");
  });
  it("names missing ingredient sources and quantities, overspending and correction reasons beside submit", () => {
    const model: BrewDayViewModel = {
      title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 10 }],
      initialBbl: "2", brewedOn: "2026-10-01", sources: [{ ...source, material_name: "Demo Pale Malt" }], addingTurn: true,
      plan: { ingredients: [{ id: "malt", material_id: "m", materialName: "Demo Pale Malt", unit: "lb", stage: "mash", per_bbl_qty: 60 }] },
      actuals: [{ key: "malt", recipeIngredientId: "malt", source: "", stage: "mash", qty: "0" }],
    };
    expect(brewDayReason(model)).toContain("a source for Demo Pale Malt");
    expect(brewDayReason(model)).toContain("a quantity above zero for Demo Pale Malt");
    const sourced = { ...model, actuals: [{ ...model.actuals![0], source: "m/l/b/lot" }] };
    expect(brewDayReason(sourced)).toBe("Still needed: a quantity above zero for Demo Pale Malt.");
    expect(renderToStaticMarkup(createElement(BrewDayView, { model: sourced }))).toContain("Still needed: a quantity above zero for Demo Pale Malt.");
    const ready = { ...sourced, actuals: [{ ...sourced.actuals[0], qty: "100" }] };
    expect(brewDayReason(ready)).toBeNull();
    expect(canRecordBrewDay(ready)).toBe(true);
    expect(brewDayReason({ ...ready, actuals: [...ready.actuals, { ...ready.actuals[0], key: "split" }] }))
      .toContain("amounts within what the selected sources hold");
    const correction = { ...ready, addingTurn: false, vesselId: "", vessels: [], correctionRecordId: "record", correctionReason: "" };
    expect(brewDayReason(correction)).toBe("Still needed: a correction reason.");
    expect(brewDayReason({ ...correction, correctionReason: "Checked brew sheet" })).toBeNull();
  });

  it("asks for knockout barrels, not untouched quantities that will follow those barrels", () => {
    const model: BrewDayViewModel = {
      title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }],
      initialBbl: "", brewedOn: "2026-10-01", sources: [source], addingTurn: true,
      plan: { ingredients: [{ id: "malt", material_id: "m", materialName: "Malt", unit: "lb", stage: "mash", per_bbl_qty: 60 }] },
      actuals: [{ key: "malt", recipeIngredientId: "malt", source: "m/l/b/lot", stage: "mash" }],
    };
    expect(brewDayReason(model)).toBe("Still needed: knockout barrels above zero.");
    expect(canRecordBrewDay(model)).toBe(false);
    expect(brewDayReason({ ...model, initialBbl: "2" })).toBeNull();
    expect(brewDayReason({ ...model, actuals: [{ ...model.actuals![0], qty: "0" }] }))
      .toContain("a quantity above zero for Malt");
    expect(brewDayReason({ ...model, initialBbl: "2", actuals: [{ ...model.actuals![0], qty: "" }] }))
      .toBe("Still needed: a quantity above zero for Malt.");
  });

  it("keeps the save verb while recovery locks the form, and shows saving only in flight", () => {
    const model: BrewDayViewModel = {
      title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }],
      initialBbl: "2", brewedOn: "2026-10-01", addingTurn: true, actuals: [], confirmEmpty: true,
    };
    const locked = renderToStaticMarkup(createElement(BrewDayView, { model, disabled: true }));
    expect(locked).toMatch(/<button[^>]*disabled[^>]*>Record brew turn<\/button>/);
    expect(locked).not.toContain("Saving");
    expect(locked).toMatch(/<input(?=[^>]*aria-label="Knockout barrels")(?=[^>]*\sdisabled="")[^>]*>/);
    const inFlight = renderToStaticMarkup(createElement(BrewDayView, { model, busy: true }));
    expect(inFlight).toContain("Saving…");
    expect(inFlight).not.toContain(">Record brew turn</button>");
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
    const turn = brewTurnModel(model);
    expect(turn).toMatchObject({ recorded: false, addingTurn: true, vesselId: "v", initialBbl: "2.2", brewedOn: "2026-10-12" });
    expect(brewRecordPayload(turn, "batch")[1]).toMatchObject({ actuals: [{ recipeIngredientId: "i", qty: 132 }] });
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

  it("uses the pinned line's recovered basis only for legacy pending packs, including a single bottle", () => {
    const bottle = { id: "bottle", material_id: "m", materialName: "Bottle", unit: "each", stage: "boil" as const, purchaseUomFactor: 1, per_bbl_qty: 0.006667 };
    const loose = { ...bottle, id: "loose" };
    const source = { material_id: "m", material_name: "Bottle", unit: "each", location_id: "l", location_name: "Brewery", bin_id: "b", bin_name: "Stock", lot_id: null, lot_code: null, qty: 1 };
    const plan = { ingredients: [{ ...loose, basis: null }, { ...bottle, basis: { qty: 1, bbl: 150 } }] };
    const turn = { ...pending, initial_bbl: 150, plan_snapshot: { version: { batch_bbl: 150 }, ingredients: [bottle] } };
    const correction = brewCorrectionModel({ ...model, plan, sources: [source] }, turn);
    expect(correction.actuals).toMatchObject([{ qty: "1" }]);
    expect(canRecordBrewDay({ ...correction, correctionReason: "Confirmed one bottle" })).toBe(true);
    const rateOnly = brewCorrectionModel({ ...model, plan }, { ...turn, plan_snapshot: { ingredients: [loose, { ...bottle, basis: null }] } });
    expect(rateOnly.actuals).toMatchObject([{ qty: "1.0001" }, { qty: "1.0001" }]);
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

// A second full brew: the plan is met, so the form opens with no barrels (#2470).
describe("Add brew turn's recipe rows", () => {
  const stock = (material_id: string, material_name: string, lot: string, qty: number) =>
    ({ material_id, material_name, unit: "lb", location_id: "l", location_name: "Malt room", bin_id: "b", bin_name: "A2", lot_id: lot, lot_code: lot, qty });
  const record: BrewRecordView = { id: "first", turn: 1, initial_bbl: 10, brewed_on: "2026-10-01", created_at: "2026-10-01", correction_reason: null, corrects_id: null, plan_snapshot: {}, process: {}, additions: [
    { id: "addition", material_name: "Pilsen", unit: "lb", confirmed_qty: 612.5, stage: "mash", recipe_ingredient_id: "malt", lot_code: "P1", location_name: "Malt room", bin_name: "A2", source: { material_id: "pilsen", location_id: "l", bin_id: "b", lot_id: "P1" } },
  ] };
  const batch: BrewDayViewModel = { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 30 }], initialBbl: "10", brewedOn: "2026-10-01", today: "2026-10-02", plannedBbl: 10, recorded: true, records: [record],
    sources: [stock("pilsen", "Pilsen", "P1", 5000), stock("citra", "Citra", "C1", 40), stock("citra", "Citra", "C2", 40), stock("tray", "Trays", "T1", 900)],
    plan: { ingredients: [
      { id: "malt", material_id: "pilsen", materialName: "Pilsen", unit: "lb", stage: "mash", per_bbl_qty: 60 },
      { id: "hop", material_id: "citra", materialName: "Citra", unit: "lb", stage: "boil", per_bbl_qty: 0.5 },
    ] } };

  /** Draw the form and return its source picks, its quantity fields and its barrels field; each `change` is the model after typing in it. */
  function draw(model: BrewDayViewModel) {
    const pick = vi.spyOn(E, "pick"), edit = vi.spyOn(E, "edit");
    let next = model;
    const html = renderToStaticMarkup(createElement(BrewDayView, { model, onChange: patch => { next = { ...next, ...patch }; } }));
    const fields = edit.mock.calls.map(([label, value, , , controls]) => ({ label, value, change: (typed: string) => { controls!.onChange!(typed); return next; } }));
    const sources = pick.mock.calls.filter(([, , , controls]) => controls?.placeholder === "Choose exact source")
      .map(([label, value, options]) => ({ label, value, options: options.map(option => typeof option === "string" ? option : option.label) }));
    vi.restoreAllMocks();
    return { html, sources, qtys: fields.filter(field => field.label === "Actual quantity"), barrels: fields.find(field => field.label === "Knockout barrels")! };
  }
  const values = (fields: { value: string }[]) => fields.map(field => field.value);

  it("names each row by its ingredient and offers only that material, and everything on a row added by hand", () => {
    const turn = brewTurnModel(batch);
    const { sources } = draw({ ...turn, actuals: [...turn.actuals!, { key: "hand", source: "", stage: "other", qty: "" }] });
    expect(sources.map(source => source.label)).toEqual(["Pilsen source", "Citra source", "Material source 3"]);
    expect(sources[0]).toMatchObject({ value: "pilsen/l/b/P1", options: ["P1 · Malt room / A2 · 5000 lb available"] });
    expect(sources[1]).toMatchObject({ value: "", options: ["C1 · Malt room / A2 · 40 lb available", "C2 · Malt room / A2 · 40 lb available"] });
    expect(sources[2].options).toHaveLength(4);
    expect(sources[2].options[3]).toBe("Trays · T1 · Malt room / A2 · 900 lb available");
  });

  it("says when a row's ingredient has no stock to choose", () => {
    const { html } = draw(brewTurnModel({ ...batch, sources: [stock("tray", "Trays", "T1", 900)] }));
    expect(html).toContain("No Pilsen in stock.");
    expect(html).toContain("No Citra in stock.");
  });

  it("leaves quantities blank until barrels are typed, then fills and refills them at the recipe rate", () => {
    const blank = draw(brewTurnModel(batch));
    expect(values(blank.qtys)).toEqual(["", ""]);
    const ten = draw(blank.barrels.change("10"));
    expect(values(ten.qtys)).toEqual(["600", "5"]);
    expect(values(draw(ten.barrels.change("12.5")).qtys)).toEqual(["750", "6.25"]);
  });

  it("keeps a typed quantity when the barrels change, even one that matched the plan or was cleared", () => {
    const ten = draw(brewTurnModel({ ...batch, plannedBbl: 20 }));
    expect(values(ten.qtys)).toEqual(["600", "5"]);
    // 660 is the plan for 11 bbl, so passing through 11 must not make it look untouched.
    const typed = draw(draw(ten.qtys[0].change("660")).barrels.change("11"));
    expect(values(typed.qtys)).toEqual(["660", "5.5"]);
    expect(values(draw(typed.barrels.change("11.5")).qtys)).toEqual(["660", "5.75"]);
    const cleared = draw(ten.qtys[1].change(""));
    expect(values(draw(cleared.barrels.change("12")).qtys)).toEqual(["720", ""]);
  });

  it("records the amounts shown, and none that overspend their source", () => {
    const turn = { ...brewTurnModel(batch), initialBbl: "10" };
    const ready = { ...turn, actuals: turn.actuals!.map(row => ({ ...row, source: row.source || "citra/l/b/C1" })) };
    expect(canRecordBrewDay(turn)).toBe(false);
    expect(canRecordBrewDay(ready)).toBe(true);
    expect(brewRecordPayload(ready, "batch")[1]).toMatchObject({ initialBbl: 10, actuals: [
      { materialId: "pilsen", lotId: "P1", recipeIngredientId: "malt", stage: "mash", qty: 600 },
      { materialId: "citra", lotId: "C1", recipeIngredientId: "hop", stage: "boil", qty: 5 },
    ] });
    expect(canRecordBrewDay({ ...ready, sources: [stock("pilsen", "Pilsen", "P1", 599), ...ready.sources!.slice(1)] })).toBe(false);
  });

  it("leaves Correct turn at the recorded amounts, whatever the barrels, with every source offered", () => {
    const correction = draw(brewCorrectionModel(batch, { ...record, plan_snapshot: batch.plan! }));
    expect(correction.sources).toEqual([expect.objectContaining({ label: "Material source 1", value: "pilsen/l/b/P1" })]);
    expect(correction.sources[0].options).toHaveLength(4);
    expect(values(correction.qtys)).toEqual(["612.5"]);
    expect(values(draw(correction.barrels.change("8")).qtys)).toEqual(["612.5"]);
  });

  it("leaves Reconcile ingredients at the turn's own planned amounts when its barrels are changed", () => {
    const pending = { ...record, ingredients_pending: true, additions: [], plan_snapshot: batch.plan! };
    const reconcile = draw(brewCorrectionModel({ ...batch, records: [pending] }, pending));
    expect(values(reconcile.qtys)).toEqual(["600", "5"]);
    expect(values(draw(reconcile.barrels.change("8")).qtys)).toEqual(["600", "5"]);
  });
});

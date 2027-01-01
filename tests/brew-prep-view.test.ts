// tests/brew-prep-view.test.ts — the brew prep pull list and the brew-day
// timeline's pure rules (lib/mgr/brew-prep-view.ts).
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { BrewPrepView } from "@/components/mgr/views/brew-prep";
import { beginRecovery, finishRecovery } from "@/lib/commands/recovery";
import { addSource, anyPulled, brewIngredients, canAddSource, confirmAll, brewPullsPayload, brewTargets, cellarPlanRows, currentStage, isShort, needsSource, noStockNote, openBrewTab, prepReason, pullDetail, pullTone, rowChoices, rowTitle, sourceChoices, showsPacks, stageProgress, startAtPlan, timelineReason, timelineRecordPayload, timelineStages, timelineTone, waterAdditionRows, type BrewIngredient, type BrewPrepViewModel, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { brewPlanActuals, brewRecordPayload, processErrors, type BrewMaterialSource, type BrewPlan, type BrewPull } from "@/lib/mgr/brew-day-view";

it("recovers a frozen pack count only at the original volume and only for a matching rate", () => {
  const line = { id: "m", material_id: "m", materialName: "Malt", unit: "lb", stage: "mash" as const, purchaseUomFactor: 55, per_bbl_qty: 3.666667 };
  const planned = (batch_bbl: number | null, row: NonNullable<BrewPlan["ingredients"]>[number]) =>
    brewPlanActuals({ version: { batch_bbl }, ingredients: [row] }, 150, [])[0].qty;
  expect(planned(150, line)).toBe("550");
  expect(planned(null, line)).toBe("550.0001");
  expect(planned(100, line)).toBe("550.0001");
  expect(planned(150, { ...line, per_bbl_qty: 3.666668 })).toBe("550.0002");
  expect(planned(150, { ...line, basis: null })).toBe("550.0001");
});

const chit: BrewIngredient = startAtPlan({ key: "chit", name: "Chit Malt", materialId: "chit", stage: "mash", plan: 220, unit: "lb", packSize: 50, source: null });
const hops: BrewIngredient = startAtPlan({ key: "ns", name: "Nelson", materialId: "ns", stage: "whirlpool", plan: 44, unit: "lb", packSize: 44, source: { lot: "NS-1", bin: "Freezer / F1", materialId: "ns", locationId: "freezer", binId: "f1", lotId: "ns-1" } });
const oats: BrewIngredient = startAtPlan({ key: "oats", name: "Rolled Oats", materialId: "oats", stage: "mash", plan: 200, unit: "lb", packSize: 50, source: { lot: null, bin: "Dry / D1", materialId: "oats", locationId: "dry", binId: "d1", lotId: null } });

describe("pull lines", () => {
  it("keeps a material with no pack size whole in the one field the view draws", () => {
    const gypsum = startAtPlan({ key: "gyp", name: "Gypsum", materialId: "gyp", stage: "mash", plan: 1.1, unit: "lb", packSize: 1, source: null });
    expect([gypsum.packs, gypsum.loose]).toEqual(["1.1", "0"]);
  });

  it("start at plan in whole packs plus loose base units", () => {
    expect(chit).toMatchObject({ packs: "4", loose: "20" });
    expect(hops).toMatchObject({ packs: "1", loose: "0" });
  });
  it("detail the plan in packs, then the lot and bin", () => {
    expect(pullDetail(hops)).toBe("plan 44 lb = 1 × 44 lb · NS-1 · Freezer / F1");
    expect(pullDetail(oats)).toBe("plan 200 lb = 4 × 50 lb · untracked · Dry / D1");
    expect(pullDetail(chit)).toBe("plan 220 lb = 4 × 50 lb + 20 lb · no source chosen");
  });
  it("are short only when packs plus loose fall below plan", () => {
    expect(isShort(chit)).toBe(false);
    expect(isShort({ ...chit, packs: "4", loose: "19.9" })).toBe(true);
    expect(isShort({ ...chit, packs: "4.4", loose: "" })).toBe(false);
    expect(isShort({ ...chit, packs: "", loose: "" })).toBe(true);
  });
  it("show a packs field only when the plan reaches one pack or packs are already entered", () => {
    expect(showsPacks(chit)).toBe(true);
    expect(showsPacks(startAtPlan({ ...chit, plan: 22 }))).toBe(false);
    expect(showsPacks({ ...startAtPlan({ ...chit, plan: 22 }), packs: "1" })).toBe(true);
    expect(showsPacks(startAtPlan({ ...chit, plan: 1.1, packSize: 1 }))).toBe(false);
  });
  it("need attention when short or still without a source", () => {
    expect(pullTone(hops)).toBe("ok");
    expect(pullTone(chit)).toBe("w");
    expect(pullTone({ ...hops, packs: "0" })).toBe("w");
  });
});

/** Stock behind hops (NS-1 in F1) and oats (untracked in D1), 300 lb each. */
const onHand = (material: string, location: string, bin: string, lot: string | null): BrewMaterialSource =>
  ({ material_id: material, material_name: material, unit: "lb", location_id: location, location_name: location, bin_id: bin, bin_name: bin, lot_id: lot, lot_code: lot, qty: 300 });
const timeline: BrewTimelineViewModel = {
  startingGravity: { text: "", unit: "plato" },
  title: "BAT-1", ingredients: [{ ...chit, confirmed: true }, { ...hops, confirmed: true }], targets: {}, later: [], process: {},
  vesselId: "fv1", vessels: [{ id: "fv1", name: "FV1", kind: "fermenter", capacity_bbl: 25.5 }], initialBbl: "22", brewedOn: "2026-10-22",
  sources: [onHand("ns", "freezer", "f1", "ns-1"), onHand("oats", "dry", "d1", null)],
};
/** Every pulled line has its exact source. */
const sourced: BrewTimelineViewModel = { ...timeline, ingredients: [{ ...oats, confirmed: true }, { ...hops, confirmed: true }] };

describe("timeline", () => {
  it("orders stages by process and puts each ingredient under its stage", () => {
    const stages = timelineStages(timeline);
    expect(stages.map(s => s.stage)).toEqual(["mash", "lauter", "boil", "whirlpool", "knockout"]);
    expect(stages.find(s => s.stage === "mash")!.ingredients.map(i => i.key)).toEqual(["chit"]);
    expect(stages.find(s => s.stage === "whirlpool")!.ingredients.map(i => i.key)).toEqual(["ns"]);
    expect(stages.find(s => s.stage === "lauter")!.process).toEqual(["spargeWaterGal", "preBoilBbl"]);
  });
  it("opens the first stage with an unconfirmed ingredient, else knockout", () => {
    expect(currentStage(timeline)).toBe("knockout");
    expect(currentStage({ ...timeline, ingredients: [{ ...chit, confirmed: true }, hops] })).toBe("whirlpool");
  });
  it("records only when every ingredient is confirmed and knockout is valid", () => {
    expect(timelineReason(sourced)).toBeNull();
    expect(timelineReason({ ...sourced, ingredients: [oats, { ...hops, confirmed: true }] })).not.toBeNull();
    for (const patch of [{ initialBbl: "0" }, { initialBbl: "" }, { vesselId: "missing" }, { brewedOn: "" }]) expect(timelineReason({ ...sourced, ...patch })).not.toBeNull();
  });
  it("names a restored future brew date and accepts today or an earlier day", () => {
    const dated = { ...sourced, today: "2026-10-22" };
    expect(timelineReason({ ...dated, brewedOn: "2026-10-23" })).toBe("Still needed: a brew date that is not in the future.");
    expect(timelineReason(dated)).toBeNull();
    expect(timelineReason({ ...dated, brewedOn: "2026-10-21" })).toBeNull();
  });
  it("names each out-of-range or exponent process reading, the field and the reason from one check (#1476)", () => {
    const bad: [string, string, string][] = [
      ["targetMashPh", "3.9", "Enter a mash pH from 4 to 7."], ["targetMashPh", "7.1", "Enter a mash pH from 4 to 7."],
      ["targetMashPh", "1e1", "Enter a decimal number, not exponent notation (for example, 1000 instead of 1e3)."],
      ["boilMinutes", "-5", "Enter whole minutes, zero or more."], ["boilMinutes", "1.5", "Enter whole minutes, zero or more."],
      ["knockoutTempF", "-500", "Enter a temperature from 25 to 212 °F."], ["knockoutTempF", "9999", "Enter a temperature from 25 to 212 °F."],
      ["whirlpoolTempF", "300", "Enter a temperature from 25 to 212 °F."],
      ["mashWaterGal", "0", "Enter an amount above zero."], ["spargeWaterGal", "-1", "Enter an amount of zero or more."],
    ];
    for (const [key, value, message] of bad) {
      expect(processErrors({ [key]: value })).toEqual({ [key]: message });
      expect(timelineReason({ ...sourced, process: { [key]: value } })).toBe("Still needed: process readings in range.");
    }
    expect(processErrors({ targetMashPh: "5.4", boilMinutes: "60", knockoutTempF: "66", whirlpoolTempF: "", spargeWaterGal: "0" })).toEqual({});
  });
  it("refuses knockout barrels above the vessel's capacity (#1476)", () => {
    expect(timelineReason({ ...sourced, initialBbl: "26" })).toBe("Still needed: at most 25.5 bbl into FV1.");
    expect(timelineReason({ ...sourced, initialBbl: "25.5" })).toBeNull();
  });
  it("refuses knockout barrels finer than the three decimals the ledger stores", () => {
    expect(timelineReason({ ...sourced, initialBbl: "10.333" })).toBeNull();
    expect(timelineReason({ ...sourced, initialBbl: "10.3333" })).toBe("Still needed: knockout barrels with at most three decimal places.");
    const page = (initialBbl: string) => renderToStaticMarkup(createElement(BrewTimelineView, { model: { ...sourced, initialBbl } }));
    expect(page("10.3333")).toContain("Enter knockout barrels with at most three decimal places.");
    expect(page("10.333")).not.toContain("Enter knockout barrels");
    // The vessel, barrels and date are all given here, so the hint must not ask for them.
    expect(page("10.3333")).toContain("Shows once the vessel, barrels and brew date can be recorded");
  });
  it("refuses a pulled ingredient without a source, but not one pulled to zero", () => {
    expect(timelineReason(timeline)).not.toBeNull();
    expect(timelineReason({ ...timeline, ingredients: [{ ...chit, packs: "0", loose: "", confirmed: true }, { ...hops, confirmed: true }] })).toBeNull();
  });
  it("refuses a negative or non-numeric pull, or one in exponent notation", () => {
    expect(timelineReason({ ...sourced, ingredients: [{ ...hops, packs: "0", loose: "4e1", confirmed: true }] })).toBe("Still needed: pulled amounts of zero or more for Nelson.");
    expect(timelineReason({ ...sourced, ingredients: [{ ...hops, loose: "", confirmed: true }] })).toBeNull();
    expect(timelineReason({ ...sourced, ingredients: [{ ...hops, packs: "-1", confirmed: true }] })).not.toBeNull();
    expect(timelineReason({ ...sourced, ingredients: [{ ...hops, loose: "abc", confirmed: true }] })).not.toBeNull();
  });
  it("records nothing pulled only when the brewer confirms no ingredients were used", () => {
    const none = { ...sourced, ingredients: [{ ...hops, packs: "0", loose: "0", confirmed: true }] };
    expect(timelineReason(none)).not.toBeNull();
    expect(timelineReason({ ...none, confirmEmpty: true })).toBeNull();
    expect(timelineReason({ ...sourced, ingredients: [], confirmEmpty: true })).toBeNull();
  });
  it("refuses pulls that together exceed what their source holds, or a source no longer in stock", () => {
    const twice = { ...sourced, ingredients: [{ ...oats, confirmed: true }, { ...oats, key: "oats-2", confirmed: true }] };
    expect(timelineReason(twice)).not.toBeNull();
    expect(timelineReason({ ...sourced, sources: [onHand("ns", "freezer", "f1", "ns-1")] })).not.toBeNull();
  });
  it("turns a confirmed row green only when it reaches plan with a source within stock", () => {
    expect(timelineTone({ ...hops, confirmed: true }, timeline.sources)).toBe("ok");
    expect(timelineTone({ ...chit, confirmed: true }, timeline.sources)).toBe("w");
    expect(timelineTone({ ...hops, confirmed: true }, [])).toBe("w");
    expect(timelineTone({ ...hops, packs: "0", loose: "", confirmed: true }, timeline.sources)).toBe("w");
    expect(timelineTone(hops, timeline.sources)).toBe("");
    expect(timelineTone({ ...hops, packs: "0" }, timeline.sources)).toBe("w");
  });
  it("counts a stage's confirmed ingredients, and says nothing for a stage without any", () => {
    expect(stageProgress([{ ...chit, confirmed: true }, oats])).toBe("1 of 2 confirmed");
    expect(stageProgress([])).toBeUndefined();
  });
  it("says a stage is short in its heading, the only part a phone shows once every pull is confirmed (#2729)", () => {
    expect(stageProgress([{ ...oats, packs: "3", confirmed: true }])).toBe("1 of 1 confirmed · short");
    const second = { ...oats, key: "oats-2", lineId: "oats", packs: "1", confirmed: true };
    expect(stageProgress([{ ...oats, packs: "3", confirmed: true }, second])).toBe("2 of 2 confirmed");
  });
  it("shows the pulled amount of a closed line whenever it differs from plan, over as well as short", () => {
    const lineText = (row: BrewIngredient) => renderToStaticMarkup(createElement(BrewTimelineView, { model: { ...sourced, ingredients: [row] } })).replace(/<[^>]*>/g, "");
    expect(lineText({ ...oats, packs: "5", loose: "0", confirmed: true })).toContain("pulled 5 × 50 lb");
    expect(lineText({ ...oats, packs: "3", loose: "0", confirmed: true })).toContain("pulled 3 × 50 lb");
    expect(lineText({ ...oats, confirmed: true })).not.toContain("pulled 4 × 50 lb");
  });
  it("confirms every ingredient at its current amount", () => {
    const rows = confirmAll([oats, { ...hops, packs: "0", loose: "30" }]);
    expect(rows.map(row => row.confirmed)).toEqual([true, true]);
    expect(rows[1]).toMatchObject({ packs: "0", loose: "30" });
  });
  it("knows whether anything is pulled, which is when the confirm-empty switch hides", () => {
    expect(anyPulled(sourced)).toBe(true);
    expect(anyPulled({ ...sourced, ingredients: [{ ...hops, packs: "0", loose: "" }] })).toBe(false);
    expect(anyPulled({ ...sourced, ingredients: [] })).toBe(false);
  });
});

describe("timeline ingredients pending", () => {
  const pending = { ...timeline, ingredientsPending: true, ingredients: [{ ...chit, packs: "unknown", confirmed: false }], sources: [], process: { knockoutTempF: "66", boilMinutes: "60" } };

  it("records without confirming, validating or posting recipe, Prep or water prefills", () => {
    expect(timelineReason(pending)).toBeNull();
    expect(currentStage(pending)).toBe("knockout");
    const withPrefills = { ...pending, ingredients: [...sourced.ingredients, { ...hops, key: "water", water: true as const }] };
    expect(timelineRecordPayload(withPrefills, "bat-1")).toEqual(["record_brew_day", {
      initialBbl: 22, ingredientsPending: true, process: { knockoutTempF: 66, boilMinutes: 60 },
      batchId: "bat-1", vesselId: "fv1", brewedOn: "2026-10-22",
    }]);
    expect(timelineRecordPayload(pending, "bat-1")[1]).not.toHaveProperty("actuals");
    expect(timelineRecordPayload(pending, "bat-1")[1]).not.toHaveProperty("confirmEmpty");
    expect(timelineReason({ ...pending, ingredientsPending: false })).not.toBeNull();
  });

  it("still requires valid knockout and process, and never accepts a simultaneous zero confirmation", () => {
    const invalid: Partial<BrewTimelineViewModel>[] = [
      { initialBbl: "" }, { initialBbl: "26" }, { initialBbl: "1e1" }, { brewedOn: "2026-02-30" },
      { vesselId: "" }, { process: { knockoutTempF: "300" } }, { process: { targetMashPh: "3.9" } }, { confirmEmpty: true },
    ];
    for (const patch of invalid) expect(timelineReason({ ...pending, ...patch })).not.toBeNull();
    expect(timelineReason({ ...sourced, confirmEmpty: true })).not.toBeNull();
  });

  it("keeps knockout and observations editable without presenting prefills as confirmed use or zero", () => {
    const html = renderToStaticMarkup(createElement(BrewTimelineView, { model: pending, error: "Save refused" }));
    expect(html).toContain("Nothing comes off stock until you reconcile the ingredients here. Packages closed before then stay uncosted.");
    expect(html).toContain('value="22"');
    expect(html).toContain('value="66"');
    expect(html).toContain("Save refused");
    expect(html).not.toContain("Confirm all");
    expect(html).not.toContain("Confirm no ingredients used");
    expect(html).not.toContain("Chit Malt");
    expect(html).not.toContain("of 1 confirmed");
  });

  it("retries the exact pending payload across both brew forms and refuses a mode change or correction while unresolved", () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); },
    };
    const context = { actorId: "brewer", breweryId: "brewery" };
    const [name, input] = timelineRecordPayload(pending, "bat-1");
    const first = beginRecovery(storage, context, "/batches/bat-1", name, input, { requestId: "first", target: "bat-1", exclusiveTarget: true });
    const [retryName, retryInput] = brewRecordPayload({ ...pending, actuals: [{ key: "draft", source: "", stage: "mash", qty: "unknown" }] }, "bat-1");
    const retry = beginRecovery(storage, context, "/batches/bat-1", retryName, retryInput, { target: "bat-1", exclusiveTarget: true });
    expect(retry.resumed).toBe(true);
    expect(retry.attempt.requestId).toBe("first");
    expect(retry.attempt.input).not.toHaveProperty("actuals");
    expect(retry.attempt.input).not.toHaveProperty("confirmEmpty");

    const [normalName, normalInput] = timelineRecordPayload(sourced, "bat-1");
    expect(() => beginRecovery(storage, context, "/batches/bat-1", normalName, normalInput, { target: "bat-1", exclusiveTarget: true })).toThrow("Retry saved request");
    expect(() => beginRecovery(storage, context, "/batches/bat-1", "correct_brew_record", { recordId: "record" }, { target: "bat-1", exclusiveTarget: true })).toThrow("Retry saved request");
    finishRecovery(storage, first.attempt);
    expect(beginRecovery(storage, context, "/batches/bat-1", normalName, normalInput, { requestId: "next", target: "bat-1", exclusiveTarget: true }).resumed).toBe(false);
  });
});

describe("brewTargets", () => {
  const version = { version: 1, mash_schedule: [{ name: "Protein", tempF: 122, minutes: 15 }, { name: "Sacc", tempF: 152, minutes: 45 }],
    mash_temp_f: 152, target_mash_ph: 5.3, pre_boil_bbl: 25, boil_minutes: 60, whirlpool_temp_f: 180, whirlpool_minutes: 20, whirlpool_rest_minutes: 15, knockout_temp_f: 66 };
  it("reads each stage's target from the pinned version", () => {
    expect(brewTargets({ version })).toEqual({ mash: "152 °F · 60 min · pH 5.3", lauter: "pre-boil 25 bbl", boil: "60 min", whirlpool: "180 °F · 20 min · 15 min rest", knockout: "66 °F" });
  });
  it("omits what the version leaves blank, and a stage with nothing set", () => {
    const sparse = { mash_schedule: [], mash_temp_f: null, target_mash_ph: 5.3, pre_boil_bbl: null, boil_minutes: null, whirlpool_temp_f: null, whirlpool_minutes: 20, knockout_temp_f: null };
    expect(brewTargets({ version: sparse })).toEqual({ mash: "pH 5.3", whirlpool: "20 min" });
    expect(brewTargets({ version: { whirlpool_rest_minutes: 15 } })).toEqual({ whirlpool: "15 min rest" });
    expect(brewTargets({})).toEqual({});
  });
});

describe("timelineRecordPayload", () => {
  it("sends starting gravity in Plato across ingredient modes and refuses unreadable input", () => {
    expect(timelineRecordPayload(sourced, "bat-1")[1]).not.toHaveProperty("startingGravityPlato");
    for (const ingredientsPending of [true, false]) {
      const model = { ...sourced, ingredientsPending };
      expect(timelineRecordPayload({ ...model, startingGravity: { text: "12.5", unit: "plato" } }, "bat-1")[1].startingGravityPlato).toBe(12.5);
      expect(timelineRecordPayload({ ...model, startingGravity: { text: "1050", unit: "sg" } }, "bat-1")[1].startingGravityPlato).toBeCloseTo(12.39, 1);
      expect(timelineReason({ ...model, startingGravity: { text: "oops", unit: "sg" } })).toMatch(/starting gravity/);
    }
  });
  it("records each pulled ingredient at its exact source, skipping zero pulls and blank readings", () => {
    const model = { ...sourced, ingredients: [{ ...hops, packs: "0.5", loose: "2" }, { ...chit, packs: "0", loose: "" }, oats], process: { mashWaterGal: "620", targetMashPh: "" } };
    expect(timelineRecordPayload(model, "bat-1")).toEqual(["record_brew_day", {
      batchId: "bat-1", vesselId: "fv1", brewedOn: "2026-10-22", initialBbl: 22, process: { mashWaterGal: 620 }, confirmEmpty: false,
      actuals: [
        { materialId: "ns", locationId: "freezer", binId: "f1", lotId: "ns-1", recipeIngredientId: "ns", stage: "whirlpool", qty: 24 },
        { materialId: "oats", locationId: "dry", binId: "d1", lotId: null, recipeIngredientId: "oats", stage: "mash", qty: 200 },
      ],
    }]);
  });
  it("sends an empty record with the brewer's confirmation", () => {
    expect(timelineRecordPayload({ ...sourced, ingredients: [], confirmEmpty: true }, "bat-1")[1]).toMatchObject({ actuals: [], confirmEmpty: true });
  });
  it("refuses a pulled ingredient with no source rather than drop it", () => {
    expect(() => timelineRecordPayload(timeline, "bat-1")).toThrow("Choose an exact material source");
  });
  it("records a saved pull's amount and source", () => {
    const ingredients = brewIngredients(plan, [pull], sources, 22).filter(row => row.key === "ri-chit");
    expect(timelineRecordPayload({ ...sourced, ingredients }, "bat-1")[1].actuals).toEqual([
      { materialId: "chit", locationId: "malt-room", binId: "a2", lotId: "c-2", recipeIngredientId: "ri-chit", stage: "mash", qty: 210 },
    ]);
  });
});

const plan: BrewPlan = { ingredients: [
  { id: "ri-chit", material_id: "chit", materialName: "Chit Malt", unit: "lb", stage: "mash", per_bbl_qty: 10, purchaseUomFactor: 50 },
  { id: "ri-dry", material_id: "ns", materialName: "Nelson", unit: "lb", stage: "dry_hop", per_bbl_qty: 1 },
  { id: "ri-ns", material_id: "ns", materialName: "Nelson", unit: "lb", stage: "whirlpool", per_bbl_qty: 2, purchaseUomFactor: 44 },
  { id: "ri-ferm", material_id: "yeast", materialName: "Yeast", unit: "each", stage: "fermentation", per_bbl_qty: 0.1 },
  { id: "ri-salt", material_id: "salt", materialName: "Gypsum", unit: "lb", stage: "mash", per_bbl_qty: 0.011364 },
  { id: "ri-dry2", material_id: "citra", materialName: "Citra", unit: "lb", stage: "dry_hop", per_bbl_qty: 1 },
] };
const stock = (material: string, bin: string, lot: string | null): BrewMaterialSource => ({ material_id: material, material_name: material, unit: "lb", location_id: "malt-room", location_name: "Malt room", bin_id: bin, bin_name: bin.toUpperCase(), lot_id: lot, lot_code: lot && lot.toUpperCase(), qty: 1000 });
const sources = [stock("chit", "a1", "c-1"), stock("chit", "a2", "c-2"), stock("ns", "f1", "ns-1")];
const pull: BrewPull = { ...stock("chit", "a2", "c-2"), id: "p1", recipe_ingredient_id: "ri-chit", qty: 210 };

describe("brewIngredients", () => {
  it("keeps the brew-day lines in plan order with the plan scaled exactly and the pack size", () => {
    const rows = brewIngredients(plan, [], sources, 22);
    expect(rows.map(r => [r.key, r.stage, r.plan, r.packSize])).toEqual([["ri-chit", "mash", 220, 50], ["ri-ns", "whirlpool", 44, 44], ["ri-salt", "mash", 0.25, 1]]);
    expect(rows[0]).toMatchObject({ name: "Chit Malt", materialId: "chit", unit: "lb" });
  });
  it("starts at plan with the only matching source, or none when several or no source match", () => {
    const [chit, ns, salt] = brewIngredients(plan, [], sources, 22);
    expect(chit).toMatchObject({ packs: "4", loose: "20", source: null });
    expect(ns).toMatchObject({ packs: "1", loose: "0", source: { lot: "NS-1", bin: "Malt room / F1", materialId: "ns", locationId: "malt-room", binId: "f1", lotId: "ns-1" } });
    expect(salt.source).toBeNull();
  });
  it("starts a line with a saved pull at its amount and exact source", () => {
    const [chit] = brewIngredients(plan, [pull], sources, 22);
    expect(chit).toMatchObject({ plan: 220, packs: "4", loose: "10", source: { lot: "C-2", bin: "Malt room / A2", binId: "a2", lotId: "c-2" } });
  });
  it("starts a line with a saved Prep pull confirmed, so Brew day does not ask again (#1508)", () => {
    const [chit, ns] = brewIngredients(plan, [pull], sources, 22);
    expect(chit.confirmed).toBe(true);
    expect(ns.confirmed).toBeFalsy();
    expect(brewIngredients(plan, [], sources, 22).some(row => row.confirmed)).toBe(false);
  });
  it("shows a saved pull amber on Brew day once the planned barrels outgrow it, and still records it (#2729)", () => {
    const saved = [{ ...pull, qty: 220 }];
    const tone = (plannedBbl: number) => timelineTone(brewIngredients(plan, saved, sources, plannedBbl)[0], sources);
    expect(tone(22)).toBe("ok");
    expect(tone(33)).toBe("w");
    expect(timelineReason({ ...sourced, sources, ingredients: brewIngredients(plan, saved, sources, 33).slice(0, 1) })).toBeNull();
  });
  it("once Prep is saved, starts a line it left off (pulled to zero with no source) at zero", () => {
    const [, ns] = brewIngredients(plan, [pull], sources, 22);
    expect(ns).toMatchObject({ plan: 44, packs: "0", loose: "0" });
  });
});

describe("one ingredient from several sources (#2731)", () => {
  const one = brewIngredients(plan, [], sources, 22)[0];
  const from = (row: BrewIngredient, value: string) => ({ ...row, source: sourceChoices(sources, "chit").find(choice => choice.source!.lotId === value)!.source });
  /** 220 lb of malt: 200 from c-1, the rest from c-2. */
  const first = from({ ...one, packs: "4", loose: "0" }, "c-1");
  const rows = addSource(first, [first, hops]);
  const both = [rows[0], from(rows[1], "c-2"), rows[2]];

  it("adds a row under the line at what is missing from plan, with no source and not confirmed", () => {
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe(first);
    expect(rows[1]).toMatchObject({ lineId: "ri-chit", name: "Chit Malt", packs: "0", loose: "20", source: null, confirmed: false });
    expect(rows[1].key).not.toBe("ri-chit");
    // A third source continues the same line, below the second.
    const third = addSource(rows[1], rows);
    expect(third.map(row => row.lineId)).toEqual([undefined, "ri-chit", "ri-chit", undefined]);
    expect(third[2]).toMatchObject({ packs: "0", loose: "0" });
  });
  it("judges the line by all its rows, and prints the plan on the first row only", () => {
    expect(isShort(first)).toBe(true);
    expect(both.slice(0, 2).map(row => isShort(row, both))).toEqual([false, false]);
    expect(both.slice(0, 2).map(row => pullTone(row, both, sources))).toEqual(["ok", "ok"]);
    expect(pullTone(rows[1], rows, sources)).toBe("w");
    expect(pullDetail(both[0])).toContain("plan 220 lb");
    expect(pullDetail(both[1])).toBe("C-2 · Malt room / A2");
    expect(both.map(row => rowTitle(row, both))).toEqual(["Chit Malt", "Chit Malt · source 2", "Nelson"]);
  });
  it("always prints an added row's amount on Brew day, since it has no plan of its own", () => {
    const all = [{ ...both[0], packs: "0" }, { ...both[1], packs: "4", loose: "20" }];
    const text = renderToStaticMarkup(createElement(BrewTimelineView, { model: { ...sourced, sources, ingredients: all } })).replace(/<[^>]*>/g, "");
    expect(text).toContain("Chit Malt · source 2pulled 4 × 50 lb + 20 lb · C-2 · Malt room / A2");
  });
  it("offers a row only the sources its line does not use yet", () => {
    expect(rowChoices(both[0], both, sources).map(choice => choice.source!.lotId)).toEqual(["c-1"]);
    expect(rowChoices(rows[1], rows, sources).map(choice => choice.source!.lotId)).toEqual(["c-2"]);
  });
  it("offers another source while the stock has one the line does not use, even after its own lot ran out", () => {
    const leftOver = sources.filter(source => source.lot_id !== "c-1");
    expect(canAddSource(first, [first], leftOver)).toBe(true);
    expect(canAddSource(both[1], both, leftOver)).toBe(false);
  });
  it("saves and records each row against the same recipe line at its own source", () => {
    const lines = [{ recipeIngredientId: "ri-chit", lotId: "c-1", qty: 200 }, { recipeIngredientId: "ri-chit", lotId: "c-2", qty: 20 }];
    expect(brewPullsPayload({ title: "", vesselId: "", vessels: [], later: [], ingredients: both.slice(0, 2) }).lines).toMatchObject(lines);
    const model = { ...sourced, sources, ingredients: confirmAll(both.slice(0, 2)) };
    expect(timelineReason(model)).toBeNull();
    expect(timelineRecordPayload(model, "bat-1")[1].actuals).toMatchObject(lines);
  });
  it("starts a line from every saved pull", () => {
    const saved = brewIngredients(plan, [{ ...pull, id: "p0", lot_id: "c-1", lot_code: "C-1", bin_id: "a1", qty: 200 }, { ...pull, qty: 20 }], sources, 22).filter(row => row.materialId === "chit");
    expect(saved.map(row => [row.key, row.lineId, row.source?.lotId, row.packs, row.loose, row.confirmed])).toEqual([
      ["ri-chit", undefined, "c-1", "4", "0", true], ["ri-chit:1", "ri-chit", "c-2", "0", "20", true],
    ]);
  });
  it("warns on Prep when the rows ask a source for more than it holds, without withholding Done pulling", () => {
    const over = from({ ...one, packs: "21" }, "c-1"); // 1070 lb of 1000
    expect(pullTone(over, [over], sources)).toBe("w");
    expect(prepReason({ title: "", vesselId: "", vessels: [], later: [], sources, ingredients: [over] })).toBeNull();
    // Stock is unknown without sources.
    expect(pullTone(over)).toBe("ok");
  });
  it("names the ingredient that does not fit its source", () => {
    const over = { ...oats, packs: "7", confirmed: true };
    expect(timelineReason({ ...sourced, ingredients: [over, { ...hops, confirmed: true }] })).toBe("Still needed: a smaller pull or another source for Rolled Oats.");
    expect(timelineReason({ ...sourced, sources: [], ingredients: confirmAll([oats, hops]) })).toBe("Still needed: a smaller pull or another source for 2 items.");
  });
});

describe("waterAdditionRows", () => {
  const water: BrewPlan = { waterAdditions: [
    { id: "wa-gyp", material_id: "gyp", materialName: "Gypsum", qty: 40, unit: "g", stage: "mash", baseUnit: "lb" },
    { id: "wa-cacl", material_id: "cacl", materialName: "Calcium chloride", qty: 2, unit: "oz", stage: "sparge", baseUnit: "g" },
    { id: "wa-salt", material_id: "salt", materialName: "Kettle salt", qty: 10, unit: "g", stage: "kettle", baseUnit: "g" },
    { id: "wa-acid", material_id: "acid", materialName: "Lactic acid", qty: 5, unit: "mL", stage: "mash", baseUnit: "lb" },
  ] };
  const gypsum = { ...stock("gyp", "d1", null), unit: "lb" };

  it("scales before stock conversion, including reminders, without changing the frozen recipe", () => {
    const plan = { version: { batch_bbl: 15, pre_boil_bbl: 17, mash_water_gal: 400, sparge_water_gal: 250 },
      waterAdditions: [{ ...water.waterAdditions![0], qty: 120, baseUnit: "g" }, ...water.waterAdditions!.slice(1)] };
    const source = { ...gypsum, unit: "g" };
    const { rows, reminders, planned } = waterAdditionRows(plan, [source], 10);
    expect(planned.map(row => [row.materialName, row.qty, row.unit, row.stage])).toEqual([
      ["Gypsum", 80, "g", "mash"], ["Calcium chloride", 1.3333, "oz", "sparge"],
      ["Kettle salt", 6.6667, "g", "kettle"], ["Lactic acid", 3.3333, "mL", "mash"],
    ]);
    const prepModel = { ...prep, waterAdditions: planned };
    expect(prepReason(prepModel)).toBeNull();
    expect(brewPullsPayload(prepModel)).toEqual(brewPullsPayload(prep));
    const html = renderToStaticMarkup(createElement(BrewPrepView, { model: prepModel }));
    for (const [name, amount] of [["Gypsum", "80 g planned"], ["Calcium chloride", "1.3333 oz planned"], ["Kettle salt", "6.6667 g planned"], ["Lactic acid", "3.3333 mL planned"]]) {
      expect(html).toContain(name);
      expect(html).toContain(amount);
    }
    expect(rows.map(row => row.plan)).toEqual([80, 37.7994, 6.6667]);
    expect(reminders[0].qty).toBe(3.3333);
    expect(timelineRecordPayload({ ...sourced, sources: [source], ingredients: [{ ...rows[0], confirmed: true }] }, "bat-1")[1].actuals)
      .toMatchObject([{ materialId: "gyp", qty: 80 }]);
    expect(brewTargets(plan, 10)).toEqual({ mash: "266.67 gal", lauter: "sparge 166.67 gal · pre-boil 11.333 bbl" });
    expect(brewTargets(plan)).toEqual({ lauter: "pre-boil 17 bbl" });
    expect(plan.waterAdditions[0].qty).toBe(120);
  });

  it("marks an unscaled water plan on Prep and its printed page without blocking pulls", () => {
    const model: BrewPrepViewModel = { ...prep, unscaledWater: true, waterAdditions: waterAdditionRows(water, [], 10).planned };
    const html = renderToStaticMarkup(createElement(BrewPrepView, { model }));
    expect(html).toContain("No recipe batch size: water, salts and pre-boil volume are not scaled.");
    expect(html).toContain("40 g planned");
    expect(prepReason(model)).toBeNull();
    expect(brewPullsPayload(model)).toEqual(brewPullsPayload(prep));
  });

  it("makes each planned addition a confirmable row in its base unit, under the stage that takes it (#1508)", () => {
    const { rows } = waterAdditionRows(water, [gypsum], 10);
    expect(rows.map(r => [r.key, r.name, r.stage, r.plan, r.unit, r.packs, r.loose, r.water, r.confirmed])).toEqual([
      ["wa-gyp", "Gypsum", "mash", 0.0882, "lb", "0.0882", "0", true, undefined],
      ["wa-cacl", "Calcium chloride", "mash", 56.699, "g", "56.699", "0", true, undefined],
      ["wa-salt", "Kettle salt", "boil", 10, "g", "10", "0", true, undefined],
    ]);
    expect(rows[0].source).toMatchObject({ materialId: "gyp", binId: "d1", lotId: null });
    expect(rows[1].source).toBeNull();
  });
  it("leaves an addition whose unit cannot become its base unit as a reminder", () => {
    expect(waterAdditionRows(water, [], 10).reminders.map(r => r.materialName)).toEqual(["Lactic acid"]);
    expect(waterAdditionRows({}, [], 10)).toEqual({ rows: [], reminders: [], planned: [] });
  });
  it("records a confirmed water row as an actual with no recipe line", () => {
    const [gyp] = waterAdditionRows(water, [gypsum], 10).rows;
    expect(timelineRecordPayload({ ...sourced, sources: [...sourced.sources!, gypsum], ingredients: [{ ...gyp, confirmed: true }] }, "bat-1")[1].actuals).toEqual([
      { materialId: "gyp", locationId: "malt-room", binId: "d1", lotId: null, stage: "mash", qty: 0.0882 },
    ]);
  });
});

describe("sourceChoices", () => {
  it("offers only the line's material, labelled by lot, bin and what is on hand", () => {
    const untracked = { ...stock("chit", "a3", null), qty: 12.5 };
    expect(sourceChoices([...sources, untracked], "chit").map(c => [c.value, c.label])).toEqual([
      ["chit/malt-room/a1/c-1", "C-1 · Malt room / A1 · 1000 lb available"],
      ["chit/malt-room/a2/c-2", "C-2 · Malt room / A2 · 1000 lb available"],
      ["chit/malt-room/a3/", "Untracked · Malt room / A3 · 12.5 lb available"],
    ]);
    expect(sourceChoices(sources, "salt")).toEqual([]);
  });
  it("gives the source a picked choice sets on the line", () => {
    const [, second] = sourceChoices(sources, "chit");
    expect(second.source).toEqual({ lot: "C-2", bin: "Malt room / A2", materialId: "chit", locationId: "malt-room", binId: "a2", lotId: "c-2" });
    expect(timelineReason({ ...timeline, sources: [...timeline.sources!, ...sources], ingredients: [{ ...chit, source: second.source, confirmed: true }, { ...hops, confirmed: true }] })).toBeNull();
  });
});

describe("cellarPlanRows", () => {
  const stages = [{ name: "Primary", kind: "primary", tempF: 68, days: 4 }, { name: "Cold crash", kind: "cold crash", tempF: 34, days: 1 }];
  const malt = { id: "malt", material_id: "malt", materialName: "Pale malt", unit: "lb", stage: "mash", per_bbl_qty: 45 } as const;
  const dryHop = { id: "dh", material_id: "citra", materialName: "Citra", unit: "lb", stage: "dry_hop", per_bbl_qty: 1.2, timing_minutes: 4 * 1440 } as const;
  const cellar: BrewPlan = { version: { fermentation_schedule: stages }, ingredients: [malt, dryHop] };

  it("lists each fermentation stage, then each later line with its day, rate and total", () => {
    expect(cellarPlanRows(cellar, 14.6)).toEqual([
      ["Primary", "68 °F · 4 days"],
      ["Cold crash", "34 °F · 1 day"],
      ["Citra", "Dry hop · day 4 · 1.2 lb / bbl · 17.5 lb for 14.6 bbl"],
    ]);
  });
  it("leaves the day off a line with no timing", () => {
    const untimed = { ...dryHop, timing_minutes: null };
    expect(cellarPlanRows({ ingredients: [untimed] }, 10)).toEqual([["Citra", "Dry hop · 1.2 lb / bbl · 12 lb for 10 bbl"]]);
    expect(cellarPlanRows({ ingredients: [{ ...untimed, timing_minutes: undefined }] }, 10)).toEqual([["Citra", "Dry hop · 1.2 lb / bbl · 12 lb for 10 bbl"]]);
  });
  it("prints no total at zero or NaN barrels", () => {
    for (const bbl of [0, Number.NaN]) expect(cellarPlanRows({ ingredients: [dryHop] }, bbl)).toEqual([["Citra", "Dry hop · day 4 · 1.2 lb / bbl"]]);
  });
  it("reads None when the plan has no later lines, keeping any stages", () => {
    expect(cellarPlanRows({}, 14.6)).toEqual([["Additions", "None"]]);
    expect(cellarPlanRows({ version: { fermentation_schedule: stages.slice(0, 1) }, ingredients: [malt] }, 14.6)).toEqual([["Primary", "68 °F · 4 days"], ["Additions", "None"]]);
  });
});

const prep: BrewPrepViewModel = { title: "BAT-1", vesselId: "fv1", vessels: [], ingredients: [hops, oats], later: [] };

describe("prepReason", () => {
  it("saves when every line has a source", () => {
    expect(prepReason(prep)).toBeNull();
  });
  it("refuses an unsourced line unless it is pulled to zero", () => {
    expect(prepReason({ ...prep, ingredients: [hops, chit] })).not.toBeNull();
    expect(prepReason({ ...prep, ingredients: [hops, { ...chit, packs: "0", loose: "" }] })).toBeNull();
  });
  it("refuses negative or non-numeric amounts", () => {
    expect(prepReason({ ...prep, ingredients: [{ ...hops, packs: "-1" }] })).not.toBeNull();
    expect(prepReason({ ...prep, ingredients: [{ ...hops, loose: "abc" }] })).not.toBeNull();
  });
  it.each([{ sources: [] }, { sources }])("does not claim all-zero unsourced pulls can be saved, even without stock", ({ sources }) => {
    const ingredients = [chit, hops].map(row => ({ ...row, source: null, packs: "0", loose: "" }));
    expect(prepReason({ ...prep, ingredients, sources })).toBe("Prep cannot save zero pulls without a source. Choose a source for one line, or use Brew day to enter and record zero ingredients.");
  });
  it("still saves all-zero pulls when one line has an exact source, and recipes with no pull lines", () => {
    expect(prepReason({ ...prep, ingredients: [{ ...hops, packs: "0", loose: "" }, { ...chit, packs: "0", loose: "" }] })).toBeNull();
    expect(prepReason({ ...prep, ingredients: [] })).toBeNull();
  });
  it("names one unsourced line, and counts several instead of listing each (#1508)", () => {
    expect(prepReason({ ...prep, ingredients: [hops, chit] })).toBe("Still needed: a source for Chit Malt.");
    const malts = ["a", "b", "c"].map(key => ({ ...chit, key, name: `Malt ${key}` }));
    expect(prepReason({ ...prep, ingredients: [hops, ...malts] })).toBe("Still needed: a source for 3 items.");
  });
});

describe("needsSource", () => {
  it("marks a line pulled above zero with no source, so the reason can jump to the first (#1508)", () => {
    expect([hops, chit, oats].find(needsSource)?.key).toBe("chit");
    expect(needsSource({ ...chit, packs: "0", loose: "" })).toBe(false);
  });
});

describe("noStockNote", () => {
  it("names, once, each unsourced material with no stock to choose from (#1508)", () => {
    const nelson = { ...chit, key: "nelson", name: "Nelson", materialId: "nelson" };
    expect(noStockNote({ ...prep, ingredients: [hops, chit, nelson], sources: [] })).toBe("No stock to choose a source from for Chit Malt and Nelson.");
    expect(noStockNote({ ...prep, ingredients: [hops, chit], sources: [onHand("chit", "malt", "a4", "c-1")] })).toBeNull();
    // Without sources (the inventory), stock is unknown, so nothing is said.
    expect(noStockNote({ ...prep, ingredients: [chit] })).toBeNull();
  });
});

describe("brewPullsPayload", () => {
  it("sends only sourced lines at their pulled amount, and a blank vessel as null", () => {
    expect(brewPullsPayload({ ...prep, vesselId: "", ingredients: [{ ...hops, packs: "0.5", loose: "2" }, { ...chit, packs: "0", loose: "" }, oats] })).toEqual({
      vesselId: null,
      lines: [
        { recipeIngredientId: "ns", materialId: "ns", locationId: "freezer", binId: "f1", lotId: "ns-1", qty: 24 },
        { recipeIngredientId: "oats", materialId: "oats", locationId: "dry", binId: "d1", lotId: null, qty: 200 },
      ],
    });
    expect(brewPullsPayload(prep).vesselId).toBe("fv1");
  });
});

describe("openBrewTab", () => {
  it("opens the tab ?tab= names", () => {
    expect(openBrewTab("prep", true)).toBe("prep");
    expect(openBrewTab("brew-day", false)).toBe("brew-day");
  });
  it("otherwise opens Brew day once Prep pulls are saved, else Prep", () => {
    expect(openBrewTab(undefined, true)).toBe("brew-day");
    expect(openBrewTab(undefined, false)).toBe("prep");
    expect(openBrewTab("other", false)).toBe("prep");
  });
});

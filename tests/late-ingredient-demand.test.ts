// Planning's demand for ingredients that go in after brew day: a brewed, open
// batch keeps its dry hops, fermentation and packaging additions in
// material_requirements until they are recorded or the batch is completed.
import { beforeEach, describe, expect, it } from "vitest";
import { makeBrewery, makeStaffCtx, seedLocation, seedMaterial, seedMovement } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Ingredient = { materialId: string; perBblQty: number; stage: string };
type Requirement = { material_id: string; required: number; short: number; needed_by: string | null; out_of_reach: boolean };

let brewer: Ctx, owner: Ctx, warehouse: Ctx;
let location: { id: string; binId: string };
let malt: string, hop: string;

beforeEach(async () => {
  const brewery = await makeBrewery();
  [brewer, owner, warehouse] = await Promise.all((["brewer", "admin", "warehouse"] as const).map(role => makeStaffCtx(brewery.id, role)));
  location = await seedLocation(brewery.id);
  malt = await seedMaterial(brewery.id, { name: "Pale malt", category: "malt" });
  hop = await seedMaterial(brewery.id, { name: "Riwaka", category: "hop" });
});

const stock = (materialId: string, qty: number) =>
  seedMovement(brewer.breweryId, { materialId, qty, locationId: location.id, binId: location.binId, createdBy: brewer.userId });
const tank = async () => (await runCommand("upsert_vessel", { name: `FV ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 100 }, owner) as { id: string }).id;

async function recipe(...ingredients: Ingredient[]) {
  const { id: recipeId } = await runCommand("create_recipe", { name: `Recipe ${crypto.randomUUID()}` }, brewer) as { id: string };
  return (await runCommand("create_recipe_version", { recipeId, ingredients, brewhouseEfficiency: 0.75, yeastAttenuation: 0.8,
    mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }] }, brewer) as { id: string }).id;
}
const schedule = async (recipeVersionId: string, plannedBbl = 22) =>
  (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl, recipeVersionId }, brewer) as { id: string }).id;

/** Records a brew day that confirms no brew-day ingredients, unless `turn` says otherwise. */
async function brew(batchId: string, turn: Record<string, unknown> = {}) {
  const vesselId = await tank();
  const { record, occupancy } = await runCommand("record_brew_day",
    { batchId, vesselId, initialBbl: 22, brewedOn: "2026-10-01", actuals: [], confirmEmpty: true, ...turn }, brewer) as { record: { id: string }; occupancy: { id: string } };
  return { batchId, vesselId, recordId: record.id, occupancyId: occupancy.id };
}
const pending = { ingredientsPending: true, actuals: undefined, confirmEmpty: undefined };
const add = (occupancyId: string, qty: number, materialId = hop, stage = "dry_hop") => runCommand("record_batch_addition", { occupancyId, materialId, stage, qty }, brewer);

const requirement = async (materialId = hop, ctx = brewer) =>
  (await runCommand("get_material_requirements", {}, ctx) as Requirement[]).find(row => row.material_id === materialId);
const required = async (materialId = hop) => (await requirement(materialId))?.required;

describe("ingredients still to go in after brew day", () => {
  it("keeps the shortage of two batches that share one batch's hops, before and after each brew", async () => {
    await stock(hop, 44);
    const version = await recipe({ materialId: malt, perBblQty: 60, stage: "mash" }, { materialId: hop, perBblQty: 2, stage: "dry_hop" });
    const first = await schedule(version), second = await schedule(version);
    expect(await requirement()).toMatchObject({ required: 88, short: 44 });

    const brewed = await brew(first);
    for (const ctx of [brewer, warehouse, owner]) expect(await requirement(hop, ctx)).toMatchObject({ required: 88, short: 44 });
    expect(await required(malt)).toBe(1320);

    // Recorded use leaves the shelf and the need together.
    await add(brewed.occupancyId, 44);
    expect(await requirement()).toMatchObject({ required: 44, short: 44 });
    // Once every batch is brewed the need has no date, so nothing marks it out of reach.
    await brew(second);
    expect(await requirement()).toMatchObject({ required: 44, short: 44, needed_by: null, out_of_reach: false });
  });

  it("needs what each batch has left, and one batch's extra never covers another", async () => {
    await stock(hop, 200);
    const version = await recipe({ materialId: hop, perBblQty: 1, stage: "dry_hop" }, { materialId: hop, perBblQty: 1, stage: "fermentation" });
    const first = await brew(await schedule(version)), second = await brew(await schedule(version));
    await add(first.occupancyId, 30);
    expect(await required()).toBe(58);
    await add(first.occupancyId, 30, hop, "other");
    expect(await required()).toBe(44);
    await add(second.occupancyId, 44);
    expect(await requirement()).toBeUndefined();
  });

  it("asks for nothing more when a per-barrel rate rounds above the whole unit that went in", async () => {
    const kief = await seedMaterial(brewer.breweryId, { name: "Hop kief", category: "hop", uom: "each" });
    await stock(kief, 1);
    // 1 / 22, as the recipe stores it: 22 bbl needs 1.00001.
    const { occupancyId } = await brew(await schedule(await recipe({ materialId: kief, perBblQty: 0.045455, stage: "dry_hop" })));
    expect(await required(kief)).toBe(1);
    await add(occupancyId, 1, kief);
    expect(await requirement(kief)).toBeUndefined();
  });

  it("counts every turn at its corrected knockout, and brew-day use of the same hop does not cover the dry hop", async () => {
    await stock(hop, 200);
    const whirlpool = { materialId: hop, stage: "whirlpool", locationId: location.id, binId: location.binId, qty: 22 };
    const version = await recipe({ materialId: hop, perBblQty: 1, stage: "whirlpool" }, { materialId: hop, perBblQty: 2, stage: "dry_hop" });
    const first = await brew(await schedule(version, 44), { actuals: [whirlpool], confirmEmpty: undefined });
    expect(await required()).toBe(44);
    await brew(first.batchId, { vesselId: first.vesselId, brewedOn: "2026-10-02" });
    expect(await required()).toBe(88);
    // The turn's sheet also had 10 lb of dry hop; the correction after it takes that back.
    const correct = async (recordId: string, initialBbl: number, actuals: unknown[]) =>
      (await runCommand("correct_brew_record", { recordId, reason: "Sheet arrived", initialBbl, actuals }, brewer) as { record: { id: string } }).record.id;
    const corrected = await correct(first.recordId, 20, [whirlpool, { ...whirlpool, stage: "dry_hop", qty: 10 }]);
    expect(await required()).toBe(74);
    await correct(corrected, 20, [whirlpool]);
    expect(await required()).toBe(84);
  });

  it("counts a pending turn's brew-day ingredients and its later ones once each", async () => {
    const version = await recipe({ materialId: malt, perBblQty: 60, stage: "mash" }, { materialId: hop, perBblQty: 1, stage: "whirlpool" }, { materialId: hop, perBblQty: 2, stage: "dry_hop" });
    const { recordId } = await brew(await schedule(version), pending);
    expect([await required(malt), await required()]).toEqual([1320, 66]);
    await runCommand("correct_brew_record", { recordId, reason: "Sheet arrived", initialBbl: 22, actuals: [], confirmEmpty: true }, brewer);
    expect([await required(malt), await required()]).toEqual([undefined, 44]);
  });

  it("moves the need with the beer when a split starts another batch, and stops when a batch is completed", async () => {
    const fruit = await seedMaterial(brewer.breweryId, { name: "Mango", category: "adjunct" });
    const source = await brew(await schedule(await recipe({ materialId: hop, perBblQty: 2, stage: "dry_hop" })));
    const split = await schedule(await recipe({ materialId: fruit, perBblQty: 10, stage: "fermentation" }), 10);
    const moved = await runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: await tank(), volumeBbl: 8, lossBbl: 1, toBatchId: split }, brewer) as { to_occupancy: { id: string } };
    // 14 of the 22 bbl stay with the source; the split is needed at the 8 bbl it took, not its plan.
    expect([await required(), await required(fruit)]).toEqual([28, 80]);
    // A move between a batch's own tanks changes neither.
    await runCommand("record_cellar_transfer", { fromOccupancyId: moved.to_occupancy.id, toVesselId: await tank(), volumeBbl: 3, lossBbl: 0 }, brewer);
    expect([await required(), await required(fruit)]).toEqual([28, 80]);

    await runCommand("complete_batch", { batchId: source.batchId, confirmInTankBbl: 13 }, brewer);
    expect([await requirement(), await required(fruit)]).toEqual([undefined, 80]);
  });
});

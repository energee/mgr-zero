// tests/recipe-base.test.ts — a final beer's recipe starts from a base recipe
// (docs/plans/recipe-base.md): the link and its rules, a final recipe's
// cellar-only versions, the recipe a split picks, and set_batch_recipe.
import { beforeAll, describe, expect, it } from "vitest";
import { makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMaterial, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

let breweryId: string;
let ctx: Ctx;
let owner: Ctx;
let malt: string;
let fruit: string;
let baseId: string;
let baseVersionId: string;

const unique = (label: string) => `${label} ${crypto.randomUUID()}`;
const recipe = (input: object, actor = ctx) => runCommand("create_recipe", input, actor) as Promise<{ id: string; base_recipe_id: string | null }>;
const brewDayVersion = (recipeId: string) => runCommand("create_recipe_version", {
  recipeId, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
  mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }],
}, ctx) as Promise<{ id: string }>;
const fruitLine = () => ({ materialId: fruit, perBblQty: 60, stage: "fermentation" });
const finalVersion = (recipeId: string, extra: object = {}) =>
  runCommand("create_recipe_version", { recipeId, ingredients: [fruitLine()], ...extra }, ctx) as Promise<{ id: string; mash_schedule: unknown[] }>;
const brand = async () => (await seedCatalog(breweryId, { product: unique("Brand"), sku: unique("Case"), bblPerUnit: 0.01 })).brandId;
const tank = () => runCommand("upsert_vessel", { name: unique("FV"), kind: "fermenter", capacityBbl: 100 }, owner) as Promise<{ id: string }>;
/** A batch of the base recipe brewed into its own tank. */
async function brewBase() {
  const batch = await runCommand("schedule_batch", { recipeVersionId: baseVersionId, plannedOn: "2026-09-01", plannedBbl: 20 }, ctx) as { id: string };
  const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: (await tank()).id, initialBbl: 20, brewedOn: "2026-09-01" }, ctx) as { occupancy: { id: string } };
  return { batchId: batch.id, occupancyId: day.occupancy.id };
}
const split = async (fromOccupancyId: string, intendedBrandId: string, recipeVersionId?: string) =>
  (await runCommand("split_batch", { fromOccupancyId, toVesselId: (await tank()).id, volumeBbl: 6, intendedBrandId, recipeVersionId }, ctx) as { batch: { id: string; recipe_version_id: string | null } }).batch;
const batchRecipe = (batchId: string) => sql(`select coalesce(recipe_version_id::text, 'null') from batches where id='${batchId}'`, true)[0];

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  ctx = await makeStaffCtx(breweryId, "brewer");
  owner = await makeStaffCtx(breweryId, "admin");
  malt = await seedMaterial(breweryId, { name: unique("Malt"), category: "malt", extractPotential: 1.037 });
  fruit = await seedMaterial(breweryId, { name: unique("Fruit"), category: "other" });
  baseId = (await recipe({ name: unique("Sour base") })).id;
  baseVersionId = (await brewDayVersion(baseId)).id;
});

describe("a recipe's base", () => {
  it("is stored by create_recipe, and set or cleared by set_recipe_base before any version is saved", async () => {
    const final = await recipe({ name: unique("Final"), baseRecipeId: baseId });
    expect(final.base_recipe_id).toBe(baseId);
    const cleared = await runCommand("set_recipe_base", { recipeId: final.id, baseRecipeId: null }, ctx) as { base_recipe_id: string | null };
    expect(cleared.base_recipe_id).toBeNull();
    const set = await runCommand("set_recipe_base", { recipeId: final.id, baseRecipeId: baseId }, ctx) as { base_recipe_id: string | null };
    expect(set.base_recipe_id).toBe(baseId);
  });

  it("refuses the recipe itself and another brewery's recipe", async () => {
    const lone = await recipe({ name: unique("Lone") });
    await expect(runCommand("set_recipe_base", { recipeId: lone.id, baseRecipeId: lone.id }, ctx)).rejects.toThrow("a recipe cannot start from itself");
    const other = await makeStaffCtx((await makeBrewery()).id, "brewer");
    const foreign = await recipe({ name: unique("Foreign") }, other);
    await expect(recipe({ name: unique("Final"), baseRecipeId: foreign.id })).rejects.toThrow("base recipe not found");
  });

  it("goes one level only, from either side", async () => {
    const final = await recipe({ name: unique("Final"), baseRecipeId: baseId });
    await expect(recipe({ name: unique("Second level"), baseRecipeId: final.id })).rejects.toThrow("a base recipe cannot itself start from a base");
    const other = await recipe({ name: unique("Other base") });
    await expect(runCommand("set_recipe_base", { recipeId: baseId, baseRecipeId: other.id }, ctx)).rejects.toThrow(/saved versions|start from this one/);
    const parent = await recipe({ name: unique("Parent") });
    await recipe({ name: unique("Child"), baseRecipeId: parent.id });
    await expect(runCommand("set_recipe_base", { recipeId: parent.id, baseRecipeId: other.id }, ctx)).rejects.toThrow("other recipes start from this one");
  });

  it("cannot change once the recipe has a version", async () => {
    const final = await recipe({ name: unique("Final"), baseRecipeId: baseId });
    await finalVersion(final.id);
    await expect(runCommand("set_recipe_base", { recipeId: final.id, baseRecipeId: null }, ctx)).rejects.toThrow("a recipe with saved versions cannot change its base");
  });
});

describe("a final recipe's version", () => {
  let finalId: string;
  beforeAll(async () => { finalId = (await recipe({ name: unique("Final"), baseRecipeId: baseId })).id; });

  it("saves with only what goes in after knockout: no mash, efficiency or attenuation", async () => {
    const version = await finalVersion(finalId, { fermentationSchedule: [{ name: "On fruit", kind: "secondary", tempF: 68, days: 10 }] });
    expect(version.mash_schedule).toEqual([]);
  });

  it("refuses a mash step, a boil, water and a brew-day ingredient", async () => {
    await expect(finalVersion(finalId, { mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }] })).rejects.toThrow("a recipe that starts from a base has no brew day");
    await expect(finalVersion(finalId, { boilMinutes: 60 })).rejects.toThrow("a recipe that starts from a base has no brew day");
    await expect(finalVersion(finalId, { water: { mashGal: 100 } })).rejects.toThrow("a recipe that starts from a base has no brew day");
    await expect(finalVersion(finalId, { ingredients: [fruitLine(), { materialId: malt, perBblQty: 60, stage: "mash" }] }))
      .rejects.toThrow("a recipe that starts from a base takes only additions after knockout");
  });

  it("leaves a recipe without a base on today's rules", async () => {
    await expect(runCommand("create_recipe_version", { recipeId: baseId, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, ingredients: [fruitLine()] }, ctx))
      .rejects.toThrow("a recipe version needs a mash schedule");
    await expect(runCommand("create_recipe_version", { recipeId: baseId, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], ingredients: [fruitLine()] }, ctx))
      .rejects.toThrow("a recipe version needs brewhouse efficiency and yeast attenuation");
  });

  it("takes no efficiency or attenuation", async () => {
    await expect(finalVersion(finalId, { brewhouseEfficiency: 0.75, yeastAttenuation: 0.78 })).rejects.toThrow("a recipe that starts from a base has no brew day");
  });

  it("cannot be scheduled for a brew day", async () => {
    const version = await finalVersion(finalId);
    await expect(runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn: "2026-09-01", plannedBbl: 6 }, ctx))
      .rejects.toThrow("a recipe that starts from a base is not brewed");
  });
});

describe("the recipe of a split batch", () => {
  it("is the latest version of the one recipe that brews the new batch's brand", async () => {
    const source = await brewBase();
    const brandId = await brand();
    const final = await recipe({ brandId, baseRecipeId: baseId });
    await finalVersion(final.id);
    const latest = await finalVersion(final.id);
    expect((await split(source.occupancyId, brandId)).recipe_version_id).toBe(latest.id);
  });

  it("is none when no recipe, or more than one, brews the brand; a given version wins", async () => {
    const source = await brewBase();
    const brandId = await brand();
    expect((await split(source.occupancyId, brandId)).recipe_version_id).toBeNull();
    const [first, second] = await Promise.all([recipe({ brandId, name: unique("A") }), recipe({ brandId, name: unique("B"), baseRecipeId: baseId })]);
    await brewDayVersion(first.id);
    const chosen = await finalVersion(second.id);
    expect((await split(source.occupancyId, brandId)).recipe_version_id).toBeNull();
    expect((await split(source.occupancyId, brandId, chosen.id)).recipe_version_id).toBe(chosen.id);
  });

  it("set_batch_recipe changes it on a batch that started from a transfer, and not on a brewed, completed or cancelled one", async () => {
    const source = await brewBase();
    const brandId = await brand();
    const started = await split(source.occupancyId, brandId, baseVersionId);
    const final = await recipe({ brandId, baseRecipeId: baseId });
    const version = await finalVersion(final.id);
    await runCommand("set_batch_recipe", { batchId: started.id, recipeVersionId: version.id }, ctx);
    expect(batchRecipe(started.id)).toBe(version.id);

    const set = (batchId: string) => runCommand("set_batch_recipe", { batchId, recipeVersionId: baseVersionId }, ctx);
    await expect(set(source.batchId)).rejects.toThrow("a brewed batch keeps the recipe it was brewed from");
    await runCommand("complete_batch", { batchId: started.id, confirmInTankBbl: 6 }, ctx);
    await expect(set(started.id)).rejects.toThrow("a completed or cancelled batch cannot change its recipe");
    const cancelled = await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 6 }, ctx) as { id: string };
    await runCommand("cancel_batch", { batchId: cancelled.id }, ctx);
    await expect(set(cancelled.id)).rejects.toThrow("a completed or cancelled batch cannot change its recipe");
  });

  it("set_batch_recipe gives a planned batch its recipe, and drops Prep pulls only when the recipe changes (#2729)", async () => {
    const planned = await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 6 }, ctx) as { id: string };
    const day = async () => await runCommand("get_brew_day_plan", { batchId: planned.id }, ctx) as { plan: { ingredients: { id: string; material_id: string }[] }; pulls: unknown[] };
    expect((await day()).plan.ingredients).toEqual([]);
    await runCommand("set_batch_recipe", { batchId: planned.id, recipeVersionId: baseVersionId }, ctx);
    const { plan } = await day();
    expect(plan.ingredients).toMatchObject([{ material_id: malt }]);

    const location = await seedLocation(breweryId);
    await runCommand("save_batch_pulls", { batchId: planned.id, vesselId: null, lines: [
      { recipeIngredientId: plan.ingredients[0].id, materialId: malt, locationId: location.id, binId: location.binId, lotId: null, qty: 360 },
    ] }, ctx);
    await runCommand("set_batch_recipe", { batchId: planned.id, recipeVersionId: baseVersionId }, ctx);
    expect((await day()).pulls).toHaveLength(1);

    const other = await recipe({ name: unique("Other beer") });
    await runCommand("set_batch_recipe", { batchId: planned.id, recipeVersionId: (await brewDayVersion(other.id)).id }, ctx);
    expect((await day()).pulls).toEqual([]);

    const final = await recipe({ name: unique("Final"), baseRecipeId: baseId });
    await expect(runCommand("set_batch_recipe", { batchId: planned.id, recipeVersionId: (await finalVersion(final.id)).id }, ctx))
      .rejects.toThrow("a recipe that starts from a base is not brewed; split it from a batch of its base");
  });

  it("set_batch_recipe gives a planned batch the recipe's latest version when the caller names an older one (#2729)", async () => {
    const planned = await runCommand("schedule_batch", { plannedOn: "2026-09-01", plannedBbl: 6 }, ctx) as { id: string };
    const picked = await recipe({ name: unique("Picked") });
    const older = await brewDayVersion(picked.id), latest = await brewDayVersion(picked.id);
    await runCommand("set_batch_recipe", { batchId: planned.id, recipeVersionId: older.id }, ctx);
    expect(batchRecipe(planned.id)).toBe(latest.id);
  });

  it("set_batch_recipe refuses a batch brewed before brew records existed: its tank opened with a knockout", async () => {
    const legacy = await brewBase();
    sql(`set session_replication_role = replica; delete from brew_records where batch_id='${legacy.batchId}'`);
    expect(sql(`select count(*) from brew_records where batch_id='${legacy.batchId}'`, true)[0]).toBe("0");
    await expect(runCommand("set_batch_recipe", { batchId: legacy.batchId, recipeVersionId: baseVersionId }, ctx))
      .rejects.toThrow("a brewed batch keeps the recipe it was brewed from");
  });
});

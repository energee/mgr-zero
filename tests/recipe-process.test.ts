// tests/recipe-process.test.ts — the recipe process spec (issue #278): a
// version carries its mash and fermentation schedules, whirlpool/knockout/
// pre-boil scalars, water profiles and water additions; mash_temp_f is
// filled from the saccharification rest so recipe-gravity's input survives.
import { beforeAll, describe, expect, it } from "vitest";
import { makeBrewery, makeStaffCtx, seedMaterial, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import { packEntryFields, totalEntry } from "@/lib/mgr/recipe-process-view";
import { batchSize, packRounding } from "@/lib/mgr/recipe-view";
import "@/lib/commands/all";

let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let malt: string, gypsum: string, recipeId: string, targetId: string;

const mash = [
  { name: "Mash-in", kind: "infusion", tempF: 104, minutes: 15 },
  { name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 },
  { name: "Mash-out", kind: "direct heat", tempF: 168, minutes: 10 },
];
const fermentation = [
  { name: "Primary", kind: "primary", tempF: 68, days: 4 },
  { name: "Cold crash", kind: "cold crash", tempF: 34, days: 2 },
];

beforeAll(async () => {
  const b = await makeBrewery();
  ctx = await makeStaffCtx(b.id, "brewer");
  malt = await seedMaterial(b.id, { name: "Pale Ale Malt", category: "malt", extractPotential: 1.037 });
  gypsum = await seedMaterial(b.id, { name: "Gypsum", category: "other", uom: "g" });
  recipeId = ((await runCommand("create_recipe", { name: "Hazy IPA" }, ctx)) as { id: string }).id;
  targetId = ((await runCommand("upsert_water_profile", { name: "Hazy target", calciumPpm: 110, magnesiumPpm: 10, sodiumPpm: 15, sulfatePpm: 90, chloridePpm: 180, bicarbonatePpm: 40 }, ctx)) as { id: string }).id;
});

describe("recipe process spec", () => {
  it.each([[8.5217, 8.522], [4.0005, 4.001]])("saves packs, a total and Round at the stored size for %s bbl", async (batchBbl, stored) => {
    const recipe = await runCommand("create_recipe", { name: `Pack size ${batchBbl}` }, ctx) as { id: string };
    const pack = { factor: 55, unit: "lb", packName: "bag" as const };
    const size = batchSize(String(batchBbl));
    const bags = packEntryFields("4", { ...pack, batchBbl: size });
    const total = packEntryFields("220", totalEntry("lb", size));
    const [down] = packRounding({ ...pack, perBbl: 240 / batchBbl }, size)!.choices;
    const ingredients = [bags, total, { perBblQty: down.perBbl, basis: down.basis }].map(line => ({
      materialId: malt, stage: "mash", perBblQty: Number(line.perBblQty), basis: line.basis,
    }));
    await runCommand("create_recipe_version", { recipeId: recipe.id, mashSchedule: mash, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, process: { batchBbl }, ingredients }, ctx);
    const saved = await runCommand("get_recipe", { recipeId: recipe.id }, ctx);
    expect(saved).toMatchObject({ version: { batch_bbl: stored }, ingredients: Array(3).fill({
      per_bbl_qty: Number((220 / stored).toFixed(6)), basis: { qty: 220, bbl: stored },
    }) });
  });

  it.each([
    [550.00001, 150, 3.666667, ["basis", "qty"], /four decimal/],
    [220, 8.5217, 25.815536, ["basis", "bbl"], /three decimal/],
    [550, 150, 3.6667, ["perBblQty"], /per barrel/],
    [550, 0.0001, 1, ["basis", "bbl"], /three decimal/],
  ] as const)("rejects an invalid basis of %s at %s bbl before writing", async (qty, bbl, perBblQty, path, message) => {
    await expect(runCommand("create_recipe_version", {
      recipeId, mashSchedule: mash, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: malt, stage: "mash", perBblQty, basis: { qty, bbl } }],
    }, ctx)).rejects.toMatchObject({ status: 400, code: "invalid_input", issues: [
      { path: ["ingredients", 0, ...path], message: expect.stringMatching(message) },
    ] });
  });

  it("writes the schedules, process scalars, water and additions with the version", async () => {
    const v = (await runCommand("create_recipe_version", {
      recipeId, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, boilMinutes: 60,
      mashSchedule: mash, fermentationSchedule: fermentation,
      process: { preBoilBbl: 12.5, whirlpoolMinutes: 20, whirlpoolTempF: 180, whirlpoolRestMinutes: 15, knockoutTempF: 66 },
      water: { targetProfileId: targetId, mashGal: 9.5, spargeGal: 12, targetMashPh: 5.35, additions: [{ materialId: gypsum, qty: 4, unit: "g", stage: "mash" }, { materialId: gypsum, qty: 2, unit: "g", stage: "sparge" }] },
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }],
    }, ctx)) as { id: string; version: number; mash_temp_f: number; pre_boil_bbl: number; target_water_profile_id: string };
    expect(v).toMatchObject({ version: 1, mash_temp_f: 152, pre_boil_bbl: 12.5, target_water_profile_id: targetId });

    const got = (await runCommand("get_recipe", { recipeId }, ctx)) as { version: { mash_schedule: unknown; fermentation_schedule: unknown; whirlpool_minutes: number; knockout_temp_f: number; mash_water_gal: number }; waterAdditions: { material_id: string; qty: number; unit: string; stage: string }[]; ogPlato: number | null };
    expect(got.version).toMatchObject({ mash_schedule: mash, fermentation_schedule: fermentation, whirlpool_minutes: 20, knockout_temp_f: 66, mash_water_gal: 9.5 });
    expect(got.waterAdditions).toEqual([{ material_id: gypsum, qty: 4, unit: "g", stage: "mash" }, { material_id: gypsum, qty: 2, unit: "g", stage: "sparge" }]);
    expect(got.ogPlato).not.toBeNull();
  });

  it("a mash schedule with no rest in range leaves mash_temp_f null; an empty schedule or the old shape is refused", async () => {
    const v = (await runCommand("create_recipe_version", {
      recipeId, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, mashSchedule: [{ name: "Mash-out", kind: "direct heat", tempF: 168, minutes: 10 }],
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }],
    }, ctx)) as { mash_temp_f: number | null; fermentation_schedule: unknown[] };
    expect(v.mash_temp_f).toBeNull();
    expect(v.fermentation_schedule).toEqual([]);
    await expect(runCommand("create_recipe_version", { recipeId, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, mashSchedule: [], ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }] }, ctx)).rejects.toThrow("a recipe version needs a mash schedule");
    await expect(runCommand("create_recipe_version", { recipeId, mashTempF: 152, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }] }, ctx)).rejects.toThrow("a recipe version needs a mash schedule");
  });

  it("get_recipe returns ingredients in brewing order, whatever order they were typed", async () => {
    const hop = await seedMaterial(ctx.breweryId, { name: "Order hop", category: "hop" });
    const line = (stage: string, timingMinutes?: number) => ({ materialId: stage === "mash" ? malt : hop, perBblQty: 1, stage, timingMinutes });
    const { id: orderRecipe } = (await runCommand("create_recipe", { name: "Brewing order" }, ctx)) as { id: string };
    await runCommand("create_recipe_version", {
      recipeId: orderRecipe, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, boilMinutes: 60, mashSchedule: mash, fermentationSchedule: fermentation,
      ingredients: [line("dry_hop", 2 * 1440), line("fermentation"), line("boil"), line("boil", 10), line("dry_hop", 1440), line("boil", 60), line("mash")],
    }, ctx);
    const { ingredients } = (await runCommand("get_recipe", { recipeId: orderRecipe }, ctx)) as { ingredients: { stage: string; timing_minutes: number | null }[] };
    expect(ingredients.map((i) => [i.stage, i.timing_minutes])).toEqual([
      ["mash", null], ["boil", 60], ["boil", 10], ["boil", null], ["fermentation", null], ["dry_hop", 1440], ["dry_hop", 2880],
    ]);
  });

  it("keeps a version immutable: the additions table has no update path", () => {
    expect(sql(`select count(*) from pg_policies where tablename = 'recipe_water_additions' and cmd in ('UPDATE','DELETE')`)).toEqual(["0"]);
  });
});

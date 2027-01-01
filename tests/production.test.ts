// tests/production.test.ts — recipes and their immutable versions: a version
// snapshots materials.extract_potential onto every ingredient, so editing the
// material later never moves an old version's predicted gravity. get_recipe
// computes OG/FG/ABV in TypeScript (lib/recipe-gravity.ts), never in SQL. Alpha
// acid freezes the same way, and IBU comes only from lib/recipe-ibu.ts.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedMaterial, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import { recipeGravity, sgToPlato } from "@/lib/recipe-gravity";
import { recipeIbu, type RecipeIbu } from "@/lib/recipe-ibu";
import "@/lib/commands/all";

let b: { id: string };
let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let owner: Awaited<ReturnType<typeof makeStaffCtx>>;
let malt: string;
let hop: string;

// A boil hop without extract potential contributes no gravity.
beforeAll(async () => {
  b = await makeBrewery();
  ctx = await makeStaffCtx(b.id, "brewer");
  owner = await makeStaffCtx(b.id, "admin");
  malt = await seedMaterial(b.id, { name: "Pale Ale Malt", category: "malt", extractPotential: 1.037 });
  hop = await seedMaterial(b.id, { name: "Citra", category: "hop" });
});

describe("recipes and immutable versions", () => {
  it("freezes a hop's alpha acid on each version, so a material edit moves no saved version", async () => {
    const alphaHop = await seedMaterial(b.id, { name: "Frozen alpha hop", category: "hop", alphaAcid: 12.5 });
    const recipe = (await runCommand("create_recipe", { name: "Frozen alpha IPA" }, ctx)) as { id: string };
    const version = () => runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }, { materialId: alphaHop, perBblQty: 1, stage: "boil", timingMinutes: 60 }],
    }, ctx) as Promise<{ id: string }>;
    const snapshots = async (id: string) => (await admin.from("recipe_ingredients").select("alpha_snapshot").eq("recipe_version_id", id).order("sort")).data;

    const v1 = await version();
    await admin.from("materials").update({ alpha_acid: 9 }).eq("id", alphaHop);
    const v2 = await version();

    expect(await snapshots(v1.id)).toEqual([{ alpha_snapshot: null }, { alpha_snapshot: 12.5 }]);
    expect(await snapshots(v2.id)).toEqual([{ alpha_snapshot: null }, { alpha_snapshot: 9 }]);

    // get_recipe reads the version's frozen value, not the material's current 9%.
    const first = (await runCommand("get_recipe", { recipeId: recipe.id, version: 1 }, ctx)) as { ogPlato: number; ibu: RecipeIbu };
    const hopLine = { name: "Frozen alpha hop", category: "hop", stage: "boil", perBblQty: 1, unit: "lb", timingMinutes: 60 };
    expect(first.ibu).toEqual(recipeIbu({ ogPlato: first.ogPlato, lines: [{ ...hopLine, alphaAcid: 12.5 }] }));
    expect(first.ibu).not.toEqual(recipeIbu({ ogPlato: first.ogPlato, lines: [{ ...hopLine, alphaAcid: 9 }] }));
  });

  it("uses the gravity before whirlpool sugar for boil hops, but includes the sugar in OG", async () => {
    const grain = await seedMaterial(b.id, { name: "Pilsner", category: "malt", extractPotential: 1.037 });
    const bittering = await seedMaterial(b.id, { name: "Magnum", category: "hop", alphaAcid: 12 });
    const sugar = await seedMaterial(b.id, { name: "Dextrose", category: "adjunct", extractPotential: 1.044 });
    const recipe = await runCommand("create_recipe", { name: "Whirlpool IPA" }, ctx) as { id: string };
    const ogPlato = sgToPlato(1 + (60 * 37 * 0.75 + 5 * 44) / 31 / 1000);
    for (const [stage, ibu] of [["whirlpool", 103], ["boil", 97]] as const) {
      await runCommand("create_recipe_version", {
        recipeId: recipe.id, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
        brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
        ingredients: [
          { materialId: grain, perBblQty: 60, stage: "mash" },
          { materialId: bittering, perBblQty: 1, stage: "boil", timingMinutes: 60 },
          { materialId: sugar, perBblQty: 5, stage },
        ],
      }, ctx);
      const saved = await runCommand("get_recipe", { recipeId: recipe.id }, ctx);
      expect(saved).toMatchObject({ ogPlato: expect.closeTo(ogPlato, 6), ibu: { kind: "estimate", ibu } });
    }
  });

  it("get_recipe names the hop that has no alpha acid, and has no IBU before a version exists", async () => {
    const recipe = (await runCommand("create_recipe", { name: "No alpha IPA" }, ctx)) as { id: string };
    const empty = (await runCommand("get_recipe", { recipeId: recipe.id }, ctx)) as { ibu: RecipeIbu };
    expect(empty.ibu).toEqual({ kind: "none", reason: "no predicted OG" });

    await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }, { materialId: hop, perBblQty: 1, stage: "whirlpool" }],
    }, ctx);
    const got = (await runCommand("get_recipe", { recipeId: recipe.id }, ctx)) as { ibu: RecipeIbu };
    expect(got.ibu).toEqual({ kind: "gaps", gaps: [{ name: "Citra", reason: "no alpha acid" }] });
  });

  it("creates a recipe, then two versions whose ingredients snapshot extract potential", async () => {
    const recipe = (await runCommand("create_recipe", { name: "Flagship IPA", note: "house pale" }, ctx)) as { id: string };
    expect(recipe.id).toBeTruthy();

    const v1 = (await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, boilMinutes: 60,
      ingredients: [
        { materialId: malt, perBblQty: 60, stage: "mash" },
        { materialId: hop, perBblQty: 1.5, stage: "boil", timingMinutes: 60 },
      ],
    }, ctx)) as { id: string; version: number };
    expect(v1.version).toBe(1);

    // The malt's potential changes after v1 is saved; v1 must not follow it.
    await admin.from("materials").update({ extract_potential: 1.02 }).eq("id", malt);

    const v2 = (await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 150, minutes: 60 }], brewhouseEfficiency: 0.8, yeastAttenuation: 0.8,
      ingredients: [{ materialId: malt, perBblQty: 70, stage: "mash" }],
    }, ctx)) as { id: string; version: number };
    expect(v2.version).toBe(2);

    const v1Rows = await admin.from("recipe_ingredients")
      .select("material_id, per_bbl_qty, stage, extract_snapshot").eq("recipe_version_id", v1.id).order("sort");
    expect(v1Rows.data).toEqual([
      { material_id: malt, per_bbl_qty: 60, stage: "mash", extract_snapshot: 1.037 },
      { material_id: hop, per_bbl_qty: 1.5, stage: "boil", extract_snapshot: null },
    ]);

    const v2Rows = await admin.from("recipe_ingredients").select("extract_snapshot").eq("recipe_version_id", v2.id);
    expect(v2Rows.data).toEqual([{ extract_snapshot: 1.02 }]);

    // get_recipe answers with the latest version and the gravity that
    // recipeGravity predicts from exactly those snapshots.
    const got = (await runCommand("get_recipe", { recipeId: recipe.id }, ctx)) as {
      recipe: { id: string; name: string };
      version: { id: string; version: number };
      ingredients: { material_id: string; extract_snapshot: number | null }[];
      ogPlato: number; fgPlato: number; abv: number;
    };
    expect(got.recipe).toMatchObject({ id: recipe.id, name: "Flagship IPA" });
    expect(got.version).toMatchObject({ id: v2.id, version: 2 });
    const expected = recipeGravity({
      brewhouseEfficiency: 0.8, yeastAttenuation: 0.8,
      ingredients: [{ perBblQty: 70, extractPotential: 1.02, stage: "mash", unit: "lb" }],
    });
    expect({ ogPlato: got.ogPlato, fgPlato: got.fgPlato, abv: got.abv }).toEqual(expected);

    const listed = (await runCommand("list_recipes", {}, ctx)) as { id: string }[];
    expect(listed.map((r) => r.id)).toContain(recipe.id);
  });

  it("lists the latest saved batch size, including no size and no saved copy", async () => {
    const recipe = await runCommand("create_recipe", { name: "Scheduling sizes" }, ctx) as { id: string };
    const listed = async () => {
      const recipes = await runCommand("list_recipes", { q: "Scheduling sizes" }, ctx) as { id: string; batch_bbl: number | null }[];
      return recipes.find(r => r.id === recipe.id)!;
    };
    expect((await listed()).batch_bbl).toBeNull();
    const save = (batchBbl?: number) => runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
      brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }], process: { batchBbl },
    }, ctx);
    await save(30);
    expect(Number((await listed()).batch_bbl)).toBe(30);
    await save(15);
    expect(Number((await listed()).batch_bbl)).toBe(15);
    await save();
    expect((await listed()).batch_bbl).toBeNull();
  });

  it("list_recipes q matches the recipe name in the query, with % and _ literal (#994)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "brewer");
    for (const name of ["Hazy 100% IPA", "West_Coast", "WestXCoast"]) await runCommand("create_recipe", { name }, own);
    const names = async (q: string) => ((await runCommand("list_recipes", { q }, own)) as { name: string }[]).map((r) => r.name);
    expect(await names("west")).toEqual(["West_Coast", "WestXCoast"]);
    expect(await names("100%")).toEqual(["Hazy 100% IPA"]);
    expect(await names("t_c")).toEqual(["West_Coast"]);
    expect(await names("nothing")).toEqual([]);
  });

  it("list_recipes sort newest lists the most recently added recipe first, alphabetical by default", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "brewer");
    for (const name of ["Bock", "Amber", "Cream ale"]) await runCommand("create_recipe", { name }, own);
    const names = async (input: object) => ((await runCommand("list_recipes", input, own)) as { name: string }[]).map((r) => r.name);
    expect(await names({ sort: "newest" })).toEqual(["Cream ale", "Amber", "Bock"]);
    expect(await names({})).toEqual(["Amber", "Bock", "Cream ale"]);
  });

  it("list_recipes q treats * as literal text (#1029)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "brewer");
    for (const name of ["Plain Pils", "Star*Gazer"]) await runCommand("create_recipe", { name }, own);
    const names = async (q: string) => ((await runCommand("list_recipes", { q }, own)) as { name: string }[]).map((r) => r.name);
    expect(await names("*")).toEqual(["Star*Gazer"]);
    expect(await names("r*g")).toEqual(["Star*Gazer"]);
    expect(await names(".")).toEqual([]);
  });

  it("keeps the latest copy of a rarely edited recipe beside a long version history", async () => {
    const frequent = await runCommand("create_recipe", { name: "Many copies A" }, ctx) as { id: string };
    const rare = await runCommand("create_recipe", { name: "Many copies B" }, ctx) as { id: string };
    sql(`insert into public.recipe_versions (brewery_id, recipe_id, version, created_by)
      select '${b.id}', '${frequent.id}', n, '${ctx.userId}' from generate_series(1,1001) n;
      insert into public.recipe_versions (brewery_id, recipe_id, version, created_by)
      values ('${b.id}', '${rare.id}', 1, '${ctx.userId}')`);
    for (const input of [{}, { q: "Many copies" }]) {
      expect(await runCommand("list_recipes", input, ctx)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: frequent.id, latest_version: 1001 }),
        expect.objectContaining({ id: rare.id, latest_version: 1, latest_version_id: expect.any(String) }),
      ]));
    }
  });

  it("get_recipe returns the requested older version and lists all versions", async () => {
    const recipe = await runCommand("create_recipe", { name: "History IPA" }, ctx) as { id: string };
    const historyMalt = await seedMaterial(b.id, { name: "History malt", category: "malt", extractPotential: 1.037 });
    const input = {
      recipeId: recipe.id, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
      ingredients: [{ materialId: historyMalt, perBblQty: 60, stage: "mash" }],
      water: { additions: [{ materialId: hop, qty: 2, unit: "g", stage: "mash" }] },
      note: "Original",
    };
    const first = await runCommand("create_recipe_version", input, ctx) as { id: string };
    // A cut version cannot be edited, so impossible process values are refused up front (#1478).
    for (const bad of [
      { process: { whirlpoolTempF: 5000 } }, { process: { knockoutTempF: -300 } },
      { mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 400, minutes: 60 }] },
      { boilMinutes: 60, ingredients: [{ materialId: hop, perBblQty: 1, stage: "boil", timingMinutes: 90 }] },
      { ingredients: [{ materialId: hop, perBblQty: 1, stage: "boil", timingMinutes: -5 }] },
      { ingredients: [{ materialId: hop, perBblQty: 1, stage: "dry_hop", timingMinutes: 121 * 1440 }] },
      { ingredients: [{ materialId: hop, perBblQty: 1, stage: "dry_hop", timingMinutes: 100 }] },
    ]) {
      await expect(runCommand("create_recipe_version", { ...input, ...bad }, ctx)).rejects.toMatchObject({ status: 400 });
    }
    const long = [{ name: "Primary", kind: "primary", tempF: 68, days: 30 }, { name: "Barrel", kind: "conditioning", tempF: 55, days: 150 }];
    const aged = await runCommand("create_recipe", { name: "Barrel-aged IPA" }, ctx) as { id: string };
    await runCommand("create_recipe_version", { ...input, recipeId: aged.id, fermentationSchedule: long, ingredients: [...input.ingredients, { materialId: hop, perBblQty: 1, stage: "dry_hop", timingMinutes: 150 * 1440 }] }, ctx);
    const second = await runCommand("create_recipe_version", {
      ...input, note: "Revised", ingredients: [{ materialId: hop, perBblQty: 1, stage: "boil" }],
      water: { additions: [] },
    }, ctx) as { id: string };
    const older = await runCommand("get_recipe", { recipeId: recipe.id, version: 1 }, ctx);
    expect(older).toMatchObject({
      version: { id: first.id, version: 1, note: "Original" }, versions: [2, 1],
      ingredients: [{ material_id: historyMalt, per_bbl_qty: 60 }],
      waterAdditions: [{ material_id: hop, qty: 2 }],
    });
    expect(older).toMatchObject(recipeGravity({
      brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ perBblQty: 60, extractPotential: 1.037, stage: "mash", unit: "lb" }],
    })!);
    expect(await runCommand("get_recipe", { recipeId: recipe.id }, ctx)).toMatchObject({
      version: { id: second.id, version: 2, note: "Revised" }, versions: [2, 1],
      ingredients: [{ material_id: hop }], waterAdditions: [],
    });
    await expect(runCommand("get_recipe", { recipeId: recipe.id, version: 3 }, ctx))
      .rejects.toMatchObject({ status: 404, code: "not_found" });
    for (const version of [0, -1, 1.5, "1"]) {
      await expect(runCommand("get_recipe", { recipeId: recipe.id, version }, ctx))
        .rejects.toMatchObject({ code: "invalid_input" });
    }
    const other = await makeStaffCtx((await makeBrewery()).id, "brewer");
    await expect(runCommand("get_recipe", { recipeId: recipe.id, version: 1 }, other))
      .rejects.toMatchObject({ status: 404, code: "not_found" });
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("get_recipe", { recipeId: recipe.id, version: 1 }, sales))
      .rejects.toMatchObject({ status: 403 });
  });

  it("lists no versions before the first save, without inventing a requested version", async () => {
    const recipe = await runCommand("create_recipe", { name: "Not brewed yet" }, ctx) as { id: string };
    expect(await runCommand("get_recipe", { recipeId: recipe.id }, ctx)).toMatchObject({
      version: null, versions: [], ingredients: [], waterAdditions: [],
    });
    await expect(runCommand("get_recipe", { recipeId: recipe.id, version: 1 }, ctx))
      .rejects.toMatchObject({ status: 404, code: "not_found" });
  });

  // The recipe version editor needs a name to show beside each ingredient
  // row; this is the query it reads that from.
  it("lists materials alphabetically for the ingredient picker", async () => {
    const listed = (await runCommand("list_materials", {}, ctx)) as { id: string; name: string; category: string }[];
    const names = listed.map((m) => m.name);
    expect(names).toContain("Pale Ale Malt");
    expect(names).toContain("Citra");
    expect(names).toEqual([...names].sort());
  });

  it("refuses an efficiency or attenuation outside (0,1]", async () => {
    const recipe = (await runCommand("create_recipe", { name: "Fraction check" }, ctx)) as { id: string };
    const bad = (v: Record<string, number>) => runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }], ...v,
    }, ctx);
    await expect(bad({ brewhouseEfficiency: 75 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(bad({ yeastAttenuation: 0 })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("saves the batch size a copy is written for, leaves it empty when not given, and refuses 0", async () => {
    const recipe = (await runCommand("create_recipe", { name: "Batch size IPA" }, ctx)) as { id: string };
    const save = (process?: Record<string, number>) => runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: malt, perBblQty: 60, stage: "mash" }], process,
    }, ctx) as Promise<{ batch_bbl: number | null }>;
    const batchBbl = async (version?: number) => ((await runCommand("get_recipe", { recipeId: recipe.id, version }, ctx)) as { version: { batch_bbl: number | null } }).version.batch_bbl;

    expect(Number((await save({ batchBbl: 22 })).batch_bbl)).toBe(22);
    expect(Number(await batchBbl())).toBe(22);
    // Each copy carries its own: the next one is saved without a batch size and does not inherit 22.
    expect((await save({ preBoilBbl: 24 })).batch_bbl).toBeNull();
    expect(await batchBbl()).toBeNull();
    expect(Number(await batchBbl(1))).toBe(22);

    for (const bad of [0, -5, 10_000_000]) await expect(save({ batchBbl: bad })).rejects.toMatchObject({ code: "invalid_input" });
    // Past the command's own check: the column refuses a zero batch from any writer.
    const { error } = await ctx.db.rpc("create_recipe_version", {
      p_brewery: ctx.breweryId, p_recipe: recipe.id, p_mash_schedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }],
      p_fermentation_schedule: [], p_process: { batch_bbl: 0 }, p_brewhouse_efficiency: 0.75, p_yeast_attenuation: 0.78, p_boil_minutes: null,
      p_target_ibu: null, p_note: null, p_ingredients: [{ material_id: malt, per_bbl_qty: 60, stage: "mash", timing_minutes: null }], p_request_id: crypto.randomUUID(),
    });
    expect(error?.message).toMatch(/recipe_versions_batch_bbl_check/);
  });

  it("keeps targets off recipe_versions: gravity is predicted, never stored", () => {
    expect(sql(`select column_name from information_schema.columns
      where table_schema='public' and table_name='recipe_versions'
        and column_name in ('target_og_plato','target_fg_plato','target_abv') order by 1`)).toEqual([]);
  });
});

describe("brew turns (#807)", () => {
  it("allows a new-period turn after the first turn's period was filed", async () => {
    const vessel = await runCommand("upsert_vessel", { name: "FV period turns", kind: "fermenter", capacityBbl: 20 }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-09-30", plannedBbl: 20 }, ctx) as { id: string };
    const firstInput = { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-09-30" };
    await runCommand("record_brew_day", firstInput, ctx);
    await admin.from("report_filings").insert({ brewery_id: b.id, jurisdiction: "TTB", period_start: "2026-09-01", period_end: "2026-09-30", figures: {}, filed_at: "2026-10-01T12:00:00Z", filed_by: ctx.userId }).throwOnError();
    await runCommand("record_brew_day", { ...firstInput, brewedOn: "2026-10-01" }, ctx);
    const occupancy = await admin.from("vessel_occupancies").select("initial_bbl").eq("batch_id", batch.id).single().throwOnError();
    expect(occupancy.data!.initial_bbl).toBe(20);
  });
  it("records two turns into one open tank and replays each without adding volume", async () => {
    const vessel = await runCommand("upsert_vessel", {
      name: "FV double batch", kind: "fermenter", capacityBbl: 20,
    }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", {
      plannedOn: "2026-10-01", plannedBbl: 20,
    }, ctx) as { id: string };
    const firstInput = {
      actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id,
      initialBbl: 10, brewedOn: "2026-10-01",
    };
    const secondInput = { ...firstInput, brewedOn: "2026-10-02" };
    const firstRequest = crypto.randomUUID();
    const secondRequest = crypto.randomUUID();
    const firstExecution = { requestId: firstRequest, correlationId: firstRequest };
    const secondExecution = { requestId: secondRequest, correlationId: secondRequest };
    const first = await runCommand("record_brew_day", firstInput, ctx, firstExecution);
    const second = await runCommand("record_brew_day", secondInput, ctx, secondExecution);

    expect(await runCommand("record_brew_day", firstInput, ctx, firstExecution)).toEqual(first);
    expect(await runCommand("record_brew_day", secondInput, ctx, secondExecution)).toEqual(second);
    const occupancies = await admin.from("vessel_occupancies")
      .select("id, vessel_id, initial_bbl, ended_at").eq("batch_id", batch.id).throwOnError();
    expect(occupancies.data).toEqual([
      expect.objectContaining({ vessel_id: vessel.id, initial_bbl: 20, ended_at: null }),
    ]);
    const day = await runCommand("get_brew_day", { batchId: batch.id }, ctx) as {
      batch: { brewed_on: string };
    };
    expect(day.batch.brewed_on).toBe("2026-10-01");
    const records = await runCommand("get_brew_record", { batchId: batch.id }, ctx) as {
      records: { turn: number; initial_bbl: number; occupancy_id: string; corrects_id: string | null; brewed_on: string }[];
    };
    expect(records.records).toHaveLength(2);
    expect(records.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ turn: 1, initial_bbl: 10, occupancy_id: occupancies.data![0].id, corrects_id: null, brewed_on: "2026-10-01" }),
      expect.objectContaining({ turn: 2, initial_bbl: 10, occupancy_id: occupancies.data![0].id, corrects_id: null, brewed_on: "2026-10-02" }),
    ]));
  });
});

// Vessels, scheduling and the brew day. A batch is scheduled before it is
// brewed and may carry no brand: identity is only required at packaging
// (§16.9). `record_brew_day` is the one call that stamps brewed_on and opens
// the vessel occupancy, so a batch can never be brewed into nowhere.
describe("vessels, scheduling and brew day", () => {
  let fv: string;

  it("creates and renames a vessel, and lists it", async () => {
    const v = (await runCommand("upsert_vessel", { name: "FV1", kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
    expect(v.id).toBeTruthy();
    fv = v.id;

    const renamed = (await runCommand("upsert_vessel",
      { id: fv, name: "FV-1", kind: "fermenter", capacityBbl: 31 }, owner)) as { id: string; name: string; capacity_bbl: number };
    expect(renamed).toMatchObject({ id: fv, name: "FV-1", capacity_bbl: 31 });

    const listed = (await runCommand("list_vessels", {}, ctx)) as { id: string; name: string }[];
    expect(listed.filter((r) => r.id === fv)).toEqual([expect.objectContaining({ name: "FV-1" })]);
  });

  it("schedules a batch with no brand, brews it into the fermenter, and refuses a second brew there", async () => {
    const batch = (await runCommand("schedule_batch",
      { plannedOn: "2026-10-01", plannedBbl: 30, note: "no brand yet" }, ctx)) as { id: string; intended_brand_id: string | null };
    expect(batch.intended_brand_id).toBeNull();

    const listed = (await runCommand("list_batches", {}, ctx)) as {
      id: string; brand_name: string | null; recipe_name: string | null;
      planned_on: string; brewed_on: string | null; closed_at: string | null; vessel_name: string | null;
    }[];
    expect(listed.find((r) => r.id === batch.id))
      .toMatchObject({ brand_name: null, recipe_name: null, planned_on: "2026-10-01", brewed_on: null, closed_at: null, vessel_name: null });

    await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: fv, initialBbl: 29.5, brewedOn: "2026-10-01" }, ctx);

    const day = (await runCommand("get_brew_day", { batchId: batch.id }, ctx)) as {
      batch: { id: string; brewed_on: string };
      occupancy: { id: string; initial_bbl: number; vessel_name: string } | null;
    };
    expect(day.batch).toMatchObject({ id: batch.id, brewed_on: "2026-10-01" });
    expect(day.occupancy).toMatchObject({ initial_bbl: 29.5, vessel_name: "FV-1" });

    // Another turn cannot exceed this tank's remaining capacity.
    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: fv, initialBbl: 10, brewedOn: "2026-10-02" }, ctx)).rejects.toThrow(/capacity|holds|fit/i);

    // Nor can a second batch move into a vessel whose occupancy is still open.
    const second = (await runCommand("schedule_batch", { plannedOn: "2026-10-02", plannedBbl: 30 }, ctx)) as { id: string };
    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: second.id, vesselId: fv, initialBbl: 30, brewedOn: "2026-10-02" }, ctx)).rejects.toThrow(/occupied/);

    // list_batches shows the open vessel on the brewed batch.
    const after = (await runCommand("list_batches", {}, ctx)) as { id: string; vessel_name: string | null }[];
    expect(after.find((r) => r.id === batch.id)?.vessel_name).toBe("FV-1");
  });
});

// #488: a brew day recorded 25 bbl into a 20 bbl fermenter and Cellar showed
// "25 / 20 bbl". Knockout volume can never exceed vessels.capacity_bbl.
describe("brew day refuses more than the vessel holds", () => {
  it("refuses 25 bbl into a 20 bbl fermenter, leaves the batch unbrewed, and accepts a full 20", async () => {
    const vessel = (await runCommand("upsert_vessel", { name: "FV-CAP20", kind: "fermenter", capacityBbl: 20 }, owner)) as { id: string };
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 25 }, ctx)) as { id: string };

    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 25, brewedOn: "2026-10-01" }, ctx))
      .rejects.toThrow(/FV-CAP20 holds 20 bbl/);
    const refused = (await runCommand("get_brew_day", { batchId: batch.id }, ctx)) as {
      batch: { brewed_on: string | null }; occupancy: unknown;
    };
    expect(refused.batch.brewed_on).toBeNull();
    expect(refused.occupancy).toBeNull();

    await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 20, brewedOn: "2026-10-01" }, ctx);
    const day = (await runCommand("get_brew_day", { batchId: batch.id }, ctx)) as { occupancy: { initial_bbl: number } | null };
    expect(day.occupancy).toMatchObject({ initial_bbl: 20 });
  });
});

// A backdated brew day is the case `ended_at is null` misses: the vessel is
// empty *now*, but the day being recorded falls inside a stretch it was full.
// The pre-check uses the same range predicate as the gist exclusion, so this
// reports `occupied` rather than dying on the raw constraint name.
describe("brew day overlaps a closed occupancy", () => {
  it("refuses a backdated brew inside a closed stretch, and allows one after it", async () => {
    const vessel = (await runCommand("upsert_vessel", { name: "FV-BACKDATE", kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
    const first = (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 30 }, ctx)) as { id: string };
    await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: first.id, vesselId: vessel.id, initialBbl: 30, brewedOn: "2026-10-01" }, ctx);

    // record_cellar_transfer closes an occupancy at now(), never at a chosen
    // past instant (even with transferredOn, #1970), so a *backdated* close is still a direct update: the
    // vessel needs to read as empty from 10-05 on.
    sql(`update vessel_occupancies set ended_at = timestamptz '2026-10-05'
         where batch_id = '${first.id}' and ended_at is null`, true);

    const backdated = (await runCommand("schedule_batch", { plannedOn: "2026-10-03", plannedBbl: 30 }, ctx)) as { id: string };
    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: backdated.id, vesselId: vessel.id, initialBbl: 30, brewedOn: "2026-10-03" }, ctx))
      .rejects.toThrow(/occupied/);

    // A brew day after the stretch closed is fine, and leaves brewed_on unset
    // on the batch that was refused above.
    await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: backdated.id, vesselId: vessel.id, initialBbl: 28, brewedOn: "2026-10-06" }, ctx);
    const day = (await runCommand("get_brew_day", { batchId: backdated.id }, ctx)) as {
      batch: { brewed_on: string }; occupancy: { initial_bbl: number } | null;
    };
    expect(day.batch.brewed_on).toBe("2026-10-06");
    expect(day.occupancy).toMatchObject({ initial_bbl: 28 });
  });

  // #434: emptying and refilling a tank on the same day is a normal cycle. The
  // transfer closes FV1 at now(), so a brew day dated today must open its
  // occupancy after that instant, not at midnight, or the ranges overlap.
  it("brews into a vessel emptied earlier the same day", async () => {
    // "Today" is the brewery's local day, the window record_brew_day uses.
    const [today] = sql(`select (now() at time zone timezone)::date::text from breweries where id = '${b.id}'`, true);
    const vessel = (await runCommand("upsert_vessel", { name: "FV-SAMEDAY", kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
    const brite = (await runCommand("upsert_vessel", { name: "BR-SAMEDAY", kind: "brite", capacityBbl: 30 }, owner)) as { id: string };
    const first = (await runCommand("schedule_batch", { plannedOn: today, plannedBbl: 10 }, ctx)) as { id: string };
    const brewed = (await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: first.id, vesselId: vessel.id, initialBbl: 10, brewedOn: today }, ctx)) as { occupancy: { id: string } };
    const moved = (await runCommand("record_cellar_transfer",
      { fromOccupancyId: brewed.occupancy.id, toVesselId: brite.id, volumeBbl: 10 }, ctx)) as {
        from_occupancy: { ended_at: string | null };
      };
    expect(moved.from_occupancy.ended_at).not.toBeNull();

    const second = (await runCommand("schedule_batch", { plannedOn: today, plannedBbl: 10 }, ctx)) as { id: string };
    const again = (await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: second.id, vesselId: vessel.id, initialBbl: 10, brewedOn: today }, ctx)) as {
        batch: { brewed_on: string }; occupancy: { started_at: string };
      };
    expect(again.batch.brewed_on).toBe(today);
    expect(Date.parse(again.occupancy.started_at)).toBeGreaterThanOrEqual(Date.parse(moved.from_occupancy.ended_at!));
  });

  // "The same day" is the brewery's day, not UTC's. A tank emptied at 22:00 in
  // New York closed on the next UTC day; a brew dated the local day must still
  // start after that close instead of reporting the vessel occupied.
  it("uses the brewery's time zone for the same-day window", async () => {
    await admin.from("breweries").update({ timezone: "America/New_York" }).eq("id", b.id);
    const vessel = (await runCommand("upsert_vessel", { name: "FV-EVENING", kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
    const first = (await runCommand("schedule_batch", { plannedOn: "2026-11-01", plannedBbl: 10 }, ctx)) as { id: string };
    const brewed = (await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: first.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-11-01" }, ctx)) as { occupancy: { started_at: string } };
    // A first brew starts at the brewery's midnight, not UTC's (#582): still EDT until 02:00.
    expect(Date.parse(brewed.occupancy.started_at)).toBe(Date.parse("2026-11-01T04:00:00Z"));
    // 22:00 New York on 11-10 is 03:00 UTC on 11-11.
    sql(`update vessel_occupancies set ended_at = timestamptz '2026-11-10 22:00 America/New_York'
         where batch_id = '${first.id}' and ended_at is null`, true);

    const second = (await runCommand("schedule_batch", { plannedOn: "2026-11-10", plannedBbl: 10 }, ctx)) as { id: string };
    const again = (await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: second.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-11-10" }, ctx)) as {
        occupancy: { started_at: string };
      };
    expect(Date.parse(again.occupancy.started_at)).toBe(Date.parse("2026-11-11T03:00:00Z"));
  });
});

// Tenancy and roles. Every id these RPCs accept is matched against p_brewery,
// so another brewery's vessel, brand, recipe version or batch reads as missing
// rather than leaking that it exists.
describe("vessels and batches refuse other tenants and other roles", () => {
  let other: { id: string };
  let otherCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
  let otherVessel: string;
  let otherBrand: string;
  let otherRecipeVersion: string;
  let otherBatch: string;

  beforeAll(async () => {
    other = await makeBrewery();
    otherCtx = await makeStaffCtx(other.id, "brewer");
    const otherOwner = await makeStaffCtx(other.id, "admin");
    otherVessel = ((await runCommand("upsert_vessel", { name: "Their FV", kind: "fermenter", capacityBbl: 20 }, otherOwner)) as { id: string }).id;
    otherBrand = (await seedCatalog(other.id)).brandId;
    otherBatch = ((await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 20 }, otherCtx)) as { id: string }).id;

    const m = { id: await seedMaterial(other.id, { name: "Their Malt", category: "malt", extractPotential: 1.037 }) };
    const recipe = (await runCommand("create_recipe", { name: "Their Recipe" }, otherCtx)) as { id: string };
    otherRecipeVersion = ((await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: m.id as string, perBblQty: 60, stage: "mash" }],
    }, otherCtx)) as { id: string }).id;
  });

  it("refuses another brewery's vessel, brand, recipe version and batch", async () => {
    await expect(runCommand("upsert_vessel",
      { id: otherVessel, name: "Stolen", kind: "fermenter", capacityBbl: 20 }, owner)).rejects.toThrow(/vessel not found/);

    await expect(runCommand("schedule_batch",
      { intendedBrandId: otherBrand, plannedOn: "2026-10-01", plannedBbl: 10 }, ctx)).rejects.toThrow(/brand not found/);
    await expect(runCommand("schedule_batch",
      { recipeVersionId: otherRecipeVersion, plannedOn: "2026-10-01", plannedBbl: 10 }, ctx)).rejects.toThrow(/recipe version not found/);

    const mine = (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 10 }, ctx)) as { id: string };
    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: mine.id, vesselId: otherVessel, initialBbl: 10, brewedOn: "2026-10-01" }, ctx)).rejects.toThrow(/vessel not found/);

    const myVessel = (await runCommand("upsert_vessel", { name: "FV-TENANCY", kind: "fermenter", capacityBbl: 20 }, owner)) as { id: string };
    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: otherBatch, vesselId: myVessel.id, initialBbl: 10, brewedOn: "2026-10-01" }, ctx)).rejects.toThrow(/batch not found/);

    // Neither brewery's rows moved: the other batch is still unbrewed.
    const theirs = (await runCommand("get_brew_day", { batchId: otherBatch }, otherCtx)) as { batch: { brewed_on: string | null } };
    expect(theirs.batch.brewed_on).toBeNull();
  });

  it("refuses sales, which is neither admin nor brewer", async () => {
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("upsert_vessel", { name: "Sales FV", kind: "fermenter", capacityBbl: 10 }, sales))
      .rejects.toThrow(/permission denied/);
    await expect(runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 10 }, sales))
      .rejects.toThrow(/permission denied/);
    await expect(runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: crypto.randomUUID(), vesselId: crypto.randomUUID(), initialBbl: 10, brewedOn: "2026-10-01" }, sales))
      .rejects.toThrow(/permission denied/);
    await expect(runCommand("list_batches", {}, sales)).rejects.toThrow(/permission denied/);
  });
});

// ------------------------------------------------------------ cellar transfers
// The cellar has no "volume" column: occupancy_volumes derives what is in a
// vessel from initial_bbl plus transfers in, minus transfers out and their
// loss. record_cellar_transfer must therefore come out right through the view,
// and close the source only when the view says it is empty.
describe("cellar transfers", () => {
  const volume = async (occupancyId: string) => {
    const { data, error } = await admin.from("occupancy_volumes").select("bbl").eq("occupancy_id", occupancyId).single();
    if (error) throw error;
    return Number(data.bbl);
  };
  const occupancyRow = async (occupancyId: string) => {
    const { data, error } = await admin.from("vessel_occupancies")
      .select("id, batch_id, vessel_id, ended_at").eq("id", occupancyId).single();
    if (error) throw error;
    return data as { id: string; batch_id: string; vessel_id: string; ended_at: string | null };
  };

  // A brewed batch sitting in its own fermenter, ready to be moved.
  async function brew(name: string, bbl: number, brewedOn: string) {
    const vessel = (await runCommand("upsert_vessel", { name, kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string };
    const batch = (await runCommand("schedule_batch", { plannedOn: brewedOn, plannedBbl: bbl }, ctx)) as { id: string };
    const day = (await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: bbl, brewedOn }, ctx)) as { occupancy: { id: string } };
    return { vesselId: vessel.id, batchId: batch.id, occupancyId: day.occupancy.id };
  }

  it("moves part of a batch into an empty vessel, then closes the source when it empties", async () => {
    const source = await brew("XFER-FV1", 10, "2026-11-01");
    const brite = (await runCommand("upsert_vessel", { name: "XFER-BR1", kind: "brite", capacityBbl: 30 }, owner)) as { id: string };

    const first = (await runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: brite.id, volumeBbl: 5 }, ctx)) as {
        transfer: { bbl: number }; to_occupancy: { id: string; batch_id: string }; from_occupancy: { ended_at: string | null };
      };
    expect(Number(first.transfer.bbl)).toBe(5);
    // Filled by transfer, so the new occupancy opens at zero and carries the source's batch.
    expect(first.to_occupancy.batch_id).toBe(source.batchId);
    expect(first.from_occupancy.ended_at).toBeNull();
    expect(await volume(source.occupancyId)).toBe(5);
    expect(await volume(first.to_occupancy.id)).toBe(5);

    // The rest, with a bit of cellar loss: the source is now empty and closes.
    const second = (await runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: brite.id, volumeBbl: 4.5, lossBbl: 0.5 }, ctx)) as {
        to_occupancy: { id: string }; from_occupancy: { ended_at: string | null };
      };
    expect(second.to_occupancy.id).toBe(first.to_occupancy.id);
    expect(second.from_occupancy.ended_at).not.toBeNull();
    expect(await volume(source.occupancyId)).toBe(0);
    expect(await volume(first.to_occupancy.id)).toBe(9.5);
    expect((await occupancyRow(source.occupancyId)).ended_at).not.toBeNull();
  });

  it("blends into an occupied vessel, leaving the target's batch identity alone", async () => {
    const host = await brew("BLEND-FV1", 6, "2026-11-02");
    const donor = await brew("BLEND-FV2", 4, "2026-11-02");

    const blended = (await runCommand("record_cellar_transfer",
      { fromOccupancyId: donor.occupancyId, toVesselId: host.vesselId, volumeBbl: 4 }, ctx)) as {
        to_occupancy: { id: string; batch_id: string };
      };
    expect(blended.to_occupancy.id).toBe(host.occupancyId);
    expect(blended.to_occupancy.batch_id).toBe(host.batchId);   // no "new batch from two parents"
    expect(await volume(host.occupancyId)).toBe(10);
    expect(await volume(donor.occupancyId)).toBe(0);
    expect((await occupancyRow(donor.occupancyId)).ended_at).not.toBeNull();
  });

  it("refuses more than is in the vessel, its own vessel, and a closed source", async () => {
    const source = await brew("XFER-FV2", 8, "2026-11-03");
    const target = (await runCommand("upsert_vessel", { name: "XFER-BR2", kind: "brite", capacityBbl: 30 }, owner)) as { id: string };

    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: target.id, volumeBbl: 8, lossBbl: 0.5 }, ctx))
      .rejects.toThrow(/only 8/);
    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: source.vesselId, volumeBbl: 1 }, ctx))
      .rejects.toThrow(/itself/);
    expect(await volume(source.occupancyId)).toBe(8);   // nothing moved

    await runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: target.id, volumeBbl: 8 }, ctx);
    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: source.occupancyId, toVesselId: target.id, volumeBbl: 1 }, ctx))
      .rejects.toThrow(/closed/);
  });

  // #488: the target's open occupancy plus the incoming volume must fit its
  // capacity, whether the target is empty or already holds beer.
  it("refuses a transfer that would overfill the target vessel", async () => {
    const host = await brew("CAP-FV1", 25, "2026-11-05");   // capacity 30
    const donor = await brew("CAP-FV2", 10, "2026-11-05");

    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: donor.occupancyId, toVesselId: host.vesselId, volumeBbl: 10 }, ctx))
      .rejects.toThrow(/CAP-FV1 holds 30 bbl/);
    const small = (await runCommand("upsert_vessel", { name: "CAP-BR5", kind: "brite", capacityBbl: 5 }, owner)) as { id: string };
    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: donor.occupancyId, toVesselId: small.id, volumeBbl: 6 }, ctx))
      .rejects.toThrow(/CAP-BR5 holds 5 bbl/);
    expect(await volume(host.occupancyId)).toBe(25);   // nothing moved
    expect(await volume(donor.occupancyId)).toBe(10);

    // Filling to exactly capacity is fine.
    await runCommand("record_cellar_transfer",
      { fromOccupancyId: donor.occupancyId, toVesselId: host.vesselId, volumeBbl: 5 }, ctx);
    expect(await volume(host.occupancyId)).toBe(30);
  });

  it("refuses another brewery's occupancy and vessel, and roles that are not admin or brewer", async () => {
    const mine = await brew("XFER-FV3", 5, "2026-11-04");
    const otherB = await makeBrewery();
    const otherCtx = await makeStaffCtx(otherB.id, "brewer");
    const otherOwner = await makeStaffCtx(otherB.id, "admin");
    const theirVessel = (await runCommand("upsert_vessel", { name: "Their BR", kind: "brite", capacityBbl: 30 }, otherOwner)) as { id: string };

    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: mine.occupancyId, toVesselId: theirVessel.id, volumeBbl: 1 }, ctx)).rejects.toThrow(/vessel not found/);
    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: mine.occupancyId, toVesselId: theirVessel.id, volumeBbl: 1 }, otherCtx)).rejects.toThrow(/occupancy not found/);

    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("record_cellar_transfer",
      { fromOccupancyId: mine.occupancyId, toVesselId: theirVessel.id, volumeBbl: 1 }, sales)).rejects.toThrow(/permission denied/);
    expect(await volume(mine.occupancyId)).toBe(5);
  });
});

// ------------------------------------------------------------ fermentation readings
// Readings are manual entry in °F and °Plato (brewing-domain.md); nothing is
// ever synthesized, and a closed occupancy takes no more of them.
describe("fermentation readings", () => {
  let occupancyId: string;

  beforeAll(async () => {
    const vessel = (await runCommand("upsert_vessel", { name: "READ-FV1", kind: "fermenter", capacityBbl: 20 }, owner)) as { id: string };
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-11-10", plannedBbl: 12 }, ctx)) as { id: string };
    const day = (await runCommand("record_brew_day",
      { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: vessel.id, initialBbl: 12, brewedOn: "2026-11-10" }, ctx)) as { occupancy: { id: string } };
    occupancyId = day.occupancy.id;
  });

  it("records readings and lists them newest first", async () => {
    await runCommand("record_fermentation_reading", {
      occupancyId, at: "2026-11-10T18:00:00Z", tempF: 68, gravityPlato: 14.2, ph: 5.2, note: "pitched",
    }, ctx);
    await runCommand("record_fermentation_reading", { occupancyId, at: "2026-11-11T18:00:00Z", tempF: 70.5, gravityPlato: 8.4 }, ctx);

    const rows = (await runCommand("list_fermentation_readings", { occupancyId }, ctx)) as {
      at: string; temp_f: number; gravity_plato: number | null; ph: number | null; note: string | null;
    }[];
    expect(rows).toHaveLength(2);
    expect(new Date(rows[0].at).toISOString()).toBe("2026-11-11T18:00:00.000Z");
    expect(Number(rows[0].temp_f)).toBe(70.5);
    expect(rows[0].ph).toBeNull();
    expect(Number(rows[1].gravity_plato)).toBe(14.2);
    expect(rows[1].note).toBe("pitched");
  });

  it("refuses a reading on a closed occupancy, another brewery's occupancy, and a non-brewer role", async () => {
    const otherCtx = await makeStaffCtx((await makeBrewery()).id, "brewer");
    await expect(runCommand("record_fermentation_reading", { occupancyId, at: "2026-11-11T19:00:00Z", tempF: 68 }, otherCtx))
      .rejects.toThrow(/occupancy not found/);
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("record_fermentation_reading", { occupancyId, at: "2026-11-11T19:00:00Z", tempF: 68 }, sales))
      .rejects.toThrow(/permission denied/);

    const brite = (await runCommand("upsert_vessel", { name: "READ-BR1", kind: "brite", capacityBbl: 20 }, owner)) as { id: string };
    await runCommand("record_cellar_transfer", { fromOccupancyId: occupancyId, toVesselId: brite.id, volumeBbl: 12 }, ctx);
    await expect(runCommand("record_fermentation_reading", { occupancyId, at: "2026-11-12T18:00:00Z", tempF: 68 }, ctx))
      .rejects.toThrow(/closed/);
  });
});

// A partial transfer splits a batch across two open tanks. list_batches names
// both; get_brew_day keeps the tank the brew went into, the earliest still
// open, rather than whichever row the Map kept last (#439).
describe("a batch split across tanks", () => {
  it("lists every open vessel and keeps the brew-day tank on get_brew_day", async () => {
    const fv = (await runCommand("upsert_vessel", { name: `FV-SPLIT ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string; name: string };
    const bt = (await runCommand("upsert_vessel", { name: `BT-SPLIT ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 30 }, owner)) as { id: string; name: string };
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 20 }, ctx)) as { id: string };
    await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: fv.id, initialBbl: 20, brewedOn: "2026-10-01" }, ctx);
    const first = (await runCommand("get_brew_day", { batchId: batch.id }, ctx)) as { occupancy: { id: string } };
    await runCommand("record_cellar_transfer", { fromOccupancyId: first.occupancy.id, toVesselId: bt.id, volumeBbl: 5 }, ctx);

    await runCommand("record_fermentation_reading", { occupancyId: first.occupancy.id, at: "2026-10-01T12:00:00Z", tempF: 65, gravityPlato: 15 }, ctx);
    await runCommand("record_fermentation_reading", { occupancyId: first.occupancy.id, at: "2026-10-02T12:00:00Z", tempF: 68, gravityPlato: 5 }, ctx);
    const plain = (await runCommand("list_batches", {}, ctx)) as { id: string; active_occupancies: object[] }[];
    expect(plain.find((r) => r.id === batch.id)!.active_occupancies[0]).not.toHaveProperty("latest_reading");
    expect(plain.find((r) => r.id === batch.id)!).not.toHaveProperty("og_reading");
    const brewDay = (await runCommand("get_brew_day", { batchId: batch.id }, ctx)) as { occupancy: object };
    expect(brewDay.occupancy).not.toHaveProperty("latest_reading");
    const listed = (await runCommand("list_batches", { readings: true }, ctx)) as { id: string; vessel_name: string | null; active_occupancies: { id: string; vessel_name: string; latest_reading: { temp_f: number } | null }[] }[];
    const result = listed.find((r) => r.id === batch.id)!;
    expect(result.vessel_name).toBe(`${fv.name}, ${bt.name}`);
    expect(result.active_occupancies).toHaveLength(2);
    expect(result.active_occupancies[0]).toMatchObject({ id: first.occupancy.id, vessel_name: fv.name, latest_reading: { temp_f: 68 } });
    expect(result.active_occupancies[1]).toMatchObject({ vessel_name: bt.name, latest_reading: null });
    // The batch's first gravity reading, the OG its tanks' current figures are measured from.
    expect(result).toMatchObject({ og_reading: { gravity_plato: 15 } });
    const day = (await runCommand("get_brew_day", { batchId: batch.id }, ctx)) as { occupancy: { vessel_name: string; initial_bbl: number } };
    expect(day.occupancy).toMatchObject({ vessel_name: fv.name, initial_bbl: 20 });
  });

  // Gravity is read in the fermenter, rarely in the brite: a tank never read takes the batch's newest gravity
  // from before beer last came into it. A reading taken after that in the tank it left describes other beer.
  it("gives a tank with no gravity reading the batch's newest one from before beer last came into it", async () => {
    const fv = (await runCommand("upsert_vessel", { name: `FV-MOVE ${crypto.randomUUID()}`, kind: "fermenter", capacityBbl: 30 }, owner)) as { id: string; name: string };
    const bt = (await runCommand("upsert_vessel", { name: `BT-MOVE ${crypto.randomUUID()}`, kind: "brite", capacityBbl: 30 }, owner)) as { id: string; name: string };
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 20 }, ctx)) as { id: string };
    const brew = (await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: fv.id, initialBbl: 20, brewedOn: "2026-10-01" }, ctx)) as { occupancy: { id: string } };
    await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-01T12:00:00Z", tempF: 65, gravityPlato: 15 }, ctx);
    await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-02T12:00:00Z", tempF: 68, gravityPlato: 5 }, ctx);
    const listed = async () => ((await runCommand("list_batches", { readings: true }, ctx)) as { id: string; og_reading: { gravity_plato: number } | null; active_occupancies: { vessel_name: string; current_gravity: { gravity_plato: number } | null }[] }[]).find((r) => r.id === batch.id)!;
    const tanks = async () => (await listed()).active_occupancies.map((tank) => [tank.vessel_name, tank.current_gravity?.gravity_plato ?? null]);

    await runCommand("record_cellar_transfer", { fromOccupancyId: brew.occupancy.id, toVesselId: bt.id, volumeBbl: 5 }, ctx);
    expect(await tanks()).toEqual([[fv.name, 5], [bt.name, 5]]);
    // The fermenter is read again after the split: the brite keeps the gravity its beer left with.
    await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: new Date().toISOString(), tempF: 68, gravityPlato: 4 }, ctx);
    expect(await tanks()).toEqual([[fv.name, 4], [bt.name, 5]]);
    // The rest follows it in: the brite now holds beer that left at the later gravity.
    await runCommand("record_cellar_transfer", { fromOccupancyId: brew.occupancy.id, toVesselId: bt.id, volumeBbl: 15 }, ctx);
    expect(await tanks()).toEqual([[bt.name, 4]]);
    expect((await listed()).og_reading).toMatchObject({ gravity_plato: 15 });
    expect((await listed()).active_occupancies[0]).not.toHaveProperty("arrived");
  });

  // Two halves of a split are read apart. A brite filled from one half shows that half's gravity, not the other's newer one.
  it("borrows the gravity of the tank the beer came from, not a newer one from the other half", async () => {
    const vessel = async (name: string, kind: "fermenter" | "brite") => (await runCommand("upsert_vessel", { name: `${name} ${crypto.randomUUID()}`, kind, capacityBbl: 30 }, owner)) as { id: string; name: string };
    const [fv1, fv2, bt] = [await vessel("FV-HALF-A", "fermenter"), await vessel("FV-HALF-B", "fermenter"), await vessel("BT-HALF", "brite")];
    const batch = (await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 20 }, ctx)) as { id: string };
    const brew = (await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: fv1.id, initialBbl: 20, brewedOn: "2026-10-01" }, ctx)) as { occupancy: { id: string } };
    await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: "2026-10-01T12:00:00Z", tempF: 65, gravityPlato: 15 }, ctx);
    const split = (await runCommand("record_cellar_transfer", { fromOccupancyId: brew.occupancy.id, toVesselId: fv2.id, volumeBbl: 10 }, ctx)) as { to_occupancy: { id: string } };
    await runCommand("record_fermentation_reading", { occupancyId: brew.occupancy.id, at: new Date().toISOString(), tempF: 68, gravityPlato: 6 }, ctx);
    await runCommand("record_fermentation_reading", { occupancyId: split.to_occupancy.id, at: new Date().toISOString(), tempF: 68, gravityPlato: 4 }, ctx);
    await runCommand("record_cellar_transfer", { fromOccupancyId: brew.occupancy.id, toVesselId: bt.id, volumeBbl: 10 }, ctx);
    const row = ((await runCommand("list_batches", { readings: true }, ctx)) as { id: string; active_occupancies: { vessel_name: string; current_gravity: { gravity_plato: number } | null }[] }[]).find((r) => r.id === batch.id)!;
    expect(row.active_occupancies.map((tank) => [tank.vessel_name, tank.current_gravity?.gravity_plato ?? null])).toEqual([[fv2.name, 4], [bt.name, 6]]);
  });
});


// lib/commands/production.ts — recipes and their immutable versions, the
// vessels beer sits in, and the batches that fill them. A recipe
// is a name; how it is brewed lives on a version, and a version is never
// edited: `create_recipe_version` writes the next one (version = max+1) with
// its ingredients in a single RPC, snapshotting each material's extract
// potential and alpha acid so an old version's predicted gravity and IBU cannot
// move when the material is retyped. A version may also carry the batch size it
// is written for (`batch_bbl`). Totals and packs retain their original amount
// and volume alongside the rate. `get_recipe` predicts OG/FG/ABV and IBU
// here in TypeScript (lib/recipe-gravity.ts, lib/recipe-ibu.ts) — the schema
// stores assumptions, never results.
// `get_recipe_outcomes` measures each brewed batch the same way, on read: a
// row per tank for a batch split across several, and beside them the batches
// other recipes brewed on the same grain bill. `list_batch_measurements`
// measures every finished batch in the brewery the same way, for suggesting a
// recipe's efficiency and attenuation.
import { z } from "zod";
import { numberedHistorySchema, readHistory, type HistoryRow } from "./history";
import { ADDITION_STAGE_IDS, type BatchAddition } from "@/lib/mgr/cellar-addition-view";
import type { BatchTransfer } from "@/lib/mgr/cellar-transfer-view";
import type { LoggedReading, VesselReading } from "@/lib/mgr/vessel-detail-view";
import { currentBrewRecords, type BatchLossHistory } from "@/lib/mgr/brew-day-view";
import { INGREDIENT_STAGES, scheduleDays, timedInDays, timingLimitMinutes } from "@/lib/mgr/recipe-process-view";
import { gristKey, type RecipeOutcome } from "@/lib/mgr/recipe-view";
import { perBblForPacks } from "@/lib/mgr/pack-qty";
import { MATERIAL_QTY_MAX, fromTicks, toTicks } from "@/lib/mgr/quantity-input";
import type { BatchMeasurement } from "@/lib/mgr/recipe-assumptions";
import { saccharificationRest, type MashStep } from "@/lib/mgr/recipe-schedule";
import { shiftDays } from "@/lib/mgr/release-view";
import { fermentationReadingInput, fermentationReadingOfflinePolicy, MASH_PH_BOUNDS, READING_BOUNDS, readingReplacementInput } from "@/lib/composer/offline-policy";
import { isoDate, breweryToday, completeRows, defineCommand, defineQuery, inChunks, PAGE_SIZE, unwrap, rows, CommandError, type Ctx, latestOf } from "./registry";
import { batchPackagingSummary, brandNames } from "./packaging";
import { kettlePointsPerBbl, measuredGravity, potentialPointsPerBbl, recipeGravity, recipeGravityWithBoil, type RecipeGravityIngredient } from "@/lib/recipe-gravity";
import { recipeIbu, type IbuLine } from "@/lib/recipe-ibu";
import { escapeRegex, quotedRegex } from "@/lib/escape-regex";
import { recipeDescription, recipeTitle, type TitledRecipe } from "@/lib/mgr/labels";
import { breweryDate } from "@/lib/date-format";
import { MASH_STEP_KINDS, FERMENTATION_STAGE_KINDS, WATER_ADDITION_STAGES, WATER_ADDITION_UNITS } from "@/lib/mgr/enums";

// The process spec (recipe-builder spec D2, D6, D7). Stored as given; the RPC
// derives mash_temp_f. The option arrays live in lib/mgr/enums.ts so the shared
// views can read them without importing this module and registering every
// command in it.
// Process temperatures share the reading range, so a typo such as -500 °F is refused, not frozen into a recipe version
// or brew record (#1476, #1478).
const processTempF = z.number().min(READING_BOUNDS.tempF.min).max(READING_BOUNDS.tempF.max);
/** A barrel volume stored in numeric(10,3) (#427). */
const bbl = z.number().positive().max(9_999_999.999);
const mashStep = z.object({ name: z.string().trim().min(1).describe("The mash step's name"), kind: z.enum(MASH_STEP_KINDS).describe("The mash step's method"), tempF: processTempF, minutes: z.number().int().positive() });
const fermentationStage = z.object({ name: z.string().trim().min(1).describe("The fermentation stage's name"), kind: z.enum(FERMENTATION_STAGE_KINDS).describe("The fermentation stage's type"), tempF: processTempF, days: z.number().positive() });
const processInput = z.object({
  preBoilBbl: z.number().positive().optional(), whirlpoolMinutes: z.number().int().nonnegative().optional(), whirlpoolTempF: processTempF.optional(),
  whirlpoolRestMinutes: z.number().int().nonnegative().optional(), knockoutTempF: processTempF.optional(),
  // Each version carries its own: one saved without a batch size has none, whatever the version before it had.
  batchBbl: bbl.optional().describe("The batch size this version is written for, in bbl"),
});
const waterInput = z.object({
  targetProfileId: z.string().uuid().optional(), sourceProfileId: z.string().uuid().optional(),
  mashGal: z.number().positive().optional(), spargeGal: z.number().nonnegative().optional(), targetMashPh: z.number().min(MASH_PH_BOUNDS.min).max(MASH_PH_BOUNDS.max).optional(),
  additions: z.array(z.object({ materialId: z.string().uuid(), qty: z.number().positive().describe("How much of this water addition, in its unit"), unit: z.enum(WATER_ADDITION_UNITS).describe("The unit of this water addition's qty"), stage: z.enum(WATER_ADDITION_STAGES) })).default([]),
});

// Efficiency and attenuation are fractions (0.75), never percents: the column
// comment says so and recipeGravity multiplies by them directly, so a 75 here
// would predict a hundredfold gravity. (0,1] is the whole legal range.
const fraction = z.number().gt(0).lte(1);

defineCommand({
  name: "create_recipe", description: "Create a recipe: the brand it brews and an optional name, or a name alone, and a note; a recipe with a brand is titled by the brand, and its name is an extra description. Its brewing facts live on versions",
  compensation: "Cannot be undone; no command deletes a recipe.",
  input: z.object({
    name: z.string().trim().optional().describe("The recipe's name; required without brandId, an optional description with it"),
    brandId: z.string().uuid().optional(), note: z.string().optional(),
    baseRecipeId: z.string().uuid().optional().describe("The recipe this one starts from. With it this is a final recipe: its versions list only what goes in after the split, and it is never brewed"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_recipe", {
    p_brewery: ctx.breweryId, p_brand: i.brandId ?? null, p_name: i.name ?? null, p_note: i.note ?? null,
    p_request_id: execution.requestId, p_base: i.baseRecipeId,
  })),
});

// The recipe a final beer starts from; null clears it. A base is one level deep: it has no base of its own.
defineCommand({
  name: "set_recipe_base", description: "Set or clear the recipe this recipe starts from, before it has any version. A recipe with a base is a final recipe: its versions list only what goes in after the split. The base cannot be the recipe itself, cannot have a base of its own, and a recipe that others start from cannot take one",
  compensation: "Reverse with set_recipe_base and the previous base, or null if there was none.",
  input: z.object({ recipeId: z.string().uuid(), baseRecipeId: z.string().uuid().nullable() }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_recipe_base", {
    p_brewery: ctx.breweryId, p_recipe: i.recipeId, p_base: i.baseRecipeId, p_request_id: execution.requestId,
  })),
});

// A recipe's brand after creation; null clears it. Batches already scheduled
// keep the brand they copied, so nothing downstream is rewritten.
defineCommand({
  name: "set_recipe_brand", description: "Set or clear the brand a recipe brews (a pre-fill for new batches, and the recipe's title); a recipe without a name cannot clear it. Batches already scheduled keep their brand",
  compensation: "Reverse with set_recipe_brand and the previous brand, or null if there was none.",
  input: z.object({ recipeId: z.string().uuid(), brandId: z.string().uuid().nullable() }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_recipe_brand", {
    p_brewery: ctx.breweryId, p_recipe: i.recipeId, p_brand: i.brandId, p_request_id: execution.requestId,
  })),
});

// A recipe's name and note after creation; a null note clears it, and a blank name clears a branded recipe's name.
// Batches and saved copies point at the recipe by id, so nothing downstream is rewritten.
defineCommand({
  name: "update_recipe", description: "Change a recipe's name and note; a null note clears it. A recipe with a brand may have no name (blank); one without needs a name. Its brand, saved versions and batches are not changed",
  compensation: "Reverse with update_recipe and the previous name and note.",
  input: z.object({
    recipeId: z.string().uuid(), name: z.string().trim().describe("The recipe's name; blank for none, allowed only with a brand"),
    note: z.string().nullable().describe("The recipe's note; null for none"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_recipe", {
    p_brewery: ctx.breweryId, p_recipe: i.recipeId, p_name: i.name, p_note: i.note, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "create_recipe_version",
  description: "Add the next version of a recipe: its mash and fermentation schedules, whirlpool/knockout/pre-boil, the batch size it is written for, water and additions, assumptions and ingredients. A recipe that starts from a base takes only a fermentation schedule and ingredients added after knockout. Versions are immutable and snapshot each material's extract potential and alpha acid. The recipe's scheduled batches that are not brewed or cancelled move to the new version, and moved_batches in the result counts them",
  compensation: "Cannot be undone; versions are immutable, so add a corrected one with create_recipe_version, which also moves the scheduled batches to it.",
  input: z.object({
    recipeId: z.string().uuid(),
    mashSchedule: z.array(mashStep).default([]).describe("At least one step, except on a recipe that starts from a base, which has none"),
    fermentationSchedule: z.array(fermentationStage).default([]),
    process: processInput.optional(),
    water: waterInput.optional(),
    brewhouseEfficiency: fraction.optional().describe("Required, except on a recipe that starts from a base"),
    yeastAttenuation: fraction.optional().describe("Required, except on a recipe that starts from a base"),
    boilMinutes: z.number().int().positive().optional(),
    targetIbu: z.number().nonnegative().optional(),
    note: z.string().optional(),
    ingredients: z.array(z.object({
      materialId: z.string().uuid(),
      perBblQty: z.number().positive(),
      basis: z.object({
        qty: z.number().positive().max(MATERIAL_QTY_MAX).describe("Original batch total in base units, up to four decimals"),
        bbl: bbl.describe("Barrels at which this total was entered, up to three decimals"),
      }).optional().describe("Exact scaling basis for a total or pack count; qty divided by bbl must match perBblQty to six places"),
      stage: z.enum(INGREDIENT_STAGES),
      timingMinutes: z.number().int().nonnegative().optional(),
    })).min(1),
    expectedVersion: z.number().int().nonnegative().optional().describe("The recipe's current version number as last read, 0 before its first; the save is refused if a newer version was saved since; omit to save without the check"),
  }).superRefine((v, issue) => {
    // Each line's timing stays within its stage's range: the boil time, the fermentation schedule (at least 120 days),
    // or one day; fermentation and dry hop are whole days (#1478). The editor enforces the same timingLimitMinutes.
    const limits = { boilMinutes: v.boilMinutes, fermentationDays: scheduleDays(v.fermentationSchedule) };
    v.ingredients.forEach((line, index) => {
      if (line.basis) {
        const { qty, bbl } = line.basis;
        if (fromTicks(toTicks(qty)) !== qty) {
          issue.addIssue({ code: "custom", path: ["ingredients", index, "basis", "qty"], message: "Enter a batch total with at most four decimal places." });
        } else if (Math.round(bbl * 1000) / 1000 !== bbl) {
          issue.addIssue({ code: "custom", path: ["ingredients", index, "basis", "bbl"], message: "Enter a basis volume with at most three decimal places." });
        } else if (bbl > 0 && perBblForPacks(qty, 1, bbl) !== line.perBblQty) {
          issue.addIssue({ code: "custom", path: ["ingredients", index, "perBblQty"], message: "Quantity per barrel must equal the batch total divided by its volume, rounded to six decimal places." });
        }
      }
      if (line.timingMinutes === undefined) return;
      const max = timingLimitMinutes(line.stage, limits);
      if (line.timingMinutes > max || (timedInDays(line.stage) && line.timingMinutes % 1440 !== 0)) {
        issue.addIssue({ code: "custom", path: ["ingredients", index, "timingMinutes"], message: timedInDays(line.stage) ? `Enter a whole day from 0 to ${max / 1440}.` : `Enter 0 to ${max} minutes.` });
      }
    });
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_recipe_version", {
    p_brewery: ctx.breweryId, p_recipe: i.recipeId, p_mash_schedule: i.mashSchedule, p_fermentation_schedule: i.fermentationSchedule,
    // Absent keys read as NULL through `p_process ->> key`, so undefined is left as is.
    p_process: {
      pre_boil_bbl: i.process?.preBoilBbl, whirlpool_minutes: i.process?.whirlpoolMinutes, whirlpool_temp_f: i.process?.whirlpoolTempF,
      whirlpool_rest_minutes: i.process?.whirlpoolRestMinutes, knockout_temp_f: i.process?.knockoutTempF, batch_bbl: i.process?.batchBbl,
      target_water_profile_id: i.water?.targetProfileId, source_water_profile_id: i.water?.sourceProfileId,
      mash_water_gal: i.water?.mashGal, sparge_water_gal: i.water?.spargeGal, target_mash_ph: i.water?.targetMashPh,
      water_additions: (i.water?.additions ?? []).map((a) => ({ material_id: a.materialId, qty: a.qty, unit: a.unit, stage: a.stage })),
    },
    p_brewhouse_efficiency: i.brewhouseEfficiency ?? null, p_yeast_attenuation: i.yeastAttenuation ?? null,
    p_boil_minutes: i.boilMinutes ?? null, p_target_ibu: i.targetIbu ?? null, p_note: i.note ?? null,
    p_ingredients: i.ingredients.map((l) => ({
      material_id: l.materialId, per_bbl_qty: l.perBblQty, basis: l.basis, stage: l.stage, timing_minutes: l.timingMinutes ?? null,
    })),
    p_request_id: execution.requestId,
    p_expected_version: i.expectedVersion,
  })),
});

// A post-knockout addition (dry hop, fruit, adjunct) against an open
// occupancy: one RPC writes a batch_additions row and a consumption movement
// for each bin the material comes from. Not record_movement (finished goods) and not brew day (knockout).
defineCommand({
  name: "record_batch_addition",
  description: "Add a post-knockout material (dry hop, fruit, adjunct) to an open occupancy: a batch_additions row and its consumption movement for each bin it is taken from, the fullest bin first, and the first row returned; refused when the bins together hold less than qty; lot required when the material is lot-tracked. addedOn is the brewery-local day it went in (today or left out: timed now; an earlier day: dated that day); the stock movement keeps the moment it was recorded",
  compensation: "Cannot be undone; no command corrects a batch addition.",
  input: z.object({
    occupancyId: z.string().uuid(), materialId: z.string().uuid(), stage: z.enum(ADDITION_STAGE_IDS),
    qty: z.number().positive().describe("How much was added, in the material's base units"), lotId: z.string().uuid().optional().describe("The material lot added; required when the material is lot-tracked"), note: z.string().optional(),
    addedOn: isoDate.optional().describe("The day the material went in; left out means today. No earlier than the day the tank took the beer, after the day beer last left the tank, outside any filed report period, and not in the future"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_batch_addition", {
    p_brewery: ctx.breweryId, p_occupancy: i.occupancyId, p_material: i.materialId, p_stage: i.stage,
    p_lot: i.lotId ?? null, p_qty: i.qty, p_note: i.note ?? null, p_request_id: execution.requestId, p_on: i.addedOn,
  })),
});

// A brew turn's ingredients are batch_additions rows too; brew_record_id tells
// them apart, and get_brew_record returns those.
defineQuery({
  name: "list_batch_additions",
  description: "What record_batch_addition put into one batch after knockout, in any tank, newest first: added_on (the brewery's day it went in), stage, vessel_name, material_name, lot_code (null when the material has no lot), and qty in unit. Leaves out brew-day ingredients (get_brew_record). Beer transferred in from another batch keeps its earlier additions on that batch",
  input: z.object({ batchId: z.string().uuid() }), roles: ["admin", "brewer"],
  handler: async (ctx, i): Promise<BatchAddition[]> => {
    const additions = await completeRows("Batch additions", start => ctx.db.from("batch_additions")
      .select("id, at, stage, breweries(timezone), vessel_occupancies(vessels(name)), material_movements(qty, materials(name, base_uom), material_lots(lot_code))", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("batch_id", i.batchId).is("brew_record_id", null)
      .order("at", { ascending: false }).order("id").range(start, start + PAGE_SIZE - 1));
    // The movement is the consumption, so its quantity is negative.
    return additions.map(({ id, at, stage, breweries, vessel_occupancies: tank, material_movements: used }) => ({
      id, added_on: breweryDate(breweries.timezone, new Date(at)), stage, vessel_name: tank?.vessels.name ?? null,
      material_name: used.materials.name, unit: used.materials.base_uom, lot_code: used.material_lots?.lot_code ?? null, qty: -used.qty,
    }));
  },
});

const TRANSFER_SIDE = "batch_id, vessels(name), batches(batch_no, intended_brand_id)";

// The batch page's Transfers list. A blend belongs to both batches, so either side of the move is enough.
defineQuery({
  name: "list_batch_transfers",
  description: "Every tank transfer of one batch, newest first: between its own tanks, into another batch (a split or a blend) and in from another batch. moved_on is the brewery's day, bbl the barrels that arrived, and from and to each give vessel_name, batch_id, batch_no and brand_name. Transfer losses are in get_brew_day's lossHistory",
  input: z.object({ batchId: z.string().uuid() }), roles: ["admin", "brewer"],
  handler: async (ctx, i): Promise<BatchTransfer[]> => {
    const stays = await completeRows("Tank stays", start => ctx.db.from("vessel_occupancies").select("id", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("batch_id", i.batchId).order("id").range(start, start + PAGE_SIZE - 1));
    const movesBy = (side: "from_occupancy_id" | "to_occupancy_id") => inChunks(stays.map(stay => stay.id), chunk => completeRows("Transfers", start => ctx.db.from("transfers")
      .select(`id, at, bbl, breweries(timezone), from:vessel_occupancies!transfers_from_occupancy_id_brewery_id_fkey(${TRANSFER_SIDE}), to:vessel_occupancies!transfers_to_occupancy_id_brewery_id_fkey(${TRANSFER_SIDE})`, { count: "exact" })
      .eq("brewery_id", ctx.breweryId).in(side, chunk).order("id").range(start, start + PAGE_SIZE - 1)));
    const [out, into] = await Promise.all([movesBy("from_occupancy_id"), movesBy("to_occupancy_id")]);
    // A move between two of the batch's own tanks is in both reads.
    const moves = [...new Map([...out, ...into].map(move => [move.id, move])).values()]
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
    const brands = await brandNames(ctx, moves.flatMap(move => [move.from.batches.intended_brand_id, move.to.batches.intended_brand_id]));
    const side = (stay: (typeof moves)[number]["from"]) => ({
      vessel_name: stay.vessels.name, batch_id: stay.batch_id, batch_no: stay.batches.batch_no,
      brand_name: brands.get(stay.batches.intended_brand_id ?? "") ?? null,
    });
    return moves.map(move => ({ id: move.id, moved_on: breweryDate(move.breweries.timezone, new Date(move.at)), bbl: num(move.bbl), from: side(move.from), to: side(move.to) }));
  },
});

// Lots with stock left, oldest received first: the Cellar addition sheet's lot
// picker. One call covers every lot-tracked material (the sheet groups by
// material_id); pass materialId to narrow. material_lot_on_hand carries
// staff_read via its base tables, so PostgREST scopes it to the brewery.
defineQuery({
  name: "list_material_lots", description: "Lots with quantity on hand and crop year when recorded, oldest received first, for one material or all of them",
  input: z.object({ materialId: z.string().uuid().optional() }), roles: ["admin", "brewer", "warehouse"],
  handler: async (ctx, i) => {
    const [onHand, lots] = await Promise.all([
      completeRows("Material lots on hand", start => {
        const q = ctx.db.from("material_lot_on_hand").select("material_id, lot_id, received_on, qty", { count: "exact" }).eq("brewery_id", ctx.breweryId).gt("qty", 0);
        return (i.materialId ? q.eq("material_id", i.materialId) : q).order("received_on", { nullsFirst: false }).order("lot_id").range(start, start + PAGE_SIZE - 1);
      }),
      completeRows("Material lots", start => {
        const q = ctx.db.from("material_lots").select("id, lot_code, crop_year", { count: "exact" }).eq("brewery_id", ctx.breweryId);
        return (i.materialId ? q.eq("material_id", i.materialId) : q).order("id").range(start, start + PAGE_SIZE - 1);
      }),
    ]);
    const lot = new Map(lots.map((x) => [x.id as string, x]));
    return onHand.map((l) => ({ material_id: l.material_id as string, lot_id: l.lot_id as string, lot_code: lot.get(l.lot_id as string)?.lot_code ?? "", crop_year: lot.get(l.lot_id as string)?.crop_year ?? null, qty: Number(l.qty), received_on: l.received_on as string | null }));
  },
});

// Water profiles (Water profiles / Water profile screens): a catalog entity of
// six ions in ppm, plus optional alkalinity as CaCO3, the water's own pH and
// notes (#1205). One upsert creates (no profileId) or edits; an edit writes
// every field, so leaving an optional one out clears it.
const ppm = z.number().nonnegative().max(999_999.9); // numeric(7,1)
defineQuery({
  name: "list_water_profiles", description: "Water profiles, alphabetical: a name, six ions in ppm, and alkalinity as CaCO3, water pH and notes when set",
  input: z.object({}), roles: ["admin", "brewer"],
  handler: (ctx) => unwrap(ctx.db.from("water_profiles")
    .select("id, name, calcium_ppm, magnesium_ppm, sodium_ppm, sulfate_ppm, chloride_ppm, bicarbonate_ppm, alkalinity_ppm, water_ph, note")
    .eq("brewery_id", ctx.breweryId).order("name")),
});
defineCommand({
  name: "upsert_water_profile", description: "Create a water profile, or edit one by profileId: its name, six ions in ppm, and optional alkalinity as CaCO3, water pH and notes",
  compensation: "Reverse an edit with upsert_water_profile and the previous values; a new profile cannot be deleted.",
  input: z.object({
    profileId: z.string().uuid().optional(), name: z.string().trim().min(1).describe("The water profile's name"),
    calciumPpm: ppm, magnesiumPpm: ppm, sodiumPpm: ppm, sulfatePpm: ppm, chloridePpm: ppm, bicarbonatePpm: ppm,
    alkalinityPpm: ppm.optional().describe("Total alkalinity as CaCO3, in ppm"),
    waterPh: z.number().min(0).max(14).optional().describe("The water's own pH, not a recipe's target mash pH"),
    note: z.string().trim().max(2000).optional().describe("Free text; blank stores none"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_water_profile", {
    p_brewery: ctx.breweryId, p_profile: i.profileId ?? null, p_name: i.name, p_calcium: i.calciumPpm, p_magnesium: i.magnesiumPpm,
    p_sodium: i.sodiumPpm, p_sulfate: i.sulfatePpm, p_chloride: i.chloridePpm, p_bicarbonate: i.bicarbonatePpm,
    p_alkalinity: i.alkalinityPpm ?? null, p_ph: i.waterPh ?? null, p_note: i.note || null, p_request_id: execution.requestId,
  })),
});

// What a recipe is called: recipeTitle (lib/mgr/labels.ts) reads its name and
// brand, so each recipe read embeds the brand's name and alias and returns the
// title and description beside the stored name. base_recipe_id is the recipe it starts from, null for none.
const RECIPE_COLUMNS = "id, name, brand_id, note, created_at, base_recipe_id, brand:brands(name, alias)";
type RecipeRow = TitledRecipe & { id: string; brand_id: string | null; note: string | null; created_at: string; base_recipe_id: string | null };
const titled = <T extends TitledRecipe>(r: T) => ({ ...r, title: recipeTitle(r), description: recipeDescription(r) });

type ListedRecipe = RecipeRow & { latest: { id: string; version: number; batch_bbl: number | null }[] };

/** Recipes whose name, or whose brand's name or alias, matches `regex` (case-insensitive): what the title and
 *  description show. Postgres filters both reads; the brand one embeds the brand !inner, so only recipes whose
 *  brand matched come back. A recipe found by both is returned once. `bases`: only recipes that start from no base.
 *  With `limit` (search), at most that many of each, names only. Without it (list_recipes), every match in full
 *  pages, each embedding only its latest version, never a capped list of versions shared across recipes; no
 *  `regex` then means every recipe. */
export async function recipesMatching(ctx: Ctx, regex: string, limit: number, bases?: boolean): Promise<RecipeRow[]>;
export async function recipesMatching(ctx: Ctx, regex: string | undefined, limit: undefined, bases?: boolean): Promise<ListedRecipe[]>;
export async function recipesMatching(ctx: Ctx, regex?: string, limit?: number, bases = false) {
  function read(byBrand: boolean) {
    const columns = byBrand ? "id, name, brand_id, note, created_at, base_recipe_id, brand:brands!inner(name, alias)" : RECIPE_COLUMNS;
    function query() {
      const select = limit ? columns : `${columns}, latest:recipe_versions(id, version, batch_bbl)`;
      const all = ctx.db.from("recipes").select(select, { count: limit ? undefined : "exact" }).eq("brewery_id", ctx.breweryId);
      const q = bases ? all.is("base_recipe_id", null) : all;
      if (!regex) return q;
      if (!byBrand) return q.regexIMatch("name", regex);
      const pattern = quotedRegex(regex);
      return q.or(`name.imatch.${pattern},alias.imatch.${pattern}`, { referencedTable: "brands" });
    }
    if (limit) return rows<RecipeRow>(query().limit(limit));
    return completeRows<ListedRecipe>("Recipes", start => query()
      .order("version", { referencedTable: "latest", ascending: false }).limit(1, { referencedTable: "latest" })
      .order("id").range(start, start + PAGE_SIZE - 1).overrideTypes<ListedRecipe[], { merge: false }>());
  }
  if (!regex) return read(false);
  const [byName, byBrand] = await Promise.all([read(false), read(true)]);
  return [...new Map([...byName, ...byBrand].map((r) => [r.id, r])).values()];
}

// Each recipe carries its latest version (id, number and batch size): schedule_batch names
// a *version*, so the batch picker needs it without a get_recipe per recipe.
defineQuery({
  name: "list_recipes", description: "Recipes with their title (the brand's name and alias when the recipe brews one, else its own name) and description (its own name when it adds to a brand title, else null), alphabetical by title unless sorted newest first, with the brand each one brews, the recipe it starts from (base_recipe_id), when it was added (created_at), its latest version and that version's batch_bbl (null without a batch size); optionally only those whose name or brand's name or alias contains q, or only those that start from no base",
  input: z.object({
    q: z.string().trim().max(100).optional().describe("Only recipes whose name, or whose brand's name or alias, contains this text"),
    sort: z.enum(["name", "newest"]).optional().describe("newest: most recently added first; default name, which is the title"),
    bases: z.boolean().optional().describe("true: only recipes that start from no base, which are the ones a final recipe can start from"),
  }), roles: ["admin", "brewer"],
  handler: async (ctx, i) => {
    const found = await recipesMatching(ctx, i.q ? escapeRegex(i.q) : undefined, undefined, i.bases);
    // The title orders the list, or breaks ties in newest. It is worked out here, so the sort is too.
    return found.map(({ latest, ...recipe }) => ({
      ...titled(recipe), latest_version_id: latest[0]?.id ?? null, latest_version: latest[0]?.version ?? null, batch_bbl: latest[0]?.batch_bbl ?? null,
    })).sort((a, b) => (i.sort === "newest" ? b.created_at.localeCompare(a.created_at) : 0) || a.title.localeCompare(b.title));
  },
});

// Number() guards the numeric columns against a driver that hands them back as
// strings. A missing extract snapshot is NOT defaulted here — it is passed
// through as null so recipeGravity answers no prediction (null OG/FG/ABV,
// which the page hides) rather than have a made-up potential move the OG.
const num = (v: unknown) => Number(v ?? 0);

type SavedLine = { per_bbl_qty: unknown; extract_snapshot: unknown; stage: string; materials: { base_uom: string } | null };
/** A saved version's lines as recipe-gravity reads them. A null snapshot stays null, so nothing is predicted (#430). */
const gravityLines = (lines: SavedLine[]): RecipeGravityIngredient[] => lines.map((l) => ({
  perBblQty: num(l.per_bbl_qty), extractPotential: l.extract_snapshot == null ? null : num(l.extract_snapshot), stage: l.stage, unit: l.materials?.base_uom,
}));

type SavedHopLine = { per_bbl_qty: unknown; alpha_snapshot: unknown; stage: string; timing_minutes: number | null; materials: { base_uom: string; name: string; category: string } };
/** A saved version's lines as recipe-ibu reads them: the frozen alpha acid, never the material's current one. A null snapshot stays null, so it is a gap. */
const ibuLines = (lines: SavedHopLine[]): IbuLine[] => lines.map((l) => ({
  name: l.materials.name, category: l.materials.category, stage: l.stage, perBblQty: num(l.per_bbl_qty), unit: l.materials.base_uom,
  timingMinutes: l.timing_minutes, alphaAcid: l.alpha_snapshot == null ? null : num(l.alpha_snapshot),
}));

/** Brewing order: stage by stage, as INGREDIENT_STAGES lists them. Boil and whirlpool time counts down to the end of the
 *  stage, so 60 comes before 10; other stages count up from their start. A line with no time closes its stage. Equal lines
 *  compare as 0, so a stable sort keeps them in the brewer's order. */
function byBrewingOrder(a: { stage: string; timing_minutes: number | null }, b: { stage: string; timing_minutes: number | null }) {
  const stages: readonly string[] = INGREDIENT_STAGES;
  if (a.stage !== b.stage) return stages.indexOf(a.stage) - stages.indexOf(b.stage);
  if (a.timing_minutes === null || b.timing_minutes === null) return Number(a.timing_minutes === null) - Number(b.timing_minutes === null);
  return a.stage === "boil" || a.stage === "whirlpool" ? b.timing_minutes - a.timing_minutes : a.timing_minutes - b.timing_minutes;
}

defineQuery({
  name: "get_recipe",
  description: "One recipe (with its title and description, as list_recipes gives them) with its requested version (latest by default) and the batch size that version is written for when it has one, all version numbers, that version's ingredients in brewing order, the OG/FG/ABV they predict, and its estimated IBU or why there is none. startsFrom is the recipe it starts from (id and title), or null; madeFromThis lists the recipes that start from it, by title",
  input: z.object({ recipeId: z.string().uuid(), version: z.number().int().positive().optional() }), roles: ["admin", "brewer"],
  handler: async (ctx, i) => {
    const versionQuery = ctx.db.from("recipe_versions").select("*").eq("recipe_id", i.recipeId);
    const named = (r: RecipeRow) => ({ id: r.id, title: recipeTitle(r) });
    const [recipe, version, versionRows, finals] = await Promise.all([
      unwrap(ctx.db.from("recipes").select(RECIPE_COLUMNS)
        .eq("brewery_id", ctx.breweryId).eq("id", i.recipeId).maybeSingle()).then((r) => r && titled(r as unknown as RecipeRow)),
      i.version === undefined
        ? latestOf<{ id: string; version: number; brewhouse_efficiency: number | null; yeast_attenuation: number | null }>(versionQuery, "version")
        : unwrap(versionQuery.eq("version", i.version).maybeSingle()),
      completeRows("Recipe versions", start => ctx.db.from("recipe_versions").select("version", { count: "exact" })
        .eq("recipe_id", i.recipeId).order("version", { ascending: false }).range(start, start + PAGE_SIZE - 1)),
      // The recipes that start from this one: "Beers made from this".
      completeRows("Recipes made from this", start => ctx.db.from("recipes").select(RECIPE_COLUMNS, { count: "exact" }).eq("brewery_id", ctx.breweryId).eq("base_recipe_id", i.recipeId).order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    if (!recipe) throw new CommandError("recipe not found", 404, "not_found");
    if (!version && i.version !== undefined) throw new CommandError("recipe version not found", 404, "not_found");
    const versions = versionRows.map((row) => row.version);
    // The parallel reads can straddle a save. Never present an earlier copy as editable.
    if (i.version === undefined && version?.version !== versions[0]) {
      throw new CommandError("The recipe changed while loading. Reload before editing.", 409, "conflict");
    }
    const base = recipe.base_recipe_id === null ? null : await unwrap(ctx.db.from("recipes").select(RECIPE_COLUMNS)
      .eq("brewery_id", ctx.breweryId).eq("id", recipe.base_recipe_id).single()).then((r) => named(r as unknown as RecipeRow));
    const lineage = { startsFrom: base, madeFromThis: finals.map(named).sort((a, b) => a.title.localeCompare(b.title)) };
    if (!version) return { recipe, ...lineage, version: null, versions, ingredients: [], waterAdditions: [], ogPlato: null, fgPlato: null, abv: null, ibu: recipeIbu({ ogPlato: null, lines: [] }) };

    const [ingredients, waterAdditions] = await Promise.all([
      completeRows("Recipe ingredients", start => ctx.db.from("recipe_ingredients")
        .select("id, material_id, per_bbl_qty, basis, stage, timing_minutes, sort, extract_snapshot, alpha_snapshot, materials(base_uom, name, category)", { count: "exact" })
        .eq("recipe_version_id", version.id).order("sort").order("id").range(start, start + PAGE_SIZE - 1)).then(r => r.sort(byBrewingOrder)),
      completeRows("Recipe water additions", start => ctx.db.from("recipe_water_additions")
        .select("material_id, qty, unit, stage", { count: "exact" })
        .eq("recipe_version_id", version.id).order("sort").order("id").range(start, start + PAGE_SIZE - 1)),
    ]);

    const { predicted, boilPlato } = recipeGravityWithBoil({
      brewhouseEfficiency: num(version.brewhouse_efficiency),
      yeastAttenuation: num(version.yeast_attenuation),
      ingredients: gravityLines(ingredients),
    });
    return {
      recipe, ...lineage, version, versions, ingredients, waterAdditions,
      ...(predicted ?? { ogPlato: null, fgPlato: null, abv: null }),
      ibu: recipeIbu({ ogPlato: boilPlato, lines: ibuLines(ingredients) }),
    };
  },
});

// Every brewed batch of a recipe, measured on read, beside the batches other
// recipes brewed on the same grain bill. OG is the first gravity reading and FG
// the last. Knockout sums each turn's current revision, and only a closed batch
// gets it: nothing records how many turns an open batch will have, so turn 1 of
// two would read about half its true efficiency. A cancelled batch never has
// brewed_on (batches check), so that filter covers it.
// A batch split across tanks gets a row per tank, from that tank's readings. It
// is split when two of the tank stays its gravity readings name held beer at the
// same time. A reading taken on the batch names no tank and stays off those
// rows. Its efficiency is the batch's, from the batch's first reading, on every
// row. A batch handed whole from one tank to the next (fermenter to brite) is
// one row, read across both stays: the first stay ended as the second began.
// Two turns into one tank are one stay, so one row.
// The grain bill is matched on each batch's own copy (gristKey). A copy with no
// mash line has no grain bill and matches nothing. Only a copy that a brewed
// batch points at can add a batch, so the lines read are those copies' and
// the shown copy's: the mash lines' key columns for another recipe's copy, the
// whole mash and kettle-sugar lines (extractLinesOf) for a copy whose batches
// are returned. A kettle sugar counts toward gravity and efficiency, never
// toward the grain bill. A batch brewed as another recipe is
// read with its first gravity reading alone. A batch started from a transfer
// (transferStarts) is left out: it was not brewed on its own, so its first
// reading is beer already fermenting and it has no knockout. Ceiling: finding those copies reads one column of every
// brewed batch in the brewery on each call, a page per 500 batches. If it
// measures slow, store the key on recipe_versions when a copy is saved and
// filter by it in the query.
const OUTCOME_BATCH = "id, batch_no, planned_bbl, brewed_on, closed_at, recipe_version_id, recipe_version:recipe_versions!inner(recipe_id, version, brewhouse_efficiency, yeast_attenuation, recipe:recipes!inner(name, brand:brands(name, alias)))";
/** A batch brewed as another recipe, with the gravity readings it is measured from: the read keeps only its first. */
const POOLED_BATCH = `${OUTCOME_BATCH}, fermentation_readings(id, batch_id, occupancy_id, gravity_plato, at)` as const;

/** The batches among these that started from a transfer (split_batch, or record_cellar_transfer with toBatchId), by batch id: no tank
 *  of theirs was opened with a knockout, and beer came in from another batch. Each maps to the earliest such transfer's
 *  source batch and time, and the barrels all of them brought in. Pass only batches with no brew record: a brewed batch
 *  that later took a blend has one. */
async function transferStarts(ctx: Ctx, batchIds: string[]) {
  const tanks = await inChunks(batchIds, chunk => completeRows("Tank stays", start => ctx.db.from("vessel_occupancies")
    .select("id, batch_id, initial_bbl", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("batch_id", chunk).order("id").range(start, start + PAGE_SIZE - 1)));
  // A batch brewed before brew records existed has none either, but its tank opened with its knockout.
  const knockedOut = new Set(tanks.filter((tank) => num(tank.initial_bbl) > 0).map((tank) => tank.batch_id));
  const batchOf = new Map(tanks.filter((tank) => !knockedOut.has(tank.batch_id)).map((tank) => [tank.id, tank.batch_id]));
  const moves = await inChunks([...batchOf.keys()], chunk => completeRows("Transfers", start => ctx.db.from("transfers")
    .select("id, to_occupancy_id, bbl, at, source:vessel_occupancies!transfers_from_occupancy_id_brewery_id_fkey(batch_id)", { count: "exact" })
    .eq("brewery_id", ctx.breweryId).in("to_occupancy_id", chunk).order("at").order("id").range(start, start + PAGE_SIZE - 1)));
  const starts = new Map<string, { batchId: string; at: string; bbl: number }>();
  for (const move of moves) {
    const batchId = batchOf.get(move.to_occupancy_id)!;
    // A move between two tanks of the same batch brings nothing in.
    if (move.source.batch_id === batchId) continue;
    const first = starts.get(batchId);
    const earliest = first && Date.parse(first.at) <= Date.parse(move.at) ? first : { batchId: move.source.batch_id, at: move.at };
    // Barrels are stored to three decimals; the sum is rounded back to them.
    starts.set(batchId, { ...earliest, bbl: Number(((first?.bbl ?? 0) + num(move.bbl)).toFixed(3)) });
  }
  return starts;
}

/** The brewery's brewed batches with these columns, newest brew day first; the caller adds filters and its page range. */
const brewedBatches = <Columns extends string>(ctx: Ctx, columns: Columns) => ctx.db.from("batches").select(columns, { count: "exact" })
  .eq("brewery_id", ctx.breweryId).not("brewed_on", "is", null)
  .order("brewed_on", { ascending: false }).order("batch_no", { ascending: false }).order("id");
/** Load every mash line, plus boil and whirlpool lines with extract. Only mash lines define the grain bill. */
const extractLinesOf = (ctx: Ctx, copies: string[]) => inChunks(copies, chunk => completeRows("Recipe extract lines", start => ctx.db.from("recipe_ingredients")
  .select("recipe_version_id, material_id, per_bbl_qty, extract_snapshot, stage, materials(base_uom)", { count: "exact" })
  .eq("brewery_id", ctx.breweryId).or("stage.eq.mash,and(stage.in.(boil,whirlpool),extract_snapshot.not.is.null)").in("recipe_version_id", chunk)
  .order("id").range(start, start + PAGE_SIZE - 1)));
/** Every gravity reading of these batches, in the order taken. */
const gravityReadingsOf = (ctx: Ctx, batchIds: string[]) => inChunks(batchIds, chunk => completeRows("Fermentation readings", start => ctx.db.from("fermentation_readings")
  .select("id, batch_id, occupancy_id, gravity_plato, at", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("batch_id", chunk)
  .not("gravity_plato", "is", null).order("at").order("id").range(start, start + PAGE_SIZE - 1)));
/** Every brew record of these batches, corrected revisions included. */
const brewRecordsOf = (ctx: Ctx, batchIds: string[]) => inChunks(batchIds, chunk => completeRows("Brew records", start => ctx.db.from("brew_records")
  .select("id, batch_id, initial_bbl, corrects_id", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("batch_id", chunk)
  .order("id").range(start, start + PAGE_SIZE - 1)));
/** Each batch's knockout: the barrels of each turn's current revision, summed. */
function knockoutsOf(records: { id: string; batch_id: string; initial_bbl: unknown; corrects_id: string | null }[]) {
  const knockouts = new Map<string, number>();
  for (const r of currentBrewRecords(records)) {
    const total = (knockouts.get(r.batch_id) ?? 0) + num(r.initial_bbl);
    knockouts.set(r.batch_id, Number(total.toFixed(8)));
  }
  return knockouts;
}

defineQuery({
  name: "get_recipe_outcomes",
  description: "Each brewed batch of a recipe, newest first: OG, FG, ABV, apparent attenuation and brewhouse efficiency (the grain's: a kettle sugar's points come out of the OG first) from its gravity readings and knockout, beside what its own version predicted and assumed. A batch split across tanks that held beer at the same time comes once per tank, with that tank's vessel name and figures and the batch's efficiency. Also each brewed batch of another recipe whose own version has the same mash lines as the requested version (latest by default), with its recipeName, OG and efficiency and no FG, ABV or attenuation; sameGrainBill marks every batch on that grain bill. A batch started from a transfer (split_batch, or record_cellar_transfer with toBatchId) is not listed: it has no brew record and its first reading is beer already fermenting. A figure is null when an input is missing, and efficiency is null until the batch closes. Computed on read, never stored",
  input: z.object({ recipeId: z.string().uuid(), version: z.number().int().positive().optional().describe("The version whose grain bill other recipes' batches are matched on; the latest by default") }), roles: ["admin", "brewer"],
  handler: async (ctx, i): Promise<{ batches: RecipeOutcome[] }> => {
    const [recipe, versions] = await Promise.all([
      unwrap(ctx.db.from("recipes").select("id").eq("brewery_id", ctx.breweryId).eq("id", i.recipeId).maybeSingle()),
      completeRows("Recipe versions", start => ctx.db.from("recipe_versions").select("id, version", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("recipe_id", i.recipeId).order("version").range(start, start + PAGE_SIZE - 1)),
    ]);
    if (!recipe) throw new CommandError("recipe not found", 404, "not_found");
    // The version whose grain bill is matched: the one asked for, else the latest.
    const shown = i.version === undefined ? versions.at(-1) : versions.find((v) => v.version === i.version);
    if (!shown && i.version !== undefined) throw new CommandError("recipe version not found", 404, "not_found");
    // A recipe with no saved version has no batch.
    if (!shown) return { batches: [] };

    // This recipe's brewed batches, and the copy each brewed batch in the brewery points at.
    const [own, brewedCopies] = await Promise.all([
      completeRows("Batches", start => brewedBatches(ctx, OUTCOME_BATCH).eq("recipe_version.recipe_id", i.recipeId).range(start, start + PAGE_SIZE - 1)),
      completeRows("Batches", start => ctx.db.from("batches").select("recipe_version_id", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).not("brewed_on", "is", null).not("recipe_version_id", "is", null)
        .order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const ownCopies = new Set(versions.map((v) => v.id));
    const otherCopies = [...new Set(brewedCopies.map((b) => b.recipe_version_id!))].filter((id) => !ownCopies.has(id));

    // The shown copy and the copies this recipe's batches were brewed from, whole. Another recipe's brewed copy, only
    // what its key needs: its mash lines. Every gravity reading of this recipe's batches.
    const [ownLines, otherKeyLines, ownReadings] = await Promise.all([
      extractLinesOf(ctx, [...new Set([shown.id, ...own.map((b) => b.recipe_version_id!)])]),
      inChunks(otherCopies, chunk => completeRows("Recipe mash lines", start => ctx.db.from("recipe_ingredients")
        .select("recipe_version_id, material_id, per_bbl_qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("stage", "mash").in("recipe_version_id", chunk).order("id").range(start, start + PAGE_SIZE - 1))),
      gravityReadingsOf(ctx, own.map((b) => b.id)),
    ]);
    // The grain bill is the mash lines alone: a kettle sugar does not change it.
    const keyLines = Map.groupBy([...ownLines.filter((line) => line.stage === "mash"), ...otherKeyLines], (line) => line.recipe_version_id);
    const billKey = (versionId: string) => gristKey((keyLines.get(versionId) ?? []).map((line) => ({ materialId: line.material_id, perBbl: num(line.per_bbl_qty) })));
    const shownKey = billKey(shown.id);
    /** This copy has the shown copy's grain bill. A copy with no mash line has none, so it matches nothing. */
    const onShownBill = (versionId: string) => shownKey !== "" && billKey(versionId) === shownKey;
    const sameBill = otherCopies.filter(onShownBill);
    const readingsOf = Map.groupBy(ownReadings, (r) => r.batch_id);
    // The tank stays of this recipe's batches whose gravity was read in more than one.
    const readInSeveral = [...readingsOf.values()].flatMap((taken) => {
      const stays = new Set(taken.flatMap((r) => r.occupancy_id ?? []));
      return stays.size > 1 ? [...stays] : [];
    });

    // The batches other recipes brewed on that grain bill, each with its first gravity reading, and their copies'
    // extract lines. Those tank stays, with each one's vessel and when it held beer.
    const [others, pooledLines, stays] = await Promise.all([
      inChunks(sameBill, chunk => completeRows("Batches", start => brewedBatches(ctx, POOLED_BATCH).in("recipe_version_id", chunk)
        .not("fermentation_readings.gravity_plato", "is", null)
        .order("at", { referencedTable: "fermentation_readings" }).order("id", { referencedTable: "fermentation_readings" })
        .limit(1, { referencedTable: "fermentation_readings" }).range(start, start + PAGE_SIZE - 1))),
      extractLinesOf(ctx, sameBill),
      inChunks(readInSeveral, chunk => completeRows("Tank stays", start => ctx.db.from("vessel_occupancies")
        .select("id, batch_id, vessel_id, started_at, ended_at, vessels(name)", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("id", chunk)
        .order("id").range(start, start + PAGE_SIZE - 1))),
    ]);
    const bills = Map.groupBy([...ownLines, ...pooledLines], (line) => line.recipe_version_id);
    for (const b of others) readingsOf.set(b.id, b.fermentation_readings);
    // Every batch's brew records: a closed batch's give its knockout, and a batch with none may have started from a transfer.
    const candidates = [...own, ...others];
    const records = await brewRecordsOf(ctx, candidates.map((b) => b.id));
    const recorded = new Set(records.map((r) => r.batch_id));
    const fromTransfer = await transferStarts(ctx, candidates.filter((b) => !recorded.has(b.id)).map((b) => b.id));
    // ISO dates sort as text.
    const batches = candidates.filter((b) => !fromTransfer.has(b.id))
      .sort((a, b) => b.brewed_on!.localeCompare(a.brewed_on!) || (b.batch_no ?? 0) - (a.batch_no ?? 0));

    const vesselOf = new Map(stays.map((stay) => [stay.id, { id: stay.vessel_id, name: stay.vessels.name }]));
    type Stay = (typeof stays)[number];
    /** `a` began before `b` ended. A stay still open has not ended. */
    const beganBeforeEnd = (a: Stay, b: Stay) => b.ended_at === null || Date.parse(a.started_at) < Date.parse(b.ended_at);
    // Split across tanks: two of the batch's stays held beer at the same time. A whole-batch transfer ends one stay at
    // the instant the next begins, so those two never did.
    const split = new Set([...Map.groupBy(stays, (stay) => stay.batch_id)]
      .filter(([, held]) => held.some((a, n) => held.slice(n + 1).some((b) => beganBeforeEnd(a, b) && beganBeforeEnd(b, a))))
      .map(([batchId]) => batchId));

    const knockouts = knockoutsOf(records);

    return {
      batches: batches.flatMap((b): RecipeOutcome[] => {
        const copy = b.recipe_version;
        const ingredients = gravityLines(bills.get(b.recipe_version_id!) ?? []);
        const assumptions = { brewhouseEfficiency: num(copy.brewhouse_efficiency), yeastAttenuation: num(copy.yeast_attenuation) };
        const potential = potentialPointsPerBbl(ingredients);
        const kettle = kettlePointsPerBbl(ingredients);
        // Only a closed batch gets a knockout.
        const knockoutBbl = b.closed_at === null ? null : knockouts.get(b.id) ?? null;
        /** The figures of one run of gravity readings in time order: the first is the OG, the last the FG. */
        const measure = (gravity: number[]) => {
          const ogPlato = gravity[0] ?? null;
          const fgPlato = gravity.length > 1 ? gravity[gravity.length - 1] : null;
          return { ogPlato, fgPlato, ...measuredGravity({ ogPlato, fgPlato, potentialPointsPerBbl: potential, kettlePointsPerBbl: kettle, plannedBbl: num(b.planned_bbl), knockoutBbl }) };
        };
        const taken = readingsOf.get(b.id) ?? [];
        const plato = (rows: typeof taken) => rows.map((r) => num(r.gravity_plato));
        const basis = {
          batchId: b.id, batchNo: b.batch_no, version: copy.version, brewedOn: b.brewed_on!, closed: b.closed_at !== null,
          predicted: recipeGravity({ ...assumptions, ingredients }), assumedEfficiency: assumptions.brewhouseEfficiency, assumedAttenuation: assumptions.yeastAttenuation,
          sameGrainBill: onShownBill(b.recipe_version_id!),
        };
        const batch = measure(plato(taken));
        // Brewed as another recipe: its first reading, the only one read, gives the OG and efficiency. The rest follows
        // that recipe's yeast and fermentation, so it is not measured here.
        if (copy.recipe_id !== i.recipeId) return [{ ...basis, ...batch, recipeName: recipeTitle(copy.recipe) }];
        if (!split.has(b.id)) return [{ ...basis, ...batch }];
        const tanks = Map.groupBy(taken.filter((r) => r.occupancy_id !== null), (r) => vesselOf.get(r.occupancy_id!)!.id);
        // Each tank's own readings; the mash was one, so the efficiency is the batch's.
        return [...tanks.values()].map((inTank) => ({
          ...basis, ...measure(plato(inTank)), brewhouseEfficiency: batch.brewhouseEfficiency, vessel: vesselOf.get(inTank[0].occupancy_id!)!.name,
        }));
      }),
    };
  },
});

// The brewery's finished batches, measured on read, for the Recipe numbers sheet to suggest an efficiency and an
// attenuation from (lib/mgr/recipe-assumptions.ts, docs/plans/derived-assumptions.md). A batch counts when it is
// brewed and closed, did not start from a transfer, and its copy predicts gravity: every mash line has an extract
// potential and every line counted is stocked by weight (gravityBlockers). Efficiency is measured as
// get_recipe_outcomes measures it: the first gravity reading less any kettle sugar, and the knockout of each turn's
// current revision. The grain bill is the mash lines alone. Attenuation takes the last reading only when it was
// taken at least 7 days after brew day and is below the first: a reading three days in is beer still fermenting, not
// a final gravity. A batch split across tanks is read as one here (its last reading in any tank), where
// get_recipe_outcomes reads each tank.
// ponytail: every gravity reading of every closed batch is read on each recipe page load, for the first and last
// alone. Fine at hundreds of batches; when it measures slow, read the first and last reading per batch in a view.
const MEASURED_BATCH = "id, batch_no, planned_bbl, brewed_on, recipe_version_id, recipe_version:recipe_versions!inner(mash_schedule)";
/** Days after brew day before a gravity reading counts as the final gravity. */
const FINAL_GRAVITY_DAYS = 7;
defineQuery({
  name: "list_batch_measurements",
  description: `Each brewed, closed batch not started from a transfer whose copy predicts gravity (every mash line has an extract potential and every mash line and kettle sugar is stocked by weight), with the grain bill (gristKey, from the mash lines alone), yeast materials and saccharification rest of that copy, and the brewhouse efficiency (the grain's, with any kettle sugar's points taken out of the OG first) and apparent attenuation it measured (attenuation only from a last gravity reading taken at least ${FINAL_GRAVITY_DAYS} days after brew day, on the brewery's calendar, and below the first)`,
  input: z.object({}), roles: ["admin", "brewer"],
  handler: async (ctx): Promise<BatchMeasurement[]> => {
    const closed = await completeRows("Batches", start => brewedBatches(ctx, MEASURED_BATCH).not("closed_at", "is", null).range(start, start + PAGE_SIZE - 1));
    const copies = [...new Set(closed.map((b) => b.recipe_version_id!))];
    const batchIds = closed.map((b) => b.id);
    const [brewery, extractLines, yeastLines, readings, records] = await Promise.all([
      unwrap(ctx.db.from("staff_brewery").select("timezone").eq("id", ctx.breweryId).single()) as Promise<{ timezone: string }>,
      extractLinesOf(ctx, copies),
      inChunks(copies, chunk => completeRows("Recipe yeast lines", start => ctx.db.from("recipe_ingredients")
        .select("recipe_version_id, material_id, materials!inner(category)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("materials.category", "yeast").in("recipe_version_id", chunk).order("id").range(start, start + PAGE_SIZE - 1))),
      gravityReadingsOf(ctx, batchIds),
      brewRecordsOf(ctx, batchIds),
    ]);
    const recorded = new Set(records.map((r) => r.batch_id));
    const fromTransfer = await transferStarts(ctx, batchIds.filter((id) => !recorded.has(id)));
    const bills = Map.groupBy(extractLines, (line) => line.recipe_version_id);
    const yeastsOf = Map.groupBy(yeastLines, (line) => line.recipe_version_id);
    const readingsOf = Map.groupBy(readings, (r) => r.batch_id);
    const knockouts = knockoutsOf(records);

    return closed.flatMap((b): BatchMeasurement[] => {
      const bill = bills.get(b.recipe_version_id!) ?? [];
      const ingredients = gravityLines(bill);
      const potential = potentialPointsPerBbl(ingredients);
      if (potential === null || fromTransfer.has(b.id)) return [];
      const taken = readingsOf.get(b.id) ?? [];
      const first = taken[0], last = taken.at(-1);
      const ogPlato = first ? num(first.gravity_plato) : null;
      // The reading's day is the brewery's, as brewed_on is: an evening reading is already tomorrow in UTC.
      const final = last !== undefined && breweryDate(brewery.timezone, new Date(last.at)) >= shiftDays(b.brewed_on!, FINAL_GRAVITY_DAYS)
        && num(last.gravity_plato) < ogPlato! ? num(last.gravity_plato) : null;
      const measured = measuredGravity({ ogPlato, fgPlato: final, potentialPointsPerBbl: potential, kettlePointsPerBbl: kettlePointsPerBbl(ingredients), plannedBbl: num(b.planned_bbl), knockoutBbl: knockouts.get(b.id) ?? null });
      return [{
        batchId: b.id, batchNo: b.batch_no, brewedOn: b.brewed_on!,
        // The grain bill is the mash lines alone: a kettle sugar does not change it.
        gristKey: gristKey(bill.filter((line) => line.stage === "mash").map((line) => ({ materialId: line.material_id, perBbl: num(line.per_bbl_qty) }))),
        yeastIds: [...new Set((yeastsOf.get(b.recipe_version_id!) ?? []).map((line) => line.material_id))].sort(),
        // Stored as create_recipe_version's mashStep input gave it.
        mashRestF: saccharificationRest(b.recipe_version.mash_schedule as MashStep[])?.tempF ?? null,
        brewhouseEfficiency: measured.brewhouseEfficiency, apparentAttenuation: measured.apparentAttenuation,
      }];
    });
  },
});

// ------------------------------------------------------------ vessels, batches
const VESSEL_KINDS = ["fermenter", "brite", "barrel", "kettle", "other"] as const;

defineCommand({
  name: "upsert_vessel", description: "Create or rename a vessel: its name, kind and capacity. Contents are never stored here — they are derived from the open occupancy",
  compensation: "Reverse an edit with upsert_vessel and the previous values, or remove a new vessel with delete_vessel.",
  input: z.object({
    id: z.string().uuid().optional().describe("The vessel to edit; omit to create one"),
    name: z.string().trim().min(1).describe("The vessel's name"),
    kind: z.enum(VESSEL_KINDS).describe("What type of vessel this is"),
    // Keep historical raw payloads replayable; the RPC enforces new-write
    // precision only after checking the durable request identity.
    capacityBbl: bbl,
  }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_vessel", {
    p_brewery: ctx.breweryId, p_vessel: i.id ?? null, p_name: i.name, p_kind: i.kind,
    p_capacity_bbl: i.capacityBbl, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "delete_vessel", description: "Delete a vessel that never held beer, or retire one with batch history so that history keeps it; a vessel holding beer is refused. The result's retired flag says which",
  compensation: "Cannot be undone; a retired vessel stays retired, so add a replacement with upsert_vessel.",
  input: z.object({ vesselId: z.string().uuid() }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_vessel", {
    p_brewery: ctx.breweryId, p_vessel: i.vesselId, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "list_vessels", description: "Vessels, alphabetical, with kind and capacity; includes retired vessels when retired is true",
  input: z.object({ retired: z.boolean().optional() }), roles: ["admin", "brewer"],
  handler: (ctx, i) => {
    const query = ctx.db.from("vessels").select("id, name, kind, capacity_bbl, active").eq("brewery_id", ctx.breweryId);
    // A retired vessel can share its name with the one that replaced it.
    return unwrap((i.retired ? query : query.eq("active", true)).order("name").order("id"));
  },
});

// Scheduling is intent: both the brand and the recipe version are optional, and
// they are not cross-checked against each other — a recipe may be brand-less,
// and a batch's identity is only required at packaging.
defineCommand({
  name: "schedule_batch", description: "Pencil a brew day into the calendar: planned date and volume, optionally the brand it is meant to become and the recipe version to brew",
  compensation: "Reverse with cancel_batch.",
  input: z.object({
    intendedBrandId: z.string().uuid().optional(),
    recipeVersionId: z.string().uuid().optional(),
    plannedOn: isoDate,
    plannedBbl: bbl,
    note: z.string().optional(),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("schedule_batch", {
    p_brewery: ctx.breweryId, p_brand: i.intendedBrandId ?? null, p_recipe_version: i.recipeVersionId ?? null,
    p_planned_on: i.plannedOn, p_planned_bbl: i.plannedBbl, p_note: i.note ?? null,
    p_request_id: execution.requestId,
  })),
});

const brewActual = z.object({
  materialId: z.string().uuid(), recipeIngredientId: z.string().uuid().optional(), stage: z.enum(INGREDIENT_STAGES),
  locationId: z.string().uuid(), binId: z.string().uuid(), lotId: z.string().uuid().nullable().optional().describe("The material lot used; null or omitted for an untracked material"),
  qty: z.number().positive().multipleOf(0.0001).describe("How much was used, in the material's base units"),
});
const brewProcess = processInput.extend({
  boilMinutes: z.number().int().nonnegative().optional(), mashWaterGal: z.number().positive().optional(),
  spargeWaterGal: z.number().nonnegative().optional(), targetMashPh: z.number().min(MASH_PH_BOUNDS.min).max(MASH_PH_BOUNDS.max).optional(),
});
// A Prep pull is a brew actual before brew day: no stage, and zero is allowed
// (nothing pulled yet).
const brewPull = brewActual.omit({ stage: true }).extend({ qty: z.number().nonnegative().multipleOf(0.0001).describe("How much is pulled, in the material's base units; 0 means nothing yet") });
function brewPullRow(a: z.infer<typeof brewPull>) {
  return { material_id: a.materialId, recipe_ingredient_id: a.recipeIngredientId ?? null,
    location_id: a.locationId, bin_id: a.binId, lot_id: a.lotId ?? null, qty: a.qty };
}
function brewActualRows(actuals: z.infer<typeof brewActual>[]) {
  return actuals.map(a => ({ ...brewPullRow(a), stage: a.stage }));
}

defineQuery({
  name: "get_brew_day_plan", description: "Pinned recipe plan and available exact material sources for actual brew-day confirmation",
  roles: ["admin", "brewer"], input: z.object({ batchId: z.string().uuid() }),
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_brew_day_plan", { p_brewery: ctx.breweryId, p_batch: i.batchId })),
});
defineQuery({
  name: "get_brew_record", description: "Frozen brew revisions and source-linked additions. An ingredients_pending revision still needs reconciliation only if no later record corrects it.",
  roles: ["admin", "brewer"], input: z.object({ batchId: z.string().uuid() }),
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_brew_record", { p_brewery: ctx.breweryId, p_batch: i.batchId })),
});

// The first turn stamps batches.brewed_on and opens its vessel occupancy.
// Later same-batch turns top up that open tank without moving the first date.
// A first turn still refuses overlapping occupancies, including backdated ones.
defineCommand({
  name: "record_brew_day", description: "Record a brew turn and its process, opening or topping up its tank. Only the first turn can include startingGravityPlato, saved as the tank's first reading. Confirm actual ingredients or mark them pending for later reconciliation without consuming stock.",
  compensation: "Cannot be undone. Use void_fermentation_reading to correct starting gravity and correct_brew_record to correct the brew turn.",
  input: z.object({
    batchId: z.string().uuid(),
    vesselId: z.string().uuid(),
    initialBbl: z.number().positive(),
    brewedOn: isoDate, actuals: z.array(brewActual).optional(), process: brewProcess.optional(), confirmEmpty: z.boolean().optional(),
    startingGravityPlato: z.number().optional(),
    ingredientsPending: z.boolean().optional(),
  }).refine(i => !i.ingredientsPending || (i.actuals === undefined && !i.confirmEmpty), {
    message: "Ingredients pending cannot be combined with actuals or confirmation of zero use.", path: ["ingredientsPending"],
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_brew_day", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_vessel: i.vesselId,
    p_actuals: i.actuals && brewActualRows(i.actuals), p_process: i.process, p_confirm_empty: i.confirmEmpty,
    p_ingredients_pending: i.ingredientsPending,
    p_starting_gravity_plato: i.startingGravityPlato,
    p_initial_bbl: i.initialBbl, p_brewed_on: i.brewedOn, p_request_id: execution.requestId,
  })),
});

// Prep is a draft: a full replace of the batch's pulls and planned tank, read
// back by get_brew_day_plan. record_brew_day still does the consuming.
defineCommand({
  name: "save_batch_pulls", description: "Prep saves the lots and amounts pulled for a planned batch and its planned tank; moves no stock. One recipe line may have several pulls, each from its own lot and bin",
  compensation: "Reverse with save_batch_pulls and the previous pulls before brew day.",
  input: z.object({ batchId: z.string().uuid(), vesselId: z.string().uuid().nullable(), lines: z.array(brewPull) }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("save_batch_pulls", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_vessel: i.vesselId, p_lines: i.lines.map(brewPullRow), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "correct_brew_record", description: "Reconcile pending ingredients or correct a brew turn using linked material compensation and replacement actuals, even after packaging or completion. Volume changes require an open occupancy with sufficient volume and unfiled books.",
  compensation: "Reverse by correcting the latest revision again with correct_brew_record.",
  input: z.object({ recordId: z.string().uuid().describe("The brew record to correct"), reason: z.string().trim().min(1).describe("Why the brew record is corrected"), initialBbl: z.number().positive().multipleOf(0.001),
    actuals: z.array(brewActual),
    process: brewProcess.optional().describe("The turn's process readings. Leave it out to keep the recorded ones. When sent it replaces all of them, so {} clears them"),
    confirmEmpty: z.boolean().default(false) }),
  roles: ["admin", "brewer"],
  handler: async (ctx, i, execution) => {
    // A brew record is never edited, so this read cannot change between a request and its retry.
    const process = i.process ?? (await unwrap(ctx.db.from("brew_records").select("process").eq("brewery_id", ctx.breweryId).eq("id", i.recordId).maybeSingle()))?.process ?? {};
    return unwrap(ctx.db.rpc("correct_brew_record", {
      p_brewery: ctx.breweryId, p_record: i.recordId, p_reason: i.reason, p_initial_bbl: i.initialBbl,
      p_actuals: brewActualRows(i.actuals), p_process: process, p_confirm_empty: i.confirmEmpty, p_request_id: execution.requestId,
    }));
  },
});

// Imported history (docs/plans/readings-on-batch.md): brew and close a planned
// batch on past dates with no tank and no completion loss, only before the
// books opened. An actual OG is a gravity reading dated the brew day, not a
// process field.
defineCommand({
  name: "record_historical_batch", description: "Admin only: record a past batch brewed and closed before the books opened, with its knockout volume and process but no tank stay and no completion loss",
  compensation: "Cannot be undone; correct_brew_record cannot change its knockout volume.",
  input: z.object({ batchId: z.string().uuid(), brewedOn: isoDate, closedOn: isoDate,
    knockoutBbl: z.number().positive().multipleOf(0.001), process: brewProcess.default({}) }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_historical_batch", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_brewed_on: i.brewedOn, p_closed_on: i.closedOn,
    p_knockout_bbl: i.knockoutBbl, p_process: i.process, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "cancel_batch", description: "Cancel an unstarted batch plan; retains history and refuses recorded physical work",
  compensation: "Cannot be undone; plan a new batch with schedule_batch.",
  input: z.object({ batchId: z.string().uuid() }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("cancel_batch", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "reschedule_batch", description: "Change an unstarted batch plan's date and, with plannedBbl, its planned barrels; retains history and refuses recorded physical work. The barrels cannot change while the batch has a release that is not withdrawn, and cannot be lowered below what is already confirmed on the batch",
  compensation: "Reverse with reschedule_batch and the previous date and barrels.",
  input: z.object({ batchId: z.string().uuid(), plannedOn: isoDate, plannedBbl: bbl.optional().describe("The batch's new planned barrels; leave it out to keep them") }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("reschedule_batch", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_planned_on: i.plannedOn, p_planned_bbl: i.plannedBbl, p_request_id: execution.requestId,
  })),
});

// A batch's brand after scheduling, until it is cancelled, completed, packaged or released; after
// packaging or completion only an empty brand, filled with the one brand its packaging runs packaged.
defineCommand({
  name: "set_batch_brand", description: "Set the brand of a batch that is not cancelled, completed, packaged or released. A packaged or completed batch with no brand may be given the one brand its packaging runs packaged (get_brew_day's packagingBrandIds)",
  compensation: "Reverse with set_batch_brand and the previous brand; a batch that had none cannot be cleared.",
  input: z.object({ batchId: z.string().uuid(), brandId: z.string().uuid() }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_batch_brand", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_brand: i.brandId, p_request_id: execution.requestId,
  })),
});

// The recipe of a planned batch, or of one that started from a transfer (a split). A brewed batch keeps the recipe its
// brew record froze.
defineCommand({
  name: "set_batch_recipe", description: "Set the recipe version of a planned batch, or of a batch that started from a transfer, such as a split given the base recipe. A planned batch takes the latest version of that recipe, even when an older one is named. It cannot take a recipe that starts from a base, and a changed recipe drops its saved Prep pulls. Refused for a brewed, completed or cancelled batch",
  compensation: "Reverse with set_batch_recipe and the previous recipe version; a batch that had none cannot be cleared.",
  input: z.object({ batchId: z.string().uuid(), recipeVersionId: z.string().uuid() }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_batch_recipe", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_recipe_version: i.recipeVersionId, p_request_id: execution.requestId,
  })),
});

// Optional many-to-one embeds preserve batch plans without a brand or recipe.
type BatchRow = {
  id: string; batch_no: number | null; intended_brand_id: string | null; recipe_version_id: string | null;
  planned_on: string; planned_bbl: number; brewed_on: string | null; closed_at: string | null; cancelled_at: string | null;
  completion_adjustment_id: string | null; note: string | null;
  brand: { name: string } | null; recipe_version: { recipe: TitledRecipe | null } | null;
};

const BATCH_COLUMNS = "id, batch_no, intended_brand_id, recipe_version_id, planned_on, planned_bbl, brewed_on, closed_at, cancelled_at, completion_adjustment_id, note, brand:brands(name), recipe_version:recipe_versions(recipe:recipes(name, brand:brands(name, alias)))";

/** Each batch's first gravity reading, its OG, by batch id; with `last`, its last one instead, the gravity it
 *  finished at. A batch with no gravity reading has no entry. */
async function gravityReadings(ctx: Ctx, batchIds: string[], last = false) {
  const rows = await inChunks(batchIds, chunk => completeRows("Batches", start => ctx.db.from("batches")
    .select("id, fermentation_readings(id, gravity_plato)", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("id", chunk)
    .not("fermentation_readings.gravity_plato", "is", null)
    .order("at", { referencedTable: "fermentation_readings", ascending: !last }).order("id", { referencedTable: "fermentation_readings", ascending: !last })
    .limit(1, { referencedTable: "fermentation_readings" }).order("id").range(start, start + PAGE_SIZE - 1)));
  return new Map(rows.flatMap(r => r.fermentation_readings.map(reading => [r.id, { id: reading.id, gravity_plato: num(reading.gravity_plato) }] as const)));
}

/** Only brewed, unfinished batches need occupancy reads. History has no current vessels.
 *  With readings, each of those batches also carries og_reading, its first gravity reading, null when it has none,
 *  and each of its tanks carries current_gravity, the gravity its ABV so far is measured to: the tank's own newest
 *  gravity reading. Gravity is read in the fermenter and rarely in the brite, so a tank with none of its own takes
 *  the batch's newest one from before beer last came into it. A later reading belongs to beer that stayed behind.
 *  Readings taken in the tank the beer came from, or in no tank, win over another tank's: a split's halves differ. */
async function batchListRows<T extends BatchRow>(ctx: Ctx, batches: T[], readings = false) {
  const brewedIds: string[] = [], activeIds: string[] = [];
  for (const batch of batches) {
    if (!batch.brewed_on || batch.cancelled_at) continue;
    brewedIds.push(batch.id);
    if (!batch.closed_at) activeIds.push(batch.id);
  }
  const [vessels, gravity, records] = await Promise.all([
    openVessels(ctx, activeIds, readings),
    readings ? gravityReadingsOf(ctx, activeIds) : undefined,
    brewRecordsOf(ctx, brewedIds),
  ]);
  const knockouts = knockoutsOf(records);
  const takenOf = gravity && Map.groupBy(gravity, r => r.batch_id);
  const reading = (g?: { id: string; gravity_plato: number | null }) => g ? { id: g.id, gravity_plato: num(g.gravity_plato) } : null;
  return batches.map(({ brand, recipe_version, ...batch }) => {
    const open = vessels.get(batch.id) ?? [];
    const taken = takenOf?.get(batch.id) ?? [];
    return {
      ...batch,
      ...(takenOf && batch.brewed_on && !batch.closed_at && { og_reading: reading(taken[0]) }),
      knockout_bbl: knockouts.get(batch.id) ?? null,
      brand_name: brand?.name ?? null,
      recipe_name: recipe_version?.recipe ? recipeTitle(recipe_version.recipe) : null,
      vessel_name: open.map(v => v.vessel_name).join(", ") || null,
      active_occupancies: takenOf ? open.map(({ arrived, ...v }) => {
        const before = taken.filter(g => Date.parse(g.at) <= Date.parse(arrived!.at));
        const fromSource = before.findLast(g => g.occupancy_id === null || g.occupancy_id === arrived!.from_occupancy_id);
        return { ...v, current_gravity: reading(v.recent_gravity?.[0] ?? fromSource ?? before.at(-1)) };
      }) : open,
    };
  });
}

// The open occupancies (ended_at is null) are where a batch physically is; the
// gist exclusion on vessel_occupancies guarantees at most one per vessel, but a
// partial transfer leaves one batch open in several vessels. Each batch maps to
// all of them, oldest first, so the brew-day tank (created first) leads. Ids go
// 100 per read so the URL stays bounded (#469); a batch's rows all land in one
// chunk, so the per-chunk order is the per-batch order. withReadings embeds each
// occupancy's newest fermentation reading and its last two gravity readings
// (recent_gravity, newest first), so the Batches list and Cellar map can figure
// ABV past a temperature-only check and tell a steady gravity from a falling one.
// It also gives arrived, when beer last came into the tank and the tank it came
// from: the newest transfer in, or the tank's start when none did (a brew).
// batchListRows reads it and drops it.
type RecentGravity = { id: string; at: string; gravity_plato: number };
type OpenVessel = { id: string; vessel_id: string; initial_bbl: number; started_at: string; vessel_name: string; latest_reading?: VesselReading | null; recent_gravity?: RecentGravity[]; arrived?: { at: string; from_occupancy_id?: string } };
type OpenRow = { id: string; batch_id: string; vessel_id: string; initial_bbl: number; started_at: string; latest?: VesselReading[]; recent_gravity?: RecentGravity[]; arrivals?: { at: string; from_occupancy_id: string }[] };
async function openVessels(ctx: Ctx, batchIds: string[], withReadings = false) {
  const rows = await inChunks(batchIds, async (chunk): Promise<OpenRow[]> => {
    const columns = "id, batch_id, vessel_id, initial_bbl, started_at";
    const open = ctx.db.from("vessel_occupancies").select(withReadings ? `${columns}, latest:fermentation_readings(id,at,temp_f,gravity_plato,ph,note), recent_gravity:fermentation_readings(id,at,gravity_plato), arrivals:transfers!transfers_to_occupancy_id_brewery_id_fkey(at,from_occupancy_id)` : columns)
      .in("batch_id", chunk).is("ended_at", null).order("created_at").order("id");
    return (await unwrap(withReadings ? open
      // Both embeds read fermentation_readings, so each is aliased and ordered by its alias:
      // ordered by the table name, PostgREST left the newest-first order off one of them.
      .order("at", { referencedTable: "latest", ascending: false })
      .order("id", { referencedTable: "latest", ascending: false })
      .limit(1, { referencedTable: "latest" })
      .not("recent_gravity.gravity_plato", "is", null)
      .order("at", { referencedTable: "recent_gravity", ascending: false })
      .order("id", { referencedTable: "recent_gravity", ascending: false })
      .limit(2, { referencedTable: "recent_gravity" })
      .order("at", { referencedTable: "arrivals", ascending: false })
      .order("id", { referencedTable: "arrivals", ascending: false })
      .limit(1, { referencedTable: "arrivals" }) : open) ?? []) as unknown as OpenRow[];
  });
  const byBatch = new Map<string, OpenVessel[]>();
  if (rows.length === 0) return byBatch;
  const vessels = await inChunks([...new Set(rows.map((r) => r.vessel_id as string))],
    async chunk => (await unwrap(ctx.db.from("vessels").select("id, name").in("id", chunk))) ?? []);
  const names = new Map(vessels.map((v) => [v.id as string, v.name as string]));
  for (const r of rows) {
    const list = byBatch.get(r.batch_id as string) ?? [];
    list.push({
      id: r.id as string, vessel_id: r.vessel_id as string, initial_bbl: num(r.initial_bbl),
      started_at: r.started_at as string, vessel_name: names.get(r.vessel_id as string) ?? "",
      ...(r.latest && { latest_reading: r.latest[0] ?? null }),
      ...(r.recent_gravity && { recent_gravity: r.recent_gravity.map(g => ({ ...g, gravity_plato: num(g.gravity_plato) })) }),
      ...(r.arrivals && { arrived: r.arrivals[0] ?? { at: r.started_at } }),
    });
    byBatch.set(r.batch_id as string, list);
  }
  return byBatch;
}

defineQuery({
  name: "list_batches", description: "The production schedule: unfinished batches by planned date, soonest first for plans alone (open: false), newest first otherwise. Includes brand, recipe, current vessels and knockout_bbl (the sum of the latest revision of each brew turn, null without a brew record). For brewed, unclosed batches, readings adds each open occupancy's latest reading, its last two gravity readings (recent_gravity, newest first), the gravity its ABV so far is measured to (current_gravity: its own newest gravity reading, or, when it has none, the batch's newest from before beer last came into the occupancy, preferring one taken in the occupancy it came from; null otherwise), and the batch's first gravity reading (og_reading, null when it has none). Use list_batch_history for completed or cancelled batches.",
  input: z.object({
    readings: z.boolean().optional().describe("Add each active occupancy's latest fermentation reading, last two gravity readings and current gravity, and each active batch's first gravity reading"),
    open: z.boolean().optional().describe("True keeps brewed, unclosed batches; false keeps unstarted plans; omitted returns both"),
  }), roles: ["admin", "brewer"],
  handler: async (ctx, i) => {
    const batches = await completeRows<BatchRow>("Batches", start => {
      let q = ctx.db.from("batches").select(BATCH_COLUMNS, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).is("closed_at", null).is("cancelled_at", null);
      if (i.open === true) q = q.not("brewed_on", "is", null);
      if (i.open === false) q = q.is("brewed_on", null);
      return q.order("planned_on", { ascending: i.open === false }).order("id").range(start, start + PAGE_SIZE - 1);
    });
    return batchListRows(ctx, batches, i.readings);
  },
});

defineQuery({
  name: "list_batch_history", description: "One page of completed or cancelled batches, newest created first, with brand, embedded recipe and knockout_bbl (the sum of the latest revision of each brew turn, null without a brew record). Each completed batch also carries its first and last gravity readings (og_reading and fg_reading, each null when it has no gravity reading)",
  input: numberedHistorySchema({ status: z.enum(["completed", "cancelled"]).describe("Which finished batches to list") }), roles: ["admin", "brewer"],
  handler: async (ctx, i) => {
    let q = ctx.db.from("batches").select(`${BATCH_COLUMNS}, created_at`, { count: i.page === undefined ? undefined : "exact" })
      .eq("brewery_id", ctx.breweryId).limit(i.limit + 1);
    q = i.status === "cancelled" ? q.not("cancelled_at", "is", null) : q.not("closed_at", "is", null).is("cancelled_at", null);
    const page = await readHistory<BatchRow & HistoryRow>(q, i);
    const rows = await batchListRows(ctx, page.rows);
    if (i.status === "cancelled") return { ...page, rows };
    const ids = page.rows.map(b => b.id);
    const [ogs, fgs] = await Promise.all([gravityReadings(ctx, ids), gravityReadings(ctx, ids, true)]);
    return { ...page, rows: rows.map(row => ({ ...row, og_reading: ogs.get(row.id) ?? null, fg_reading: fgs.get(row.id) ?? null })) };
  },
});

/** Where a batch with no brew record got its beer: the batch it started from by transfer (number and brand), the
 *  barrels transferred in from other batches, and when the first arrived. Null for a batch that was brewed. */
async function startedFrom(ctx: Ctx, batchId: string) {
  const records = await unwrap(ctx.db.from("brew_records").select("id").eq("brewery_id", ctx.breweryId).eq("batch_id", batchId).limit(1));
  if (records?.length) return null;
  const start = (await transferStarts(ctx, [batchId])).get(batchId);
  if (!start) return null;
  // single() fails the read when the row is missing, so the source batch is there.
  const source = (await unwrap(ctx.db.from("batches").select("id, batch_no, intended_brand_id").eq("brewery_id", ctx.breweryId).eq("id", start.batchId).single()))!;
  const brands = await brandNames(ctx, [source.intended_brand_id]);
  return { batch_id: source.id, batch_no: source.batch_no, brand_name: source.intended_brand_id ? brands.get(source.intended_brand_id) ?? null : null, bbl: start.bbl, at: start.at };
}

/** Keep each original loss traceable while showing its net unrecovered volume.
 *  Reclassification changes the class, not the total lost. Dates match report_cellar_removals. */
async function batchLosses(ctx: Ctx, batchId: string, completionId: string | null) {
  const [adjustments, recoveries] = await Promise.all([
    completeRows("Batch losses", start => ctx.db.from("volume_adjustments")
      .select("id, bbl, occurred_on, created_at, breweries(timezone), vessel_occupancies!inner(vessels(name))", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("vessel_occupancies.batch_id", batchId)
      .eq("reason", "loss").eq("removal_class", "loss").lt("bbl", 0).is("reclassification_id", null)
      .order("created_at").order("id").range(start, start + PAGE_SIZE - 1)),
    completeRows("Batch loss recoveries", start => ctx.db.from("volume_adjustments")
      .select("id, recovered_loss_id, bbl, vessel_occupancies!inner(batch_id)", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("vessel_occupancies.batch_id", batchId)
      .not("recovered_loss_id", "is", null).order("id").range(start, start + PAGE_SIZE - 1)),
  ]);
  const recovered = new Map<string, number>();
  for (const row of recoveries) {
    recovered.set(row.recovered_loss_id!, (recovered.get(row.recovered_loss_id!) ?? 0) + row.bbl);
  }
  const losses: BatchLossHistory["losses"] = adjustments.map(row => ({
    id: row.id, on: row.occurred_on ?? breweryDate(row.breweries.timezone, new Date(row.created_at)),
    vesselName: row.vessel_occupancies.vessels.name, originalBbl: -row.bbl,
    bbl: Number((-row.bbl - (recovered.get(row.id) ?? 0)).toFixed(8)),
    kind: row.id === completionId ? "completion" : "transfer",
  }));
  return losses.sort((a, b) => a.on.localeCompare(b.on));
}

defineQuery({
  name: "get_brew_day", description: "One batch, its intended brand and oldest open tank. initial_bbl is the opening knockout, zero on a transfer. For a batch started by transfer, startedFrom gives the first source (batch_id, batch_no, brand_name), total bbl transferred in and first arrival time (at); otherwise null. For active and completed batches, lossHistory gives the adjusted baselineBbl and losses (id, on, vesselName, kind, originalBbl, net bbl) in effective date order. Original loss roots remain traceable after additional packaging reduces their net volume. A completion loss covers the whole batch, not just the tank it was posted to. On completion, closed_at is set, writeOffBbl is the net completion loss (null if none) and packagedBbl is the packaged volume including imported runs (null if unknown). Both volumes are null before completion. packagingBrandIds lists distinct non-cancelled run brands. Use list_batch_packaging_runs for packaging history",
  input: z.object({ batchId: z.string().uuid() }), roles: ["admin", "brewer"],
  handler: async (ctx, i) => {
    const batch = await unwrap(ctx.db.from("batches")
      .select("id, batch_no, intended_brand_id, recipe_version_id, planned_on, planned_bbl, brewed_on, closed_at, cancelled_at, completion_adjustment_id, note")
      .eq("brewery_id", ctx.breweryId).eq("id", i.batchId).maybeSingle());
    if (!batch) throw new CommandError("batch not found", 404, "not_found");
    const recorded = batch.brewed_on || batch.closed_at;
    const [vessels, brands, from, losses, balance, packaging] = await Promise.all([
      openVessels(ctx, [i.batchId]),
      brandNames(ctx, [batch.intended_brand_id]),
      // An unbrewed plan has no tank, so nothing was transferred in.
      batch.brewed_on ? startedFrom(ctx, i.batchId) : null,
      recorded ? batchLosses(ctx, i.batchId, batch.completion_adjustment_id) : [],
      recorded ? unwrap(ctx.db.rpc("get_batch_volume_balance", { p_brewery: ctx.breweryId, p_batch: i.batchId })) : null,
      batchPackagingSummary(ctx, i.batchId),
    ]);
    const brand_name = batch.intended_brand_id ? brands.get(batch.intended_brand_id) ?? null : null;
    return { batch: { ...batch, brand_name }, occupancy: vessels.get(i.batchId)?.[0] ?? null, startedFrom: from,
      lossHistory: balance ? { baselineBbl: balance.baselineBbl, losses } : null,
      writeOffBbl: losses.find(loss => loss.kind === "completion")?.bbl ?? null,
      // The balance counts frozen production movements, not imported lots (#1480).
      packagedBbl: batch.closed_at && balance && packaging.importedBbl !== undefined ? balance.packagedBbl + packaging.importedBbl : null,
      packagingBrandIds: packaging.brandIds };
  },
});

defineQuery({
  name: "get_batch_completion_preview",
  description: "Preview the server-derived batch baseline, frozen packaged volume, prior attributed removals, residual and completion threshold. today is the brewery's current day, the latest completedOn that complete_batch accepts",
  input: z.object({ batchId: z.string().uuid() }),
  roles: ["admin", "brewer"],
  handler: async (ctx, i) => {
    const [preview, today] = await Promise.all([
      unwrap(ctx.db.rpc("get_batch_completion_preview", { p_brewery: ctx.breweryId, p_batch: i.batchId })),
      breweryToday(ctx),
    ]);
    return { ...preview as object, today };
  },
});

defineCommand({
  name: "complete_batch",
  description: "Close a brewed batch and its open occupancies; beer still in tanks at the threshold requires confirmInTankBbl equal to the previewed inTankBbl being written off as loss. With completedOn the tanks end on that earlier day, so the next brew in them can be dated then, and the write-off is reported on that day",
  compensation: "Cannot be undone; a batch never reopens, but reattribute_loss can reclassify its loss.",
  input: z.object({
    batchId: z.string().uuid(),
    confirmInTankBbl: z.number().nonnegative().optional(),
    completedOn: isoDate.optional().describe("The day the tanks were emptied, when it was not today: not in the future, not before the tanks held the beer, and not before a later reading, transfer, adjustment, addition, brew turn or packaged lot"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("complete_batch", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_request_id: execution.requestId,
    p_confirm_in_tank_bbl: i.confirmInTankBbl, p_on: i.completedOn,
  })),
});

// ------------------------------------------------------------ cellar
// Moving beer writes one ledger row; nothing stores a volume. What is in a
// vessel is derived (occupancy_volumes), so the RPC's job is to write the
// transfer, open a receiving occupancy when the target vessel is empty, and
// close the source only once the view says it is empty.
const transferredOn = isoDate.optional().describe("The day the beer moved, when it was not today: no earlier than the day both tanks held their beer, and not in the future");
defineCommand({
  name: "record_cellar_transfer",
  description: "Move beer out of one occupancy into a vessel: opens an occupancy if the vessel is empty, blends into the open one if it is not, and closes the source when it empties. With toBatchId the vessel must be empty and the occupancy it opens starts that planned batch, brewed on the transfer's day, instead of continuing the source's batch. With transferredOn the transfer, its loss and the tank or batch it starts are dated on that day",
  compensation: "Cannot be undone; a cellar transfer has no correction.",
  input: z.object({
    fromOccupancyId: z.string().uuid(),
    toVesselId: z.string().uuid(),
    volumeBbl: z.number().positive(),
    lossBbl: z.number().nonnegative().optional(),
    toBatchId: z.string().uuid().optional().describe("A planned, unbrewed batch to start in the empty destination vessel from this beer"),
    transferredOn,
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_cellar_transfer", {
    p_brewery: ctx.breweryId, p_from_occupancy: i.fromOccupancyId, p_to_vessel: i.toVesselId,
    p_volume_bbl: i.volumeBbl, p_loss_bbl: i.lossBbl ?? 0, p_request_id: execution.requestId,
    p_to_batch: i.toBatchId, p_on: i.transferredOn,
  })),
});

defineCommand({
  name: "record_cellar_loss",
  description: "Record all beer remaining in an open source tank after a cellar transfer as loss and end only that occupancy, keeping the batch and its other tanks open. confirmInTankBbl must match its current positive volume, and no started packaging run may draw from it. With lostOn the loss and emptied tank are dated on that earlier brewery-local day",
  compensation: "Cannot be undone; the tank stay never reopens, but reattribute_loss can reclassify its loss.",
  input: z.object({
    occupancyId: z.string().uuid(),
    confirmInTankBbl: z.number().positive().describe("The exact bbl for this tank's occupancy_id in list_occupancies, not the batch total"),
    lostOn: isoDate.optional().describe("The day the remaining beer was lost, when it was not today: not in the future, not before the tank held the beer, and not before a later reading, transfer, adjustment, addition, brew turn or packaged lot"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_cellar_loss", {
    p_brewery: ctx.breweryId, p_occupancy: i.occupancyId,
    p_confirm_in_tank_bbl: i.confirmInTankBbl, p_request_id: execution.requestId, p_on: i.lostOn,
  })),
});

// schedule_batch and record_cellar_transfer with toBatchId in one step (#1970):
// the batch is planned for the day and the barrels of the transfer that starts it.
defineCommand({
  name: "split_batch",
  description: "Split part of a tank into a new batch: moves the beer out of one occupancy into an empty vessel and starts a new batch of the given brand there, with no brew day. The source batch keeps the rest. Without recipeVersionId the new batch takes the latest version of the one recipe that brews its brand, or none when no recipe or several do",
  compensation: "Cannot be undone; a cellar transfer has no correction.",
  input: z.object({
    fromOccupancyId: z.string().uuid(),
    toVesselId: z.string().uuid(),
    volumeBbl: z.number().positive(),
    lossBbl: z.number().nonnegative().optional(),
    intendedBrandId: z.string().uuid(),
    recipeVersionId: z.string().uuid().optional(),
    transferredOn,
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("split_batch", {
    p_brewery: ctx.breweryId, p_from_occupancy: i.fromOccupancyId, p_to_vessel: i.toVesselId,
    p_volume_bbl: i.volumeBbl, p_loss_bbl: i.lossBbl ?? 0, p_brand: i.intendedBrandId,
    p_recipe_version: i.recipeVersionId ?? null, p_on: i.transferredOn ?? null, p_request_id: execution.requestId,
  })),
});

// Manual entry only, in °F and °Plato (brewing-domain.md). Each of temperature,
// gravity and pH is optional, but a reading carries at least one; a closed
// occupancy takes none at all, and neither does a live closed batch.
defineCommand({
  name: "record_fermentation_reading",
  description: "Log one timestamped fermentation reading against an open occupancy, a brewed batch, or both (the occupancy must hold the batch); at cannot be in the future or, on an occupancy, before the day it took the beer; this is the only current operation eligible for exact offline replay",
  compensation: "Correct or void it with void_fermentation_reading; both keep the original in the log.",
  input: fermentationReadingInput,
  roles: [...fermentationReadingOfflinePolicy.roles],
  idempotency: fermentationReadingOfflinePolicy.idempotency,
  offlineReplay: fermentationReadingOfflinePolicy.offlineReplay,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_fermentation_reading", {
    p_brewery: ctx.breweryId, p_batch: i.batchId ?? null, p_occupancy: i.occupancyId ?? null, p_at: i.at, p_temp_f: i.tempF ?? null,
    p_gravity_plato: i.gravityPlato ?? null, p_ph: i.ph ?? null, p_note: i.note ?? null,
    p_request_id: execution.requestId,
  })),
});

// The only way to fix a reading (docs: staff guide, "Correct a reading"). The row
// moves to fermentation_reading_voids, so no reader of fermentation_readings has
// to skip it. A completed batch takes no new reading, but it can be corrected here.
defineCommand({
  name: "void_fermentation_reading",
  description: "Void a mistyped or misplaced fermentation reading with a reason, on an open or a completed batch. Every gravity, ABV and attenuation figure, reading-overdue reminder and backdating check stops using it; the log keeps it marked voided. With replacement, its temperature, gravity, pH and note are recorded in its place at the same time and tank; a value left out is blank, not copied. Returns readingId and replacementId (null with no replacement)",
  compensation: "Cannot be undone. Record the reading again while its tank holds the beer, or by batchId on a batch that was never in a tank; any other completed batch takes no new reading.",
  input: z.object({
    readingId: z.string().uuid().describe("The reading's id, from list_fermentation_readings"),
    reason: z.string().trim().min(1).max(500).describe("Why the reading is wrong"),
    replacement: readingReplacementInput.optional().describe("The right values; leave it out to void the reading only"),
  }),
  roles: ["admin", "brewer"], requiresConfirmation: true,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("void_fermentation_reading", {
    p_brewery: ctx.breweryId, p_reading: i.readingId, p_reason: i.reason, p_temp_f: i.replacement?.tempF ?? null,
    p_gravity_plato: i.replacement?.gravityPlato ?? null, p_ph: i.replacement?.ph ?? null, p_note: i.replacement?.note ?? null,
    p_request_id: execution.requestId,
  })),
});

// The staff_read policies on both tables scope this to the caller's brewery.
const READING_COLUMNS = "id, occupancy_id, at, temp_f, gravity_plato, ph, note, vessel_occupancies(vessels(name))";
defineQuery({
  name: "list_fermentation_readings",
  description: "Readings logged against one occupancy, or against one batch in any tank, newest first, each with its vessel_name (null when it names no tank). voided adds the voided readings, each with its void_reason; no figure uses those",
  input: z.object({
    occupancyId: z.string().uuid().optional(), batchId: z.string().uuid().optional(),
    voided: z.boolean().optional().describe("True adds voided readings"),
  }).refine((i) => i.occupancyId || i.batchId, { message: "name a tank or a batch" }),
  roles: ["admin", "brewer"],
  handler: async (ctx, i): Promise<LoggedReading[]> => {
    const scope = { ...(i.occupancyId && { occupancy_id: i.occupancyId }), ...(i.batchId && { batch_id: i.batchId }) };
    const [live, voided] = await Promise.all([
      completeRows("Fermentation readings", start => ctx.db.from("fermentation_readings").select(READING_COLUMNS, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).match(scope).order("at", { ascending: false }).order("id").range(start, start + PAGE_SIZE - 1)),
      i.voided ? completeRows("Voided readings", start => ctx.db.from("fermentation_reading_voids").select(`${READING_COLUMNS}, reason`, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).match(scope).order("at", { ascending: false }).order("id").range(start, start + PAGE_SIZE - 1)) : [],
    ]);
    const row = ({ vessel_occupancies: tank, ...reading }: (typeof live)[number]) => ({ ...reading, vessel_name: tank?.vessels.name ?? null });
    // A replacement shares its voided reading's time and comes first: the sort keeps this order.
    return [...live.map(row), ...voided.map(({ reason, ...reading }) => ({ ...row(reading), void_reason: reason }))]
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  },
});

export {};

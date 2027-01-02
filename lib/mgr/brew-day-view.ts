import { BREW_DAY_STAGES, isBrewDayStage, type FermentationStage, type IngredientStage } from "./recipe-process-view";
import { recipeTitle } from "./labels";
import { materialSourceKey, restoreSources } from "./material-source";
import { batchQty, fromPacks, perBblForPacks, type QuantityBasis } from "./pack-qty";
import { fromTicks, isNumber, numberNotationError, toTicks } from "./quantity-input";
import { MASH_PH_BOUNDS, READING_BOUNDS } from "@/lib/composer/offline-policy";
import { isoDate } from "@/lib/commands/registry";
import { submitReason } from "./submit-reason";
// lib/mgr/brew-day-view.ts — view-model for Brew day.
/** What turning on Ingredients pending does, under its switch on both brew-day forms. */
export const INGREDIENTS_PENDING = "Nothing comes off stock until you reconcile the ingredients here. Packages closed before then stay uncosted.";

export type BrewDayLotView = { key: string; title: string; detail: string };
/** `holding` is set on a vessel with beer in it now: the batch there ("Pils · B-0409"), or "" when it has no name. */
export type BrewDayVessel = { id: string; name: string; kind: string; capacity_bbl: number; holding?: string };

/** Vessel pick options in name order with numbers counted (FV2 before FV10): "FV3 · fermenter · 25.5 bbl", and
 *  " · in use: Pils · B-0409" on one holding beer. An occupied tank stays offered: record_brew_day decides an overlap. */
export const vesselOptions = (vessels: BrewDayVessel[]) =>
  vessels.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map(item => {
    const inUse = item.holding === undefined ? "" : ` · in use${item.holding ? `: ${item.holding}` : ""}`;
    return { value: item.id, label: `${item.name} · ${item.kind} · ${Number(item.capacity_bbl)} bbl${inUse}` };
  });

export type BrewMaterialSource = { material_id: string; material_name: string; unit: string; location_id: string; location_name: string; bin_id: string; bin_name: string; lot_id: string | null; lot_code: string | null; qty: number };
/** A saved Prep line (brew_pulls): the exact source and the amount pulled for a recipe line; qty is pulled, not on hand. */
export type BrewPull = BrewMaterialSource & { id: string; recipe_ingredient_id: string | null };
/** One ingredient row of a brew form. qty is unset only on an added turn's recipe row nobody has typed in (actualQty). */
export type BrewActualDraft = { key: string; source: string; recipeIngredientId?: string; stage: IngredientStage; qty?: string };
/** purchaseUomFactor is the material's pack size; plan snapshots frozen before it existed lack it, read as 1.
 *  timing_minutes is the recipe line's timing (brew-prep-view.ts prints it through ingredientDetail); null when the line has none. */
export type BrewPlanIngredient = { id: string; material_id: string; materialName: string; unit: string; stage: IngredientStage; per_bbl_qty: number; basis?: QuantityBasis | null; purchaseUomFactor?: number; timing_minutes?: number | null };
/** version is the pinned recipe_versions row (to_jsonb); a snapshot frozen before a process column existed lacks it.
 *  recipe is the recipe's own name and recipeBrand the brand it brews, which titles it (recipeTitle); a snapshot frozen
 *  before the brand was carried lacks recipeBrand and reads by its name. */
export type BrewPlan = { recipe?: string | null; recipeBrand?: { name: string; alias: string | null } | null; version?: { recipe_id?: string; version?: number; mash_schedule?: { name: string; temp_f?: number; tempF?: number; minutes: number }[];
    batch_bbl?: number | null; mash_water_gal?: number | null; sparge_water_gal?: number | null;
    mash_temp_f?: number | null; target_mash_ph?: number | null; pre_boil_bbl?: number | null; boil_minutes?: number | null;
    whirlpool_temp_f?: number | null; whirlpool_minutes?: number | null; whirlpool_rest_minutes?: number | null; knockout_temp_f?: number | null; fermentation_schedule?: FermentationStage[] } | null;
  ingredients?: BrewPlanIngredient[];
  waterAdditions?: BrewWaterAddition[] };
/** A pinned plan's water addition (recipe_water_additions): an absolute amount in its own unit (g, mL or oz) and stage
 *  (mash, sparge or kettle); baseUnit is its material's stock unit. */
export type BrewWaterAddition = { id: string; material_id: string; materialName: string; qty: number; unit: string; stage: string; baseUnit: string };
export type BrewRecordView = { id: string; turn: number; initial_bbl: number; brewed_on: string; created_at: string; correction_reason: string | null; corrects_id: string | null; ingredients_pending?: boolean;
  plan_snapshot: BrewPlan; process: Record<string, number>; additions: { id: string; material_name: string; unit: string; confirmed_qty: number; stage: IngredientStage; recipe_ingredient_id: string | null; lot_code: string | null; location_name: string; bin_name: string;
    source: { material_id: string; location_id: string; bin_id: string; lot_id: string | null } }[] };
export type BatchPackagingRun = {
  id: string; run_no: number | null; planned_on: string; started_at: string | null; closed_at: string | null; packaging_pending?: boolean;
  lot_code: string | null; packaged_on: string | null;
  formats: { format: string; qty_planned: number; qty_actual: number | null; bbl: number | null }[];
};
export type BatchLossHistory = {
  baselineBbl: number;
  losses: { id: string; on: string; vesselName: string; kind: "transfer" | "completion"; bbl: number; originalBbl?: number }[];
};
export type BrewDayViewModel = {
  sources?: BrewMaterialSource[];
  actuals?: BrewActualDraft[];
  process?: Record<string, string>;
  confirmEmpty?: boolean;
  /** Record the real knockout and process without confirming ingredients or posting material use. */
  ingredientsPending?: boolean;
  plan?: BrewPlan;
  records?: BrewRecordView[];
  packagingRuns?: (BatchPackagingRun & { href: string })[];
  lossHistory?: BatchLossHistory;
  correctionRecordId?: string;
  correctionReason?: string;
  backHref?: string;
  title: string;
  planned?: string;
  note?: string;
  lots?: BrewDayLotView[];
  vesselId: string;
  vesselName?: string;
  vesselBbl?: number;
  /** Where the open occupancy's vessel opens (Vessel detail); the inventory leaves it unset. */
  vesselHref?: string;
  initialBbl: string;
  brewedOn: string;
  vessels: BrewDayVessel[];
  recorded?: boolean;
  addingTurn?: boolean;
  plannedBbl?: number;
  today?: string;
  /** A cancelled plan shows only its planned facts and the cancelled notice. */
  cancelled?: boolean;
  /** A completed batch: the day it completed, the loss its completion wrote off (null when none), and the barrels its
   *  closed packaging runs packaged (get_brew_day's packagedBbl). */
  completion?: { on: string; writeOffBbl: number | null; packagedBbl: number | null };
  /** A batch with no brew record that started from a transfer (get_brew_day's startedFrom): the source batch's label,
   *  where it opens, and the barrels transferred in. `brewedOn` is then the day it started. */
  startedFrom?: { label: string; href?: string; bbl: number };
  /** On a batch started from a transfer: the title of the base recipe its recipe starts from (list_recipes); absent when none. */
  baseRecipe?: string;
  sheet?: { title: string; detail: string };
  tapeHead?: [string, string][];
};

export function brewSourceKey(source: Pick<BrewMaterialSource, "material_id" | "location_id" | "bin_id" | "lot_id">) {
  return materialSourceKey({ materialId: source.material_id, locationId: source.location_id, binId: source.bin_id, lotId: source.lot_id });
}

/** The plan's lines confirmed on brew day (mash, boil, whirlpool), in plan order. */
export const brewDayLines = (plan: BrewPlan) =>
  (plan.ingredients ?? []).filter((row): row is BrewPlanIngredient & { stage: (typeof BREW_DAY_STAGES)[number] } => isBrewDayStage(row.stage));

/** A line's planned amount for `volume` bbl, exact to the tick. */
export function plannedIngredientQty(row: BrewPlanIngredient, volume: number, originalBbl?: number | null) {
  // Frozen pre-migration turns lack the basis key. New rate-only lines have an explicit null.
  const factor = row.purchaseUomFactor;
  if (row.basis === undefined && originalBbl && factor && factor !== 1) {
    const count = Math.round(row.per_bbl_qty * originalBbl / factor);
    if (perBblForPacks(count, factor, originalBbl) === row.per_bbl_qty) {
      return batchQty(row.per_bbl_qty, volume, { qty: fromPacks(count, 0, factor), bbl: originalBbl });
    }
  }
  return batchQty(row.per_bbl_qty, volume, row.basis);
}

/** The one source holding this material; undefined when none or several do, so the brewer chooses. */
export function soleSource(sources: BrewMaterialSource[], materialId: string): BrewMaterialSource | undefined {
  const matches = sources.filter(source => source.material_id === materialId);
  return matches.length === 1 ? matches[0] : undefined;
}

/** The plan's brew-day lines as ingredient rows, each with its only matching source. Each row holds its planned amount
 *  for `volume` bbl, or no quantity when `volume` is undefined. */
export function brewPlanActuals(plan: BrewPlan, volume: number | undefined, sources: BrewMaterialSource[]): BrewActualDraft[] {
  return brewDayLines(plan).map(row => {
    const source = soleSource(sources, row.material_id);
    return { key: row.id, recipeIngredientId: row.id, stage: row.stage, qty: volume === undefined ? undefined : String(plannedIngredientQty(row, volume, plan.version?.batch_bbl)), source: source ? brewSourceKey(source) : "" };
  });
}

/** The recipe line behind an added turn's ingredient row. Undefined for a row added by hand, and for every row of a
 *  correction, which keeps what was recorded: that can be a different material from the recipe's. */
export const turnLine = (model: BrewDayViewModel, row: BrewActualDraft) =>
  model.addingTurn ? brewDayLines(model.plan ?? {}).find(line => line.id === row.recipeIngredientId) : undefined;

const TEMP = "Enter a temperature from 25 to 212 °F.";
const MINUTES = "Enter whole minutes, zero or more.";
/** Each process reading's rule, matching record_brew_day and correct_brew_record. */
const PROCESS_RULES: Record<string, { ok: (n: number) => boolean; help: string }> = {
  mashWaterGal: { ok: n => n > 0, help: "Enter an amount above zero." },
  targetMashPh: { ok: n => n >= MASH_PH_BOUNDS.min && n <= MASH_PH_BOUNDS.max, help: `Enter a mash pH from ${MASH_PH_BOUNDS.min} to ${MASH_PH_BOUNDS.max}.` },
  spargeWaterGal: { ok: n => n >= 0, help: "Enter an amount of zero or more." },
  preBoilBbl: { ok: n => n > 0, help: "Enter an amount above zero." },
  boilMinutes: { ok: n => Number.isInteger(n) && n >= 0, help: MINUTES },
  whirlpoolMinutes: { ok: n => Number.isInteger(n) && n >= 0, help: MINUTES },
  whirlpoolRestMinutes: { ok: n => Number.isInteger(n) && n >= 0, help: MINUTES },
  whirlpoolTempF: { ok: n => n >= READING_BOUNDS.tempF.min && n <= READING_BOUNDS.tempF.max, help: TEMP },
  knockoutTempF: { ok: n => n >= READING_BOUNDS.tempF.min && n <= READING_BOUNDS.tempF.max, help: TEMP },
};

/** Blank observations were not measured; typed readings must satisfy the command's range and notation rules. */
export function processErrors(process: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(process).flatMap(([key, value]) => {
    if (!value.trim()) return [];
    const notation = numberNotationError(value);
    if (notation) return [[key, notation]];
    const rule = PROCESS_RULES[key];
    return rule && (!isNumber(value) || !rule.ok(Number(value))) ? [[key, rule.help]] : [];
  }));
}

/** What typed knockout barrels still need to be recorded on any brew form, or undefined when they are ready: plain
 *  notation above zero, to the three decimals record_brew_day and correct_brew_record store. */
function knockoutBblNeed(typed: string): string | undefined {
  const bbl = Number(typed);
  if (!isNumber(typed) || bbl <= 0) return "knockout barrels above zero";
  if (Math.round(bbl * 1000) / 1000 !== bbl) return "knockout barrels with at most three decimal places";
}

/** A row's quantity: what the brewer typed, or, until they type one, its recipe line's planned amount for the knockout
 *  barrels in the form. It is blank while those barrels are blank or not valid. */
export function actualQty(model: BrewDayViewModel, row: BrewActualDraft): string {
  if (row.qty !== undefined) return row.qty;
  const line = turnLine(model, row);
  return line && !knockoutBblNeed(model.initialBbl) ? String(plannedIngredientQty(line, Number(model.initialBbl))) : "";
}

/** What to show under a Knockout barrels field; a blank one is not marked. */
export function knockoutBblError(typed: string): string | undefined {
  const need = typed.trim() && knockoutBblNeed(typed);
  return numberNotationError(typed) ?? (need ? `Enter ${need}.` : undefined);
}

/** A new turn needs an exact vessel, valid date and recordable barrels within the vessel's capacity. */
export function knockoutNeeds(model: Pick<BrewDayViewModel, "vesselId" | "vessels" | "initialBbl" | "brewedOn" | "today">): string[] {
  const vessel = model.vessels.find(item => item.id === model.vesselId);
  const bbl = Number(model.initialBbl), bblNeed = knockoutBblNeed(model.initialBbl);
  return [
    ...(vessel ? [] : ["a knockout vessel"]),
    ...(bblNeed ? [bblNeed] : []),
    ...(vessel && bbl > Number(vessel.capacity_bbl) ? [`at most ${Number(vessel.capacity_bbl)} bbl into ${vessel.name}`] : []),
    ...(isoDate.safeParse(model.brewedOn).success ? [] : ["a brew date"]),
    ...(model.today && model.brewedOn > model.today ? ["a brew date that is not in the future"] : []),
  ];
}

/** The same missing facts gate submission and explain a withheld turn or correction beside its button. */
export function brewDayReason(model: BrewDayViewModel): string | null {
  const needs: string[] = [];
  const bblNeed = knockoutBblNeed(model.initialBbl);
  if (model.recorded) needs.push("an unrecorded turn or a correction");
  if (model.cancelled) needs.push("a batch that is not cancelled");
  if (Object.keys(processErrors(model.process ?? {})).length) needs.push("process readings in range");
  // Corrections keep the recorded date and need no open occupancy, even after completion.
  if (model.correctionRecordId) {
    if (!model.correctionReason?.trim()) needs.push("a correction reason");
    if (model.ingredientsPending) needs.push("confirmed ingredients for the correction");
    if (bblNeed) needs.push(bblNeed);
    if (!isoDate.safeParse(model.brewedOn).success) needs.push("a brew date");
  } else {
    if (model.completion) needs.push("a batch that is not completed");
    needs.push(...knockoutNeeds(model));
  }
  // Draft ingredient amounts (including recipe and Prep prefills) never post in pending mode.
  if (model.ingredientsPending) {
    if (model.confirmEmpty) needs.push("either Ingredients pending or Confirm no ingredients used");
    return submitReason(needs);
  }
  const actuals = model.actuals ?? [];
  if (!actuals.length && !model.confirmEmpty) needs.push("an ingredient or Confirm no ingredients used");
  if (actuals.length && model.confirmEmpty) needs.push("either ingredient use or Confirm no ingredients used");
  const draws: { source: string; qty: number }[] = [];
  let ingredientsReady = true;
  for (const [index, row] of actuals.entries()) {
    const source = model.sources?.find(source => brewSourceKey(source) === row.source);
    const name = source?.material_name
      ?? model.plan?.ingredients?.find(line => line.id === row.recipeIngredientId)?.materialName
      ?? `ingredient ${index + 1}`;
    if (!source) { needs.push(`a source for ${name}`); ingredientsReady = false; }
    const qty = actualQty(model, row);
    if (!isNumber(qty) || Number(qty) <= 0) {
      // Untouched recipe quantities follow valid knockout barrels; asking for each now would break that link.
      if (row.qty !== undefined || !bblNeed) needs.push(`a quantity above zero for ${name}`);
      ingredientsReady = false;
    }
    draws.push({ source: row.source, qty: Number(qty) });
  }
  if (ingredientsReady && !fitsStock(draws, model.sources)) needs.push("amounts within what the selected sources hold");
  return submitReason(needs);
}

export const canRecordBrewDay = (model: BrewDayViewModel) => brewDayReason(model) === null;

/** Lines drawing on one source (by brewSourceKey) together fit what it holds; a line whose source is not in stock does not fit. */
export function fitsStock(lines: { source: string; qty: number }[], sources: BrewMaterialSource[] = []): boolean {
  const totals = new Map<string, number>();
  return lines.every(line => {
    const source = sources.find(candidate => brewSourceKey(candidate) === line.source);
    const total = (totals.get(line.source) ?? 0) + toTicks(line.qty);
    totals.set(line.source, total);
    return source !== undefined && total <= toTicks(source.qty);
  });
}

export function brewActualPayload(model: BrewDayViewModel) {
  return (model.actuals ?? []).map(row => {
    const source = model.sources?.find(source => brewSourceKey(source) === row.source);
    if (!source) throw new Error("Choose an exact material source");
    return { materialId: source.material_id, locationId: source.location_id, binId: source.bin_id, lotId: source.lot_id,
      recipeIngredientId: row.recipeIngredientId, stage: row.stage, qty: Number(actualQty(model, row)) };
  });
}

/** Typed process readings as numbers; a blank reading was not measured and is left out. */
export const observedProcess = (process?: Record<string, string>) =>
  Object.fromEntries(Object.entries(process ?? {}).filter(([, value]) => value.trim() !== "").map(([key, value]) => [key, Number(value)]));

/** Submit the selected turn's correction or a new brew turn. Blank observations are omitted. */
export function brewRecordPayload(values: BrewDayViewModel, batchId: string): [string, Record<string, unknown>] {
  const facts = values.ingredientsPending && !values.correctionRecordId
    ? { initialBbl: Number(values.initialBbl), ingredientsPending: true, process: observedProcess(values.process) }
    : { initialBbl: Number(values.initialBbl), actuals: brewActualPayload(values), process: observedProcess(values.process), confirmEmpty: Boolean(values.confirmEmpty) };
  return values.correctionRecordId
    ? ["correct_brew_record", { ...facts, recordId: values.correctionRecordId, reason: values.correctionReason }]
    : ["record_brew_day", { ...facts, batchId, vesselId: values.vesselId, brewedOn: values.brewedOn }];
}

/** Only the latest revision of each turn contributes to confirmed totals. */
export function currentBrewRecords<T extends { id: string; corrects_id: string | null }>(records: T[]): T[] {
  const corrected = new Set(records.map(record => record.corrects_id));
  return records.filter(record => !corrected.has(record.id));
}

/** A recorded batch prints each turn's Confirmed knockout only when it adds something: there are several turns
 *  (corrections included), or the one turn's barrels differ from the Knockout line (`initialBbl`) (#1508). */
export const showsTurnKnockout = (records: BrewRecordView[], initialBbl: string) =>
  records.length > 1 || records.some(record => Number(record.initial_bbl) !== Number(initialBbl));

/** The batch knocked out its planned barrels on its planned day, so a recorded batch's Planned line would only repeat
 *  Knockout and Brewed on (#1508). `brewed` is the Knockout barrels and brew date as the page holds them. */
export const brewedAsPlanned = (plan: { bbl: number; on: string }, brewed: { bbl: string; on: string }) =>
  brewed.bbl !== "" && Number(brewed.bbl) === plan.bbl && brewed.on === plan.on;

/** Start another turn in the same tank. Its barrels begin at the planned barrels not brewed yet, or blank once the plan
 *  is met; its recipe rows hold no quantity, so each follows the barrels until typed (actualQty). */
export function brewTurnModel(model: BrewDayViewModel): BrewDayViewModel {
  const recordedBbl = currentBrewRecords(model.records ?? []).reduce((sum, record) => sum + record.initial_bbl, 0);
  const remaining = fromTicks(toTicks(Math.max(0, (model.plannedBbl ?? 0) - recordedBbl)));
  return { ...model, recorded: false, addingTurn: true, correctionRecordId: undefined, correctionReason: undefined,
    initialBbl: remaining > 0 ? String(remaining) : "", brewedOn: model.today ?? "", process: {}, confirmEmpty: false, ingredientsPending: false,
    actuals: brewPlanActuals(model.plan ?? {}, undefined, model.sources ?? []) };
}

/** Correct one turn from its recorded additions. A turn with ingredients pending has none, so it starts from its frozen
 *  plan at its own knockout, for the brewer to check against the brew sheet; those amounts do not follow the barrels. */
export function brewCorrectionModel(model: BrewDayViewModel, record: BrewRecordView): BrewDayViewModel {
  let frozen = record.plan_snapshot;
  // Old snapshots lack both the basis and the pack word. The pinned ingredient
  // ID identifies the exact line backfilled by the migration, even for one bottle.
  if (record.ingredients_pending && frozen.ingredients?.some(row => row.basis === undefined)) {
    const pinned = new Map(model.plan?.ingredients?.map(line => [line.id, line.basis]));
    const ingredients = frozen.ingredients.map(row => {
      const basis = pinned.get(row.id);
      return row.basis === undefined && basis !== undefined ? { ...row, basis } : row;
    });
    frozen = { ...frozen, ingredients };
  }
  const sources = restoreSources(model.sources ?? [], record.additions.map(addition => ({
    source: { ...addition.source, material_name: addition.material_name, unit: addition.unit, location_name: addition.location_name, bin_name: addition.bin_name, lot_code: addition.lot_code, qty: 0 },
    qty: addition.confirmed_qty,
  })), brewSourceKey);
  return { ...model, recorded: false, addingTurn: false, ingredientsPending: false, correctionRecordId: record.id, correctionReason: "", initialBbl: String(record.initial_bbl), brewedOn: record.brewed_on,
    plan: frozen, process: Object.fromEntries(Object.entries(record.process).map(([key, value]) => [key, String(value)])), sources,
    actuals: record.ingredients_pending ? brewPlanActuals(frozen, record.initial_bbl, sources) : record.additions.map(row => ({ key: row.id, source: brewSourceKey(row.source), recipeIngredientId: row.recipe_ingredient_id ?? undefined, stage: row.stage, qty: String(row.confirmed_qty) })), confirmEmpty: !record.ingredients_pending && record.additions.length === 0 };
}

/** The brands the batch page's Brand pick offers, by set_batch_brand's rule; null offers no pick. A cancelled batch
 *  has none. An unpackaged batch that is not completed offers every brand. A packaged or completed batch offers
 *  only while it has no brand, and then only the one brand its packaging runs packaged (get_brew_day's packagingBrandIds). */
export function batchBrandOptions<T extends { id: string }>(
  batch: { cancelled_at: string | null; closed_at: string | null; intended_brand_id: string | null },
  packagingBrandIds: string[], brands: T[],
): T[] | null {
  if (batch.cancelled_at) return null;
  if (!batch.closed_at && packagingBrandIds.length === 0) return brands;
  if (batch.intended_brand_id || packagingBrandIds.length !== 1) return null;
  return brands.filter(brand => brand.id === packagingBrandIds[0]);
}

/** A plan's recipe as "Hazy IPA v4": its title (recipeTitle) and version; undefined for a plan with no recipe. */
export function planRecipe(plan: BrewPlan = {}): string | undefined {
  const version = plan.version?.version;
  const title = plan.recipe || plan.recipeBrand ? recipeTitle({ name: plan.recipe ?? null, brand: plan.recipeBrand ?? null }) : undefined;
  return title && version ? `${title} v${version}` : title;
}

/** The batch page's Recipe pick, mirroring set_batch_recipe: on a planned batch, and on one that started from a transfer
 *  (`startedFrom`, which get_brew_day sets only for a batch with no brew record); null on a brewed, completed or
 *  cancelled one. It offers each recipe with a saved version, by title; a pick sets that recipe's latest version
 *  (versionId). A recipe that starts from a base is never brewed, so a planned batch is not offered it. */
export function batchRecipeOptions(
  batch: { brewed_on: string | null; cancelled_at: string | null; closed_at: string | null }, startedFrom: unknown,
  recipes: { id: string; title: string; latest_version_id: string | null; base_recipe_id: string | null }[],
): { value: string; label: string; versionId: string }[] | null {
  const planned = !batch.brewed_on;
  if ((!planned && !startedFrom) || batch.closed_at || batch.cancelled_at) return null;
  return recipes.flatMap(recipe => recipe.latest_version_id && !(planned && recipe.base_recipe_id) ? [{ value: recipe.id, label: recipe.title, versionId: recipe.latest_version_id }] : []);
}

// lib/mgr/brew-prep-view.ts — view-models for a batch's two brew tabs: Prep, the
// pull list (drawn like the order Pick sheet), and the Brew day timeline
// (Mash → Lauter → Boil → Whirlpool → Knockout). Both read the same brew-day
// ingredients, counted in packs plus loose base units (./pack-qty). Open bags
// are not inventory: a partial pull is just base units. Prep is saved as
// brew_pulls through save_batch_pulls; nothing here moves stock. Both tabs and
// the recorded plan sheet list what happens after knockout (cellarPlanRows).
import { BREW_DAY_STAGES, fermentationStageDetail, ingredientDetail, isBrewDayStage, perBblDisplay } from "./recipe-process-view";
import { brewDayLines, brewSourceKey, fitsStock, knockoutNeeds, observedProcess, plannedIngredientQty, processErrors, soleSource, type BrewDayVessel, type BrewMaterialSource, type BrewPlan, type BrewPlanIngredient, type BrewPull, type BrewWaterAddition } from "./brew-day-view";
import { INVALID_GRAVITY, parseGravity, type GravityUnit } from "./gravity-unit";
import { sentenceCase } from "./labels";
import { materialSourceKey, type SourceIds } from "./material-source";
import { fromPacks, splitPacks, withPacks } from "./pack-qty";
import { fromTicks, isNumber, toTicks } from "./quantity-input";
import { convertUom } from "@/lib/uom";
import { bblExact } from "@/lib/volume";
import { totalMinutes } from "./recipe-schedule";
import { andList, submitReason } from "./submit-reason";

export type BrewDayStage = (typeof BREW_DAY_STAGES)[number];

/** The id of a planned batch's Reschedule or cancel fold; an overdue row on Batches links to it (#1582). */
export const CHANGE_PLAN_ID = "change-plan";

export const UNSCALED_WATER = "No recipe batch size: water, salts and pre-boil volume are not scaled.";

/** One brew-day ingredient: the recipe's plan in base units and what was pulled. */
export type BrewIngredient = {
  /** Unique per row: the recipe line's or water addition's id on a line's first row. */
  key: string;
  /** On an added source's row, the first row's key: one line's rows are drawn from several lots or bins (#2731). */
  lineId?: string;
  name: string;
  /** The recipe line's material; a source is chosen among this material's stock. */
  materialId: string;
  stage: BrewDayStage;
  plan: number;
  unit: string;
  /** Base units per pack: materials.purchase_uom_factor. */
  packSize: number;
  /** The exact source it is pulled from, with its lot code and "location / bin" for display; null until chosen. A null lot is an untracked material. */
  source: (SourceIds & { lot: string | null; bin: string }) | null;
  /** Pulled packs (decimals allowed) and loose base units, as typed. */
  packs: string;
  loose: string;
  /** Ticked on the Brew day timeline as pulled into the brew; a line with a saved Prep pull starts ticked (#1508). */
  confirmed?: boolean;
  /** A planned water addition, not a recipe line: recorded with no recipeIngredientId, and never pulled in Prep. */
  water?: true;
};

export type BrewPrepViewModel = {
  title: string;
  backHref?: string;
  /** The batch's planned barrels and date, e.g. "22 bbl · Oct 22, 2026", and its note; shown on one line when set. */
  planned?: string;
  note?: string;
  /** The planned date is before the brewery's day: Reschedule or cancel starts open (#1582). */
  overdue?: boolean;
  vesselId: string;
  vessels: BrewDayVessel[];
  ingredients: BrewIngredient[];
  /** Planned salts and acids in recipe units, for pulling only; sources are confirmed on Brew day. */
  waterAdditions?: BrewWaterAddition[];
  unscaledWater?: boolean;
  /** Stock a line without its exact source can be pulled from (get_brew_day_plan sources). Absent (the inventory), Choose lot is a plain verb; given, it opens an inline pick, or is disabled when none of it is that material. */
  sources?: BrewMaterialSource[];
  /** What happens after knockout, totalled for the planned barrels (cellarPlanRows). */
  later: [string, string][];
};

/** The timeline's stages in process order; lauter and knockout hold readings only. */
const TIMELINE_STAGES = [
  { stage: "mash", label: "Mash", process: ["mashWaterGal", "targetMashPh"] },
  { stage: "lauter", label: "Lauter", process: ["spargeWaterGal", "preBoilBbl"] },
  { stage: "boil", label: "Boil", process: ["boilMinutes"] },
  { stage: "whirlpool", label: "Whirlpool", process: ["whirlpoolTempF", "whirlpoolMinutes", "whirlpoolRestMinutes"] },
  { stage: "knockout", label: "Knockout", process: ["knockoutTempF"] },
] as const;
export type TimelineStage = (typeof TIMELINE_STAGES)[number]["stage"];

export type BrewTimelineViewModel = {
  startingGravity: { text: string; unit: GravityUnit };
  title: string;
  backHref?: string;
  /** The batch's planned barrels and date, e.g. "22 bbl · Oct 22, 2026", and its note; each shows only when set. */
  planned?: string;
  note?: string;
  /** The planned date is before the brewery's day: Reschedule or cancel starts open (#1582). */
  overdue?: boolean;
  ingredients: BrewIngredient[];
  /** Stock a line without its exact source can be pulled from (get_brew_day_plan sources); with none, Edit offers no source pick. */
  sources?: BrewMaterialSource[];
  /** Planned water additions whose unit cannot become their material's base unit (waterAdditionRows' reminders),
   *  listed under Mash; recorded with Correct turn after the brew. The rest are confirmable rows in `ingredients`. */
  waterAdditions?: BrewWaterAddition[];
  unscaledWater?: boolean;
  /** The recipe target shown in each stage heading, e.g. "152 °F · 60 min · pH 5.3". */
  targets: Partial<Record<TimelineStage, string>>;
  /** What happens after knockout, totalled for the planned barrels (cellarPlanRows). */
  later: [string, string][];
  /** Process readings by the record_brew_day process keys, as typed. */
  process: Record<string, string>;
  vesselId: string;
  vessels: BrewDayVessel[];
  initialBbl: string;
  brewedOn: string;
  today?: string;
  /** Record knockout and process now; reconcile ingredient use later without confirming zero. */
  ingredientsPending?: boolean;
  /** The brewer confirmed nothing was pulled: record_brew_day refuses an empty record without it. */
  confirmEmpty?: boolean;
};

/** The tab a planned batch page opens, as `?tab=` spells it: the one `?tab=` names, else Brew day once Prep pulls are saved, else Prep. */
export const openBrewTab = (tab: string | undefined, pullsSaved: boolean): "prep" | "brew-day" =>
  tab === "prep" || tab === "brew-day" ? tab : pullsSaved ? "brew-day" : "prep";

/** An amount as the pull fields hold it: whole packs plus the loose remainder.
 *  With no pack size (1) PackQuantity draws only the first field, so the whole amount goes there. */
function packFields(qty: number, packSize: number): Pick<BrewIngredient, "packs" | "loose"> {
  if (packSize === 1) return { packs: String(qty), loose: "0" };
  const split = splitPacks(qty, packSize);
  return { packs: String(split.packs), loose: String(split.loose) };
}

/** A pull line starts at plan: whole packs plus the loose remainder. */
export const startAtPlan = (row: Omit<BrewIngredient, "packs" | "loose">): BrewIngredient => ({ ...row, ...packFields(row.plan, row.packSize) });

/** A stock source or saved pull as a line's source. */
const lineSource = (s: BrewMaterialSource): BrewIngredient["source"] =>
  ({ materialId: s.material_id, locationId: s.location_id, binId: s.bin_id, lotId: s.lot_id, lot: s.lot_code, bin: `${s.location_name} / ${s.bin_name}` });

/** The recipe line or water addition a row is drawn for. */
const lineOf = (row: BrewIngredient) => row.lineId ?? row.key;

/** Every row of this row's line, in order: the line's own row, then each added source. */
const lineRows = (row: BrewIngredient, rows: BrewIngredient[]) => rows.filter(other => lineOf(other) === lineOf(row));

/** Prep's lines for `plannedBbl`: each saved pull's amount and source, confirmed, so Brew day does not ask for it again
 *  (#1508). A line pulled from several sources has a row for each. A line with no pull takes the only matching source (brewPlanActuals' rule) and starts at plan, or at zero once
 *  Prep is saved: a saved Prep leaves off only lines pulled to zero. */
export function brewIngredients(plan: BrewPlan, pulls: BrewPull[], sources: BrewMaterialSource[], plannedBbl: number): BrewIngredient[] {
  return brewDayLines(plan).flatMap((line): BrewIngredient | BrewIngredient[] => {
    const row = { key: line.id, name: line.materialName, materialId: line.material_id, stage: line.stage, plan: plannedIngredientQty(line, plannedBbl), unit: line.unit, packSize: line.purchaseUomFactor ?? 1 };
    const saved = pulls.filter(pull => pull.recipe_ingredient_id === line.id);
    if (saved.length) return saved.map((pull, index) => ({ ...row, ...(index > 0 && { key: `${line.id}:${index}`, lineId: line.id }), source: lineSource(pull), ...packFields(pull.qty, row.packSize), confirmed: true }));
    const only = soleSource(sources, line.material_id);
    const unpulled = { ...row, source: only ? lineSource(only) : null };
    return pulls.length ? { ...unpulled, ...packFields(0, row.packSize) } : startAtPlan(unpulled);
  });
}

/** The timeline stage that takes a water addition: sparge water is added during the mash's lauter, kettle salts in the boil. */
const WATER_STAGE: Record<string, BrewDayStage> = { mash: "mash", sparge: "mash", kettle: "boil" };

/** Scale additions to planned barrels before converting to stock units. Without a recipe size keep the entered dose.
 *  An incompatible unit (mL of a material stocked by weight) stays a reminder in the recipe unit for Correct turn. */
export function waterAdditionRows(plan: BrewPlan, sources: BrewMaterialSource[], plannedBbl: number): { rows: BrewIngredient[]; reminders: BrewWaterAddition[]; planned: BrewWaterAddition[] } {
  const rows: BrewIngredient[] = [], reminders: BrewWaterAddition[] = [], planned: BrewWaterAddition[] = [];
  const ratio = plan.version?.batch_bbl ? plannedBbl / plan.version.batch_bbl : 1;
  for (const addition of plan.waterAdditions ?? []) {
    const amount = addition.qty * ratio;
    const scaled = { ...addition, qty: fromTicks(toTicks(amount)) };
    planned.push(scaled);
    const qty = convertUom(amount, addition.unit, addition.baseUnit);
    if (qty === null) { reminders.push(scaled); continue; }
    const only = soleSource(sources, addition.material_id);
    rows.push({ ...startAtPlan({ key: addition.id, name: addition.materialName, materialId: addition.material_id, stage: WATER_STAGE[addition.stage],
      plan: fromTicks(toTicks(qty)), unit: addition.baseUnit, packSize: 1, source: only ? lineSource(only) : null }), water: true });
  }
  return { rows, reminders, planned };
}

/** A later line's detail: "Dry hop · day 4 · 1.2 lb / bbl · 17.5 lb for 14.6 bbl". The total is left off unless `bbl` is above zero. */
function laterLineDetail(row: BrewPlanIngredient, bbl: number): string {
  // The cellar plan has no step headings, so the line names its own stage.
  const detail = `${sentenceCase(row.stage)} · ${ingredientDetail(row.stage, row.timing_minutes ?? null, perBblDisplay(row.per_bbl_qty), row.unit)}`;
  return bbl > 0 ? `${detail} · ${perBblDisplay(plannedIngredientQty(row, bbl))} ${row.unit} for ${bblExact(bbl, 8)}` : detail;
}

/** What happens after knockout, as [label, detail] rows: each fermentation stage, then each line outside the mash,
 *  boil and whirlpool stages, in plan order, or one "None" row when there are no such lines. `bbl` is the barrels the totals are for: the
 *  planned barrels on a planned batch, a recorded turn's own knockout on its plan sheet. */
export function cellarPlanRows(plan: BrewPlan, bbl: number): [string, string][] {
  const stages: [string, string][] = (plan.version?.fermentation_schedule ?? []).map(stage => [stage.name, fermentationStageDetail(stage)]);
  const lines: [string, string][] = (plan.ingredients ?? []).filter(row => !isBrewDayStage(row.stage)).map(row => [row.materialName, laterLineDetail(row, bbl)]);
  const none: [string, string] = ["Additions", "None"];
  return [...stages, ...(lines.length ? lines : [none])];
}

/** Base units pulled; a blank field counts as none. */
export const pulledQty = (row: BrewIngredient) => fromPacks(Number(row.packs) || 0, Number(row.loose) || 0, row.packSize);

/** A typed packs or loose field is a plain-notation number at or above zero; blank counts as zero. */
const isPullAmount = (value: string) => !value.trim() || (isNumber(value) && Number(value) >= 0);

const validAmounts = (row: BrewIngredient) => isPullAmount(row.packs) && isPullAmount(row.loose);

/** A line pulled above zero with no exact source yet (brew_pulls and record_brew_day both need one); a line pulled to
 *  zero needs none. Prep's reason scrolls to the first such line. */
export const needsSource = (row: BrewIngredient) => validAmounts(row) && row.source === null && pulledQty(row) !== 0;
const pullReady = (row: BrewIngredient) => validAmounts(row) && !needsSource(row);

/** One ingredient by name; several as a count, so the sticky phone footer stays one line (#1508). */
function nameOrCount(rows: BrewIngredient[]): string {
  const names = [...new Set(rows.map(row => row.name))];
  return names.length === 1 ? names[0] : `${names.length} items`;
}

/** What the lines still need: valid amounts per line, then sources. */
function pullNeeds(rows: BrewIngredient[]): string[] {
  const amounts = rows.filter(row => !validAmounts(row)).map(row => `pulled amounts of zero or more for ${row.name}`);
  const unsourced = rows.filter(needsSource);
  if (unsourced.length === 0) return amounts;
  return [...amounts, `a source for ${nameOrCount(unsourced)}`];
}

/** Why Done pulling is withheld. At least one sourced line must survive saving so reopening can distinguish Prep from an untouched plan. */
export function prepReason(model: BrewPrepViewModel): string | null {
  const reason = submitReason(pullNeeds(model.ingredients));
  if (reason) return reason;
  if (model.ingredients.length && !model.ingredients.some(row => row.source)) {
    return "Prep cannot save zero pulls without a source. Choose a source for one line, or use Brew day to enter and record zero ingredients.";
  }
  return null;
}

/** One note naming each unsourced line's material that has no stock to choose a source from, or null. Prep draws it once
 *  above the list instead of a disabled Choose lot on every such line (#1508). Without `sources` (the inventory) stock
 *  is unknown, so it is null. */
export function noStockNote(model: BrewPrepViewModel): string | null {
  if (!model.sources) return null;
  const stocked = new Set(model.sources.map(s => s.material_id));
  const names = [...new Set(model.ingredients.filter(row => !row.source && !stocked.has(row.materialId)).map(row => row.name))];
  return names.length ? `No stock to choose a source from for ${andList(names)}.` : null;
}

/** save_batch_pulls input: each sourced row at its pulled amount; a row with no source was pulled to zero and is left out. */
export function brewPullsPayload(model: BrewPrepViewModel) {
  return {
    vesselId: model.vesselId || null,
    lines: model.ingredients.flatMap(row => row.source
      ? [{ recipeIngredientId: lineOf(row), materialId: row.source.materialId, locationId: row.source.locationId, binId: row.source.binId, lotId: row.source.lotId, qty: pulledQty(row) }]
      : []),
  };
}

/** A line is short while all its rows together (`rows`) pull less than plan. */
export const isShort = (row: BrewIngredient, rows = [row]) =>
  lineRows(row, rows).reduce((sum, other) => sum + toTicks(pulledQty(other)), 0) < toTicks(row.plan);

/** Everything `rows` draws from this row's source is more than that source holds. */
const overStock = (row: BrewIngredient, rows: BrewIngredient[], sources: BrewMaterialSource[] | undefined) => {
  const source = row.source && materialSourceKey(row.source);
  return !fitsStock(stockDraws(rows).filter(draw => draw.source === source), sources);
};

/** A pull line is amber until it has a source, reaches plan and fits what the source holds. Without `sources` stock is unknown. */
export const pullTone = (row: BrewIngredient, rows = [row], sources?: BrewMaterialSource[]): "w" | "ok" =>
  !row.source || isShort(row, rows) || (sources && overStock(row, rows, sources)) ? "w" : "ok";

/** A packs field is worth drawing when the material has a pack size and the plan reaches one pack, or packs are
 *  already entered; under one pack the line is just loose base units, so a packs stepper stuck at 0 is noise. */
export const showsPacks = (row: BrewIngredient) => row.packSize !== 1 && (toTicks(row.plan) >= toTicks(row.packSize) || Number(row.packs) > 0);

/** "plan 220 lb = 4 × 50 lb + 20 lb · lot · bin"; an added source's row leaves the plan to the line's first row. */
export function pullDetail(row: BrewIngredient): string {
  const source = row.source ? `${row.source.lot ?? "untracked"} · ${row.source.bin}` : "no source chosen";
  if (row.lineId) return source;
  return `plan ${withPacks(row.plan, row.packSize, row.unit)} · ${source}`;
}

/** A line's source picks: this material's stock, labelled "C-2 · Malt room / A2 · 1000 lb available", each with the source it sets. */
export const sourceChoices = (sources: BrewMaterialSource[], materialId: string) =>
  sources.filter(s => s.material_id === materialId).map(s => ({
    value: brewSourceKey(s), label: `${s.lot_code ?? "Untracked"} · ${s.location_name} / ${s.bin_name} · ${s.qty} ${s.unit} available`, source: lineSource(s) }));

/** A material's stock, without the sources `rows` already use. */
function unusedChoices(materialId: string, rows: BrewIngredient[], sources: BrewMaterialSource[]) {
  const used = rows.flatMap(row => row.source ? [materialSourceKey(row.source)] : []);
  return sourceChoices(sources, materialId).filter(choice => !used.includes(choice.value));
}

/** The sources a row can be moved to: its own, and any the line's other rows do not use. */
export const rowChoices = (row: BrewIngredient, rows: BrewIngredient[], sources: BrewMaterialSource[]) =>
  unusedChoices(row.materialId, lineRows(row, rows).filter(other => other.key !== row.key), sources);

/** A row's heading: the ingredient, and from an added source on, which source of the line it is. */
export function rowTitle(row: BrewIngredient, rows: BrewIngredient[]): string {
  const index = lineRows(row, rows).findIndex(other => other.key === row.key);
  return index > 0 ? `${row.name} · source ${index + 1}` : row.name;
}

/** Add another source is offered under a line's last row, once every row has a source and the stock has one the line does not use. */
export function canAddSource(row: BrewIngredient, rows: BrewIngredient[], sources: BrewMaterialSource[] = []): boolean {
  const line = lineRows(row, rows);
  return line.at(-1)!.key === row.key && line.every(other => other.source) && unusedChoices(row.materialId, line, sources).length > 0;
}

/** `rows` with a row added below this row's line, to pull what is still missing from plan out of another lot or bin. */
export function addSource(row: BrewIngredient, rows: BrewIngredient[]): BrewIngredient[] {
  const line = lineRows(row, rows);
  const missing = toTicks(row.plan) - line.reduce((sum, other) => sum + toTicks(pulledQty(other)), 0);
  const added = { ...row, key: crypto.randomUUID(), lineId: lineOf(row), source: null, confirmed: false, ...packFields(fromTicks(Math.max(0, missing)), row.packSize) };
  return rows.toSpliced(rows.indexOf(line.at(-1)!) + 1, 0, added);
}

/** Something is pulled above zero; until then Record needs the brewer to confirm no ingredients were used. */
export const anyPulled = (model: BrewTimelineViewModel) => model.ingredients.some(row => pulledQty(row) > 0);

/** Each timeline stage with its own ingredients and process reading keys. */
export const timelineStages = (model: BrewTimelineViewModel) =>
  TIMELINE_STAGES.map(stage => ({ ...stage, ingredients: model.ingredients.filter(row => row.stage === stage.stage) }));

/** A folded stage's progress, "1 of 2 confirmed", with "· short" when a line in it is below plan, since the fold hides
 *  the amber line; undefined for a stage with no ingredients. */
export const stageProgress = (rows: BrewIngredient[]) =>
  rows.length ? `${rows.filter(row => row.confirmed).length} of ${rows.length} confirmed${rows.some(row => isShort(row, rows)) ? " · short" : ""}` : undefined;

/** The timeline's Confirm all: every ingredient in every stage confirmed at the amount and source it shows (pass the whole
 *  ingredient list, not one stage's); timelineTone still flags any that can't record. */
export const confirmAll = (rows: BrewIngredient[]) => rows.map(row => ({ ...row, confirmed: true }));

/** The stage a phone opens: the first one still holding an unconfirmed ingredient. */
export const currentStage = (model: BrewTimelineViewModel): TimelineStage =>
  model.ingredientsPending ? "knockout" : timelineStages(model).find(stage => stage.ingredients.some(row => !row.confirmed))?.stage ?? "knockout";

/** Knockout is complete: when the loss-baseline tape shows. */
export const knockoutReady = (model: BrewTimelineViewModel) => knockoutNeeds(model).length === 0;

/** The stock each row pulled above zero from a source draws: fitsStock's lines. A row's source is camelCase SourceIds,
 *  so it keys with materialSourceKey, the same string brewSourceKey gives its stock row. */
const stockDraws = (rows: BrewIngredient[]) =>
  rows.flatMap(row => row.source && pulledQty(row) > 0 ? [{ source: materialSourceKey(row.source), qty: pulledQty(row) }] : []);

/** A timeline row's tone: amber when short, unsourced or over stock, confirmed or not (a saved Prep pull is confirmed, and
 *  falls short when the planned barrels go up); else green once confirmed, plain before. Short never blocks recording. */
export function timelineTone(row: BrewIngredient, sources?: BrewMaterialSource[], rows = [row]): "ok" | "w" | "" {
  if (isShort(row, rows) || !pullReady(row) || overStock(row, rows, sources)) return "w";
  return row.confirmed ? "ok" : "";
}

/** Pending ingredients bypass only ingredient checks; every mode still needs valid knockout facts and process readings. */
export function timelineReason(model: BrewTimelineViewModel) {
  const overdrawn = model.ingredients.filter(row => overStock(row, model.ingredients, model.sources));
  return submitReason([
    ...(model.ingredientsPending ? [] : [
      ...(model.ingredients.every(row => row.confirmed) ? [] : ["every ingredient confirmed"]),
      ...pullNeeds(model.ingredients),
      ...(overdrawn.length ? [`a smaller pull or another source for ${nameOrCount(overdrawn)}`] : []),
      ...(anyPulled(model) || model.confirmEmpty ? [] : ["a pulled ingredient or Confirm no ingredients used"]),
    ]),
    ...(model.confirmEmpty && (model.ingredientsPending || anyPulled(model)) ? ["either ingredient use, confirmed zero, or Ingredients pending—not more than one"] : []),
    ...(Object.keys(processErrors(model.process)).length ? ["process readings in range"] : []),
    ...(parseGravity(model.startingGravity.text, model.startingGravity.unit) === INVALID_GRAVITY ? ["a valid starting gravity or a blank field"] : []),
    ...knockoutNeeds(model),
  ]);
}

/** Pending mode omits actuals and zero confirmation. Otherwise each positive pull needs its exact source. */
export function timelineRecordPayload(model: BrewTimelineViewModel, batchId: string): [string, Record<string, unknown>] {
  const gravity = parseGravity(model.startingGravity.text, model.startingGravity.unit);
  if (gravity === INVALID_GRAVITY) throw new Error("Invalid starting gravity");
  const knockout = { batchId, vesselId: model.vesselId, brewedOn: model.brewedOn, ...(gravity !== null && { startingGravityPlato: gravity }) };
  if (model.ingredientsPending) return ["record_brew_day", { initialBbl: Number(model.initialBbl), ingredientsPending: true, process: observedProcess(model.process), ...knockout }];
  const actuals = model.ingredients.filter(row => pulledQty(row) > 0).map(row => {
    if (!row.source) throw new Error("Choose an exact material source");
    const { materialId, locationId, binId, lotId } = row.source;
    return { materialId, locationId, binId, lotId, ...(row.water ? {} : { recipeIngredientId: lineOf(row) }), stage: row.stage, qty: pulledQty(row) };
  });
  // brewRecordPayload's key order: a saved attempt is matched by its JSON (lib/commands/recovery.ts).
  return ["record_brew_day", { initialBbl: Number(model.initialBbl), actuals, process: observedProcess(model.process), confirmEmpty: Boolean(model.confirmEmpty), ...knockout }];
}

/** Present parts joined " · ", or undefined when none is set. */
const joinParts = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || undefined;
/** "152 °F" from a set column; null when the column is blank. */
const withUnit = (value: number | null | undefined, unit: string) => value == null ? null : `${value} ${unit}`;

/** Planned stage targets include mash and sparge water and pre-boil volume scaled to the planned barrels.
 *  Without a recipe size the amounts stay fixed. Frozen plans omit planned barrels and retain their original targets. */
export function brewTargets(plan: BrewPlan, plannedBbl?: number): BrewTimelineViewModel["targets"] {
  const v = plan.version ?? {};
  // Frozen turn sheets show the original recipe, not a recalculated target.
  const ratio = plannedBbl && v.batch_bbl ? plannedBbl / v.batch_bbl : 1;
  const volume = (amount: number, digits: number) => Number((amount * ratio).toFixed(digits));
  const targets: Record<TimelineStage, string | undefined> = {
    mash: joinParts(plannedBbl && v.mash_water_gal != null ? `${volume(v.mash_water_gal, 2)} gal` : null,
      withUnit(v.mash_temp_f, "°F"), withUnit(totalMinutes(v.mash_schedule ?? []) || null, "min"), v.target_mash_ph == null ? null : `pH ${v.target_mash_ph}`),
    lauter: joinParts(plannedBbl && v.sparge_water_gal != null ? `sparge ${volume(v.sparge_water_gal, 2)} gal` : null,
      v.pre_boil_bbl == null ? null : `pre-boil ${volume(v.pre_boil_bbl, 3)} bbl`),
    boil: joinParts(withUnit(v.boil_minutes, "min")),
    whirlpool: joinParts(withUnit(v.whirlpool_temp_f, "°F"), withUnit(v.whirlpool_minutes, "min"), withUnit(v.whirlpool_rest_minutes, "min rest")),
    knockout: joinParts(withUnit(v.knockout_temp_f, "°F")),
  };
  return Object.fromEntries(Object.entries(targets).filter(([, text]) => text !== undefined));
}

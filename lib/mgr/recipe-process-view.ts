// lib/mgr/recipe-process-view.ts — the recipe process spec as the sheets edit
// it and the recipe page reads it: ordered mash steps, fermentation stages and
// water additions on the unsaved sheet (recipe-builder spec D2: repetition earns
// a surface), pure list helpers, the summary lines the schedule screens print,
// and an ingredient typed as a count of packs or as a total for the recipe's
// batch (packsToPerBbl, packsFieldText, packsLabel, totalEntry, totalLabel).
import type { PackName } from "./enums";
import { sentenceCase } from "./labels";
import { batchQty, fromPacks, packNoun, perBblForPacks, type Pack, type QuantityBasis } from "./pack-qty";
import { plural } from "./plural";
import { fromTicks, isNumber, isPositive, numberNotationError, toTicks } from "./quantity-input";
import { READING_BOUNDS } from "@/lib/composer/offline-policy";
import { MINUTES_PER_DAY } from "@/lib/time-window";
import { LITERS_PER_GALLON } from "@/lib/volume";
import { saccharificationRest, totalMinutes, type MashStep } from "./recipe-schedule";
import { gramsOf, IONS, ION_LABELS, suggestSalts, waterChemistry, type Ions, type Salt } from "@/lib/water-chemistry";
import { submitReason } from "./submit-reason";

export type { MashStep };
/** Where an ingredient enters the process; the command's enum and the editor's Stage pick. */
export const INGREDIENT_STAGES = ["mash", "boil", "whirlpool", "fermentation", "dry_hop", "packaging", "other"] as const;
export type IngredientStage = (typeof INGREDIENT_STAGES)[number];
/** Stages whose materials are confirmed on brew day; later stages post from cellar additions. */
export const BREW_DAY_STAGES = ["mash", "boil", "whirlpool"] as const satisfies readonly IngredientStage[];
export const isBrewDayStage = (stage: string): stage is (typeof BREW_DAY_STAGES)[number] => (BREW_DAY_STAGES as readonly string[]).includes(stage);
/** One ingredient line as the editor holds it: strings until the sheet is saved. */
export type IngredientLine = { materialId: string; perBblQty: string; basis?: QuantityBasis; stage: IngredientStage; timingMinutes: string };
/** A typed amount in plain notation above zero. */
export const isAmount = (s: string) => isNumber(s) && isPositive(s);
export const lineReady = (l: IngredientLine) => l.materialId !== "" && isAmount(l.perBblQty) && (l.timingMinutes === "" || Number.isInteger(Number(l.timingMinutes)));

/** Fermentation and dry-hop additions are timed in whole days from the start of fermentation; the rest in minutes (#1478).
 *  Stored as minutes either way (timing_minutes). */
export const timedInDays = (stage: string) => stage === "fermentation" || stage === "dry_hop";
/** What bounds a line's timing: the boil time and the fermentation schedule's total days (conditioning included). */
export type TimingLimits = { boilMinutes?: number; fermentationDays: number };
/** The latest timing a line may carry, in minutes: a boil addition up to the boil time; fermentation and dry hop up to
 *  120 days or the recipe's own fermentation schedule, whichever is longer; anything else within one day. Without a
 *  boil time, a boil addition gets the one-day ceiling too. Shared with create_recipe_version's schema. */
export function timingLimitMinutes(stage: string, limits: TimingLimits): number {
  if (stage === "boil") return limits.boilMinutes ?? MINUTES_PER_DAY;
  if (timedInDays(stage)) return Math.max(120, limits.fermentationDays) * MINUTES_PER_DAY;
  return MINUTES_PER_DAY;
}
/** A fermentation schedule's length in days, for TimingLimits. */
export const scheduleDays = (stages: readonly { days: number }[]) => stages.reduce((sum, s) => sum + Number(s.days), 0);

/** The sheet's fields: timing as typed, in days for timedInDays stages and minutes otherwise. */
export type IngredientFields = Omit<IngredientLine, "timingMinutes"> & { timing: string };
/** A different timing unit is a new question, not a conversion of the number the brewer typed. */
export const withIngredientStage = (fields: IngredientFields, stage: IngredientStage): IngredientFields => ({
  ...fields, stage, timing: timedInDays(fields.stage) === timedInDays(stage) ? fields.timing : "",
});
export const toIngredientFields = ({ timingMinutes, ...line }: IngredientLine): IngredientFields => ({
  ...line, timing: timingMinutes !== "" && timedInDays(line.stage) ? String(Number(timingMinutes) / MINUTES_PER_DAY) : timingMinutes,
});
export const fromIngredientFields = ({ timing, ...fields }: IngredientFields): IngredientLine => ({
  ...fields, timingMinutes: timing.trim() !== "" && timedInDays(fields.stage) ? String(Number(timing) * MINUTES_PER_DAY) : timing.trim(),
});

/** The range a timing typed in its stage's unit must fall in, or undefined when it is blank or already in range.
 *  `days` says the unit: whole days for fermentation and dry hop, whole minutes otherwise. */
export function timingOutOfRange(stage: string, timing: string, limits: TimingLimits): { days: boolean; max: number } | undefined {
  if (timing.trim() === "") return undefined;
  const days = timedInDays(stage), max = timingLimitMinutes(stage, limits) / (days ? MINUTES_PER_DAY : 1);
  const n = Number(timing);
  const ok = !numberNotationError(timing) && isNumber(timing) && Number.isInteger(n) && n >= 0 && n <= max;
  return ok ? undefined : { days, max };
}
/** The same prerequisites as lineReady, plus the stage's timing range, named beside Save ingredient. */
export function ingredientReason(fields: IngredientFields, limits: TimingLimits): string | null {
  const range = timingOutOfRange(fields.stage, fields.timing, limits);
  const stage = sentenceCase(fields.stage).toLowerCase();
  return submitReason([
    ...(!fields.materialId ? ["a material"] : []),
    ...(!isAmount(fields.perBblQty) ? ["a quantity per barrel above zero"] : []),
    ...(range ? [range.days ? `${stage} day from 0 to ${range.max}` : `${stage} timing from 0 to ${range.max} minutes`] : []),
  ]);
}
/** What the Ingredient sheet needs to take a line as a count of packs: the material's pack and the recipe's batch size in bbl. */
type PackEntry = Pack & { batchBbl: number };
/** The count field's label: "Bags (55 lb) for 22 bbl", or "Packs (50 lb) for 22 bbl" for a material with no pack word. */
export const packsLabel = (e: PackEntry) => `${sentenceCase(packNoun(e.packName))} (${e.factor} ${e.unit}) for ${e.batchBbl} bbl`;
/** The per-bbl field's text for a typed count of packs (packs × pack size ÷ batch size); "" while the count is not a number. */
export const packsToPerBbl = (packs: string, e: PackEntry): string => (isNumber(packs) ? String(perBblForPacks(Number(packs), e.factor, e.batchBbl)) : "");
/** The count field's text. What was typed stands while the per-bbl amount is still the one it gave, so "2." is not
 *  rewritten to "2" mid-typing. Otherwise the count is worked out from the per-bbl amount (its batch amount over the
 *  pack size, to 4 decimals), which keeps the two fields in step; "" without a per-bbl amount above zero. */
export function packsFieldText(perBblQty: string, typed: string, e: PackEntry, basis?: QuantityBasis): string {
  if (packsToPerBbl(typed, e) === perBblQty) return typed;
  return Number(perBblQty) > 0 ? String(fromTicks(toTicks(batchQty(Number(perBblQty), e.batchBbl, basis) / e.factor))) : "";
}

export function packEntryFields(value: string, entry: PackEntry) {
  const perBblQty = packsToPerBbl(value, entry);
  const basis = perBblQty ? { qty: fromPacks(Number(value), 0, entry.factor), bbl: entry.batchBbl } : undefined;
  return { perBblQty, basis };
}
/** A line typed as its total for the batch is a pack of one base unit: "100 lb for 22 bbl" is 100 packs of 1 lb,
 *  so packsToPerBbl and packsFieldText keep the total and the per-bbl amount in step. */
export const totalEntry = (unit: string, batchBbl: number): PackEntry => ({ factor: 1, unit, packName: null, batchBbl });
/** The total field's label: "Total for 22 bbl (lb)". */
export const totalLabel = (e: PackEntry) => `Total for ${e.batchBbl} bbl (${e.unit})`;
/** A per-bbl quantity to three significant digits: 40.909091 reads "40.9", 0.011364 reads "0.0114".
 *  Two fixed fraction digits would round small hop rates by 10-12%, so callers format with this before ingredientDetail. */
export const perBblDisplay = (n: number): string => n.toLocaleString("en-US", { maximumSignificantDigits: 3 });
/** A line's timing, "4 min", or "day 3" for a stage timed in days; "" when the line has none. */
export const ingredientTiming = (stage: string, timingMinutes: number | string | null) =>
  timingMinutes === null || timingMinutes === "" ? "" : timedInDays(stage) ? `day ${Number(timingMinutes) / MINUTES_PER_DAY}` : `${timingMinutes} min`;
/** "4 min · 1.2 lb / bbl", or "day 3 · 1.2 lb / bbl": a line's timing and amount as one phrase, for Prep's cellar
 *  plan (brew-prep-view.ts). The stage is not named; that caller names it. The recipe page prints the two apart (ingredientCells). */
export const ingredientDetail = (stage: string, timingMinutes: number | string | null, perBbl: number | string, unit?: string) =>
  [ingredientTiming(stage, timingMinutes), `${perBbl}${unit ? ` ${unit}` : ""} / bbl`].filter(Boolean).join(" · ");
/** Name and base unit by material id, for rows that name a material the command returned. */
export function materialLookup<M extends { id: string; name: string; base_uom: string }>(materials: readonly M[]) {
  const byId = new Map(materials.map((m) => [m.id, m]));
  return { name: (id: string) => byId.get(id)?.name ?? id.slice(0, 8), unit: (id: string) => byId.get(id)?.base_uom, get: (id: string) => byId.get(id) };
}
/** The material fields the recipe editor reads; both recipe pages project list_materials to this.
 *  Lives here, not in the "use client" editor, because the server pages call it (#440).
 *  purchase_uom_factor is base units per purchase pack (1 with no pack word = no pack, see hasPack); the page reads each line's batch amount in packs
 *  with it. pack_name is the word that pack is sold by ("bag"), or null when the material has none. The recipe page
 *  loads inactive materials too, so a line on one still reads its name; `active` keeps them out of the pickers. */
export type RecipeMaterial = { id: string; name: string; category: string; base_uom: string; extract_potential: number | null; alpha_acid: number | null; purchase_uom_factor: number; pack_name: PackName | null; active: boolean };
export const toRecipeMaterial = ({ id, name, category, base_uom, extract_potential, alpha_acid, purchase_uom_factor, pack_name, active }: RecipeMaterial): RecipeMaterial => ({ id, name, category, base_uom, extract_potential, alpha_acid, purchase_uom_factor, pack_name, active });
/** The materials a picker offers: the active ones, and an inactive one only while the sheet still uses it, so its line can be opened. */
export function offeredMaterials<M extends { id: string; active: boolean }>(materials: readonly M[], usedIds: readonly string[]): M[] {
  return materials.filter((m) => m.active || usedIds.includes(m.id));
}
export type FermentationStage = { name: string; kind: string; tempF: number; days: number };
export type WaterAddition = { materialId: string; qty: number; unit: string; stage: string };
export type WaterDraft = { targetProfileId: string; sourceProfileId: string; mashGal: string; spargeGal: string; targetMashPh: string; additions: WaterAddition[] };

export const EMPTY_WATER: WaterDraft = { targetProfileId: "", sourceProfileId: "", mashGal: "", spargeGal: "", targetMashPh: "", additions: [] };

/** The units the Water sheet takes its two volumes in. The draft and the saved recipe stay in gallons. */
export const WATER_VOLUME_UNITS = ["gal", "L"] as const;
/** A typed volume times `factor`, rounded to `digits` places. Empty or unreadable text comes back as typed, so the
 *  field's own check names the problem. */
export const scaledVolume = (text: string, factor: number, digits: number) =>
  !isNumber(text) ? text : String(Number((Number(text) * factor).toFixed(digits)));
/** Typed liters as the gallons a recipe stores: two places, the column's scale. */
export const waterGallons = (liters: string) => scaledVolume(liters, 1 / LITERS_PER_GALLON, 2);
/** Stored gallons as liters to one place. A hundredth of a gallon is 0.04 L, so liters typed to a tenth read back unchanged. */
export const waterLiters = (gallons: string) => scaledVolume(gallons, LITERS_PER_GALLON, 1);

/** An optional numeric field: empty means not given. */
export const optionalNumber = (s: string) => (s === "" ? undefined : Number(s));

/** Position comes from list order, never a typed number: move one slot up (-1) or down (+1). */
export function moveItem<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (to < 0 || to >= list.length) return list as T[];
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

export const upsertAt = <T>(list: readonly T[], index: number | undefined, item: T): T[] =>
  index === undefined ? [...list, item] : list.map((x, i) => (i === index ? item : x));

export const removeAt = <T>(list: readonly T[], index: number): T[] => list.filter((_, i) => i !== index);

/** The Mash schedule sheet's footer: the total, then which rest (if any) is recorded as the recipe's mash temperature. */
export function mashSummary(steps: readonly MashStep[]): string {
  const rest = saccharificationRest(steps);
  return `Total ${totalMinutes(steps)} min. ${rest ? `The ${rest.tempF} °F rest is recorded as the mash temperature.` : "No rest falls between 144 and 162 °F, so no mash temperature is recorded."}`;
}

/** A water addition row's detail on the Water sheet, "4 g · Mash". */
export const waterAdditionDetail = (a: { qty: number; unit: string; stage: string }) => `${a.qty} ${a.unit} · ${sentenceCase(a.stage)}`;

/** A mash step's or fermentation stage's kind as words, "Infusion"; "" when it only repeats the name ("Rest", kind "rest"). */
export const stepKind = ({ name, kind }: { name: string; kind: string }) => (kind.toLowerCase() === name.trim().toLowerCase() ? "" : sentenceCase(kind));

/** A mash step's row detail, "Infusion · 152 °F · 60 min"; the kind is dropped when it only repeats the step name. */
export const mashStepDetail = (step: MashStep): string => [stepKind(step), `${step.tempF} °F`, `${step.minutes} min`].filter(Boolean).join(" · ");

/** A fermentation stage's row detail, "68 °F · 4 days": on the schedule sheet and in a batch's cellar plan. */
export const fermentationStageDetail = (stage: FermentationStage) => `${stage.tempF} °F · ${plural(stage.days, "day")}`;

/** The schedule's total days. */
export const fermentationSummary = (stages: readonly FermentationStage[]) => `Total ${scheduleDays(stages)} days.`;

/** The process columns get_recipe returns on a version. batch_bbl is the batch the copy is written for; null means it has none. */
export type ProcessColumns = {
  batch_bbl: number | null; pre_boil_bbl: number | null; whirlpool_minutes: number | null; whirlpool_temp_f: number | null; whirlpool_rest_minutes: number | null; knockout_temp_f: number | null;
  target_water_profile_id: string | null; source_water_profile_id: string | null; mash_water_gal: number | null; sparge_water_gal: number | null; target_mash_ph: number | null;
};

// Sheet field shapes (strings, as typed) and why each Save is withheld (null when
// ready; ingredientReason's pattern), named beside the button. Pure, so a
// server component can call them: a "use client" module
// cannot export a function the server invokes.
export type MashStepFields = { name: string; kind: string; tempF: string; minutes: string };
export const toMashStepFields = (s?: MashStep): MashStepFields => ({ name: s?.name ?? "Infusion", kind: s?.kind ?? "infusion", tempF: s ? String(s.tempF) : "", minutes: s ? String(s.minutes) : "" });
/** Follow a picked type's name only while the brewer has not supplied a different name. */
export const scheduleKindPatch = (fields: { name: string; kind: string }, kind: string) => ({
  kind, name: !fields.name.trim() || fields.name === sentenceCase(fields.kind) ? sentenceCase(kind) : fields.name,
});
/** A schedule temperature in plain notation within the reading range (25 to 212 °F), as the schema requires (#1478). */
const scheduleTempOk = (s: string) => !numberNotationError(s) && isNumber(s) && Number(s) >= READING_BOUNDS.tempF.min && Number(s) <= READING_BOUNDS.tempF.max;
const TEMP_NEED = `a temperature from ${READING_BOUNDS.tempF.min} to ${READING_BOUNDS.tempF.max} °F`;
export const mashStepReason = (f: MashStepFields) => submitReason([
  ...(f.name.trim() ? [] : ["a step name"]),
  ...(scheduleTempOk(f.tempF) ? [] : [TEMP_NEED]),
  ...(isAmount(f.minutes) && Number.isInteger(Number(f.minutes)) ? [] : ["a whole number of minutes above zero"]),
]);
export type FermentationStageFields = { name: string; kind: string; tempF: string; days: string };
export const toStageFields = (s?: FermentationStage): FermentationStageFields => ({ name: s?.name ?? "Primary", kind: s?.kind ?? "primary", tempF: s ? String(s.tempF) : "", days: s ? String(s.days) : "" });
export const stageReason = (f: FermentationStageFields) => submitReason([
  ...(f.name.trim() ? [] : ["a stage name"]),
  ...(scheduleTempOk(f.tempF) ? [] : [TEMP_NEED]),
  ...(isAmount(f.days) ? [] : ["a duration above zero"]),
]);
export type WaterAdditionFields = { materialId: string; qty: string; unit: string; stage: string };
export const toAdditionFields = (a?: WaterAddition): WaterAdditionFields => ({ materialId: a?.materialId ?? "", qty: a ? String(a.qty) : "", unit: a?.unit ?? "g", stage: a?.stage ?? "mash" });
export const additionReason = (f: WaterAdditionFields) => submitReason([
  ...(f.materialId ? [] : ["a material"]),
  ...(isAmount(f.qty) ? [] : ["an amount above zero"]),
]);

/** A profile option the Water screen can compute from. */
export type WaterProfileIons = { id: string; name: string; ions: Ions };
/** A material as the Water screen sees it: `salt` undefined means the schema carries none yet, null means not a salt. */
export type SaltMaterial = { id: string; name: string; category?: string; salt?: Salt | null };

/** A list_water_profiles row (and the catalog fixture): a name and six ions in ppm columns. */
export type WaterProfileRow = { id: string; name: string } & Record<`${keyof Ions}_ppm`, number>;
export const profileIons = (p: Omit<WaterProfileRow, "id" | "name">): Ions =>
  Object.fromEntries(IONS.map((ion) => [ion, p[`${ion}_ppm`]])) as Ions;
/** The option the Water screen computes from; both live pages and the inventory map rows through this. */
export const toWaterProfileOption = (p: WaterProfileRow): WaterProfileIons => ({ id: p.id, name: p.name, ions: profileIons(p) });

const tenth = (n: number) => Math.round(n * 10) / 10;
/** Grams split into mash and sparge by volume; a stage that rounds to nothing folds into the other. */
export function splitByStage(grams: number, mashGal: number, spargeGal: number): { mash: number; sparge: number } {
  // A negative stage volume counts as empty, so its share goes to the other stage rather than vanishing.
  mashGal = Math.max(0, mashGal); spargeGal = Math.max(0, spargeGal);
  const total = mashGal + spargeGal;
  if (total <= 0) return { mash: tenth(grams), sparge: 0 };
  const mash = tenth(grams * mashGal / total), sparge = tenth(grams - mash);
  if (mash === 0) return { mash: 0, sparge: tenth(grams) };
  if (sparge === 0) return { mash: tenth(grams), sparge: 0 };
  return { mash, sparge };
}

const saltOf = (materials: SaltMaterial[], id: string) => materials.find((m) => m.id === id)?.salt;
const asSaltAdditions = (draft: WaterDraft, materials: SaltMaterial[]) =>
  draft.additions.map((a) => ({ salt: saltOf(materials, a.materialId), grams: gramsOf(a.qty, a.unit) }));

const hasSalt = (m: SaltMaterial): m is SaltMaterial & { salt: Salt } => Boolean(m.salt);

/** The solver's additions in place of the draft's salts; acids and unknown materials stay where they were.
 *  Two stocked materials carrying the same salt collapse to one suggestion, mapped to the first such material. */
export function suggestAdditions(draft: WaterDraft, source: Ions, target: Ions, materials: SaltMaterial[]): WaterAddition[] {
  const mashGal = Number(draft.mashGal) || 0, spargeGal = Number(draft.spargeGal) || 0;
  const stocked = materials.filter(hasSalt);
  const bySalt = new Map<Salt, string>();
  for (const m of stocked) if (!bySalt.has(m.salt)) bySalt.set(m.salt, m.id);
  const kept = draft.additions.filter((a) => !saltOf(materials, a.materialId));
  const suggested = suggestSalts({ source, target, totalGal: mashGal + spargeGal, salts: [...bySalt.keys()] }).flatMap(({ salt, grams }) => {
    const materialId = bySalt.get(salt)!;
    const { mash, sparge } = splitByStage(grams, mashGal, spargeGal);
    return [mash > 0 ? { materialId, qty: mash, unit: "g", stage: "mash" } : null, sparge > 0 ? { materialId, qty: sparge, unit: "g", stage: "sparge" } : null].filter((a): a is WaterAddition => a !== null);
  });
  return [...suggested, ...kept];
}

export const WARN_PPM = 20;
export type IonReadoutRow = { ion: string; detail: string; warning: boolean };
const ppm = (n: number) => String(Math.round(n));
/** Round before choosing the sign, so a delta like −0.4 renders "+0" and never "−0". */
const signed = (n: number) => { const r = Math.round(n); return r < 0 ? `−${-r}` : `+${r}`; };
/** Six rows, one per ion: "180 of 200 ppm · −20"; empty without a target. */
export function ionReadout(draft: WaterDraft, source: Ions, target: Ions | undefined, materials: SaltMaterial[]): IonReadoutRow[] {
  if (!target) return [];
  const rows = waterChemistry({ source, target, mashGal: Number(draft.mashGal) || 0, spargeGal: Number(draft.spargeGal) || 0, additions: asSaltAdditions(draft, materials) });
  return rows.map((r) => ({ ion: ION_LABELS[r.ion], detail: `${ppm(r.result)} of ${ppm(r.target!)} ppm · ${signed(r.delta!)}`, warning: Math.abs(r.delta!) > WARN_PPM }));
}

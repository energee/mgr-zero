// lib/recipe-gravity.ts — the one pure gravity calculation recipe RPCs and
// the editor preview call: given a recipe version's assumption columns
// (brewhouseEfficiency, yeastAttenuation) and its ingredients'
// per-bbl quantities and extract potentials, predicts OG/FG/ABV. Also what a
// brewed batch measured against that prediction (measuredGravity).
//
// A mash line yields its potential times brewhouse efficiency. At least one
// mash line is required. Sugar added at boil or whirlpool dissolves directly
// in the wort, so it yields its full potential. Lines at those stages without
// an extract potential (hops, finings) add nothing.
// Extract added after knockout (honey, fruit, priming sugar) is not counted.
// The recipe's one yeast attenuation applies to all extract, so a recipe
// with much sugar predicts its FG a little high.
//
// Volume basis: `perBblQty` is per barrel of finished wort into the fermenter,
// post-boil — not per barrel of mash, kettle-full or packaged beer. Boil-off
// and trub loss are therefore already accounted for by the brewer when the
// recipe is written; this function never models them.
//
// Mass unit (#540): PPG is gravity points per POUND per gallon, and
// `perBblQty` is in the material's base_uom, so each counted ingredient is
// converted to pounds first. A counted ingredient stocked by volume or count
// (syrup in gal, "each") has no honest weight, so there is no prediction.
//
// brewing-domain.md does not spell this equation; this implementation and its
// constants are pinned by the golden example in tests/recipe-gravity.test.ts.
// Not duplicated in SQL.
//
// Formula (extractPotential is SG-style, e.g. 1.037 = 37 PPG; 1 bbl = 31 US gal):
//   Potential = sum over mash lines(perBblQty * (extractPotential - 1) * 1000) / 31
//   Kettle    = sum over boil and whirlpool lines with a potential (the same) / 31
//   GU        = Potential * brewhouseEfficiency + Kettle
//   OG (SG)   = 1 + GU / 1000
//   FG (SG)   = 1 + (OG - 1) * (1 - yeastAttenuation)
//   Plato(SG) = max(0, -616.868 + 1111.14*SG - 630.272*SG^2 + 135.997*SG^3)  (ASBC cubic, clamped at water)
//   ABV       = 76.08 * (OG - FG) / (1.775 - OG) * (FG / 0.794)
//
// ABV uses the high-gravity form everywhere. The short (OG - FG) * 131.25
// reads low as beer gets stronger: 0.3 points at 7%, over half a point near 9%.
//
// recipe_versions.mash_temp_f is not an input here. The mash rest acts through
// yeastAttenuation: the editor moves the typed attenuation 1 point per °F when
// the rest changes (attenuationAfterMashChange in lib/mgr/recipe-assumptions.ts).

export type RecipeGravityIngredient = {
  perBblQty: number;
  /** Null when the material never had one typed (recipe_ingredients.extract_snapshot
   * is nullable). A mash ingredient without one means no prediction — see recipeGravity. */
  extractPotential: number | null | undefined;
  stage: string;
  /** The material's base_uom; perBblQty is in this unit. */
  unit: string | null | undefined;
};

export type RecipeGravityInput = {
  brewhouseEfficiency: number;
  yeastAttenuation: number;
  ingredients: RecipeGravityIngredient[];
};

export type RecipeGravityResult = {
  ogPlato: number;
  fgPlato: number;
  abv: number;
};

const BBL_TO_GALLONS = 31;
/** Pounds per one of each mass unit in public.uom. */
export const LB_PER: Record<string, number> = { lb: 1, kg: 2.20462, oz: 1 / 16, g: 0.00220462 };

/**
 * ASBC cubic approximation converting specific gravity to degrees Plato.
 * At or above SG 1.000 it is clamped at 0, because the cubic returns -0.003 at
 * exactly 1.000 and water is 0 °P. Below 1.000 it goes negative: a dry finished
 * beer (FG 0.998 is about -0.5 °P) is a real reading, and clamping it stored 0
 * and read it back as 1.000.
 */
export function sgToPlato(sg: number): number {
  const plato = -616.868 + 1111.14 * sg - 630.272 * sg ** 2 + 135.997 * sg ** 3;
  return sg >= 1 ? Math.max(0, plato) : plato;
}

/**
 * Plato back to specific gravity. The ASBC cubic above has no closed-form
 * inverse, so this is the standard brewing approximation
 * `sg = 1 + P / (258.6 - (P / 258.2) * 227.1)` rather than an exact reversal:
 * a Plato → SG → Plato round trip lands within 0.001 SG, which is finer than
 * any hydrometer a brewer reads. Lives here so the two conversions stay one
 * pair in one file (lib/mgr/gravity-unit.ts formats with it).
 */
export function platoToSg(plato: number): number {
  return 1 + plato / (258.6 - (plato / 258.2) * 227.1);
}

/** Why one counted line stops the prediction: no extract potential, or a unit that is not a mass. */
export type GravityBlocker = {
  /** The line's position in the ingredients array passed in. */
  index: number;
  reason: "no_extract" | "no_weight";
};

const isKettleSugar = (ingredient: RecipeGravityIngredient) =>
  (ingredient.stage === "boil" || ingredient.stage === "whirlpool") && ingredient.extractPotential != null;

/** Point-gallons per barrel before efficiency. gravityBlockers checks the weight and potential. */
const extractPoints = (ingredient: RecipeGravityIngredient) =>
  ingredient.perBblQty * LB_PER[ingredient.unit!] * (ingredient.extractPotential! - 1) * 1000;

/**
 * Lists every line that stops recipeGravity from predicting, so a page can say
 * why there is no prediction instead of only hiding it. A mash line is listed
 * when it has no potential: nobody typed one on the material
 * (recipe_ingredients.extract_snapshot is nullable), which is not "contributes
 * nothing" — skipping it would under-predict OG with no sign of it, and
 * defaulting it would invent one. A mash line or a kettle sugar is listed when
 * its unit is not a mass, so it has no honest weight (#540). A line with both
 * problems is listed twice, once per reason. Boil and whirlpool lines without
 * extract are never listed. A bill with no mash line can have no blockers
 * and still predict nothing.
 */
export function gravityBlockers(ingredients: RecipeGravityIngredient[]): GravityBlocker[] {
  const blockers: GravityBlocker[] = [];
  ingredients.forEach((ingredient, index) => {
    if (ingredient.stage !== "mash" && !isKettleSugar(ingredient)) return;
    if (ingredient.extractPotential == null) blockers.push({ index, reason: "no_extract" });
    if (!LB_PER[ingredient.unit ?? ""]) blockers.push({ index, reason: "no_weight" });
  });
  return blockers;
}

/**
 * The gravity points one barrel of wort would hold from the mash lines at 100%
 * efficiency, or null when nothing honest can be said: no mash ingredient, or
 * any gravityBlockers entry. A mash ingredient that truly bears no extract
 * (rice hulls) is given 1.000. Kettle sugars are not in it (kettlePointsPerBbl).
 */
export function potentialPointsPerBbl(ingredients: RecipeGravityIngredient[]): number | null {
  const mash = ingredients.filter((ingredient) => ingredient.stage === "mash");
  if (mash.length === 0 || gravityBlockers(ingredients).length > 0) return null;
  return mash.reduce((sum, line) => sum + extractPoints(line), 0) / BBL_TO_GALLONS;
}

function kettleExtract(ingredients: RecipeGravityIngredient[]) {
  let boil = 0, whirlpool = 0;
  for (const line of ingredients) {
    if (!isKettleSugar(line)) continue;
    if (line.stage === "boil") boil += extractPoints(line);
    else whirlpool += extractPoints(line);
  }
  return { boil: boil / BBL_TO_GALLONS, total: (boil + whirlpool) / BBL_TO_GALLONS };
}

/**
 * The gravity points one barrel of wort holds from its kettle sugars, all of
 * them: sugar dissolves in the wort, so brewhouse efficiency does not apply.
 * 0 with none. Read it only when potentialPointsPerBbl is not null: that null
 * also covers a kettle sugar with no weight, which this would read as NaN.
 */
export function kettlePointsPerBbl(ingredients: RecipeGravityIngredient[]): number {
  return kettleExtract(ingredients).total;
}

/** Percent ABV from SG readings, by the high-gravity formula: alcohol by weight from the gravity drop, then by
 *  volume through the beer's density over ethanol's (0.794). */
const abvFromSg = (og: number, fg: number) => 76.08 * (og - fg) / (1.775 - og) * (fg / 0.794);

/**
 * Predicts OG/FG/ABV from a recipe version's mash lines and kettle sugars, or
 * null when potentialPointsPerBbl is. Callers hide the prediction on null
 * rather than print 0.0 (#430).
 */
export function recipeGravity(input: RecipeGravityInput): RecipeGravityResult | null {
  return recipeGravityWithBoil(input).predicted;
}

/** Tinseth needs the wort strength before whirlpool sugar dissolves. OG includes both additions. */
export function recipeGravityWithBoil(input: RecipeGravityInput) {
  const potential = potentialPointsPerBbl(input.ingredients);
  if (potential === null) return { predicted: null, boilPlato: null };

  const kettle = kettleExtract(input.ingredients);
  const mash = potential * input.brewhouseEfficiency;
  const og = 1 + (mash + kettle.total) / 1000;
  const fg = 1 + (og - 1) * (1 - input.yeastAttenuation);
  const ogPlato = sgToPlato(og);
  return {
    predicted: { ogPlato, fgPlato: sgToPlato(fg), abv: abvFromSg(og, fg) },
    boilPlato: kettle.boil === kettle.total ? ogPlato : sgToPlato(1 + (mash + kettle.boil) / 1000),
  };
}

export type MeasuredGravityInput = {
  ogPlato: number | null;
  fgPlato: number | null;
  potentialPointsPerBbl: number | null;
  /** kettlePointsPerBbl of the same lines: sugar in the measured OG that the grain did not yield. */
  kettlePointsPerBbl: number;
  plannedBbl: number;
  knockoutBbl: number | null;
};

export type MeasuredGravity = {
  abv: number | null;
  apparentAttenuation: number | null;
  brewhouseEfficiency: number | null;
};

/**
 * What a batch's readings say, as fractions and a percent ABV. Grain follows
 * planned barrels and the wort is the knockout, so efficiency needs both: a
 * short knockout concentrates the same extract and must not read as higher
 * efficiency. Efficiency is the grain's: the kettle sugar's points, which
 * follow planned barrels as grain does, come out of the OG first. A metric is
 * null, never 0, when an input is missing. An OG of
 * water (a first reading of 0 °P) and a bill with no extract have nothing to
 * divide by, so those are null too.
 */
export function measuredGravity(input: MeasuredGravityInput): MeasuredGravity {
  const og = input.ogPlato === null ? null : platoToSg(input.ogPlato);
  const fg = input.fgPlato === null ? null : platoToSg(input.fgPlato);
  const finished = og !== null && fg !== null;
  return {
    abv: finished ? abvFromSg(og, fg) : null,
    apparentAttenuation: finished && og > 1 ? (og - fg) / (og - 1) : null,
    brewhouseEfficiency: og !== null && input.potentialPointsPerBbl && input.knockoutBbl !== null
      ? ((og - 1) * 1000 * input.knockoutBbl - input.kettlePointsPerBbl * input.plannedBbl) / (input.potentialPointsPerBbl * input.plannedBbl)
      : null,
  };
}

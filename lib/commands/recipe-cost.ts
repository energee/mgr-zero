// lib/commands/recipe-cost.ts — what a beer's ingredients cost, read from
// recipe_version_costs, one row for each recipe copy. The view owns the rule: each ingredient at its last
// purchase-order receipt cost, else at the material's typed price, and no cost
// at all while any ingredient has neither. These reads turn the view's material
// ids into names and add the recipe a beer starts from, for
// get_brand_recipe_cost. The recipe page does not read them: the editor costs the sheet as typed (lib/mgr/recipe-cost-view.ts).
import { unwrap, type Ctx } from "./registry";

export type RecipeVersionCost = {
  costCentsPerBbl: number | null;
  /** Names of ingredients with no receipt cost and no typed price. */
  uncosted: string[];
  /** Names of ingredients costed at the typed price, because the material has no receipt cost. */
  unreceived: string[];
};

/** One recipe copy's own ingredients. */
async function recipeVersionCost(ctx: Ctx, versionId: string): Promise<RecipeVersionCost> {
  const row = await unwrap(ctx.db.from("recipe_version_costs").select("cost_cents_per_bbl, uncosted_material_ids, unreceived_material_ids")
    .eq("recipe_version_id", versionId).maybeSingle()) as { cost_cents_per_bbl: number | null; uncosted_material_ids: string[]; unreceived_material_ids: string[] } | null;
  // A copy with no ingredients has no row.
  if (!row) return { costCentsPerBbl: null, uncosted: [], unreceived: [] };
  const ids = [...row.uncosted_material_ids, ...row.unreceived_material_ids];
  const materials = ids.length ? await unwrap(ctx.db.from("materials").select("id, name").in("id", ids).order("name").limit(ids.length)) as { id: string; name: string }[] : [];
  const named = (list: string[]) => materials.filter((m) => list.includes(m.id)).map((m) => m.name);
  return { costCentsPerBbl: row.cost_cents_per_bbl, uncosted: named(row.uncosted_material_ids), unreceived: named(row.unreceived_material_ids) };
}

const names = (...lists: string[][]) => [...new Set(lists.flat())].sort();

/** Everything that goes into the beer. A recipe that starts from a base lists only what is added after the
 *  split, so the base's newest saved copy, the one the next batch will use, is added. A base with no saved
 *  copy leaves the cost unknown. */
export async function beerCost(ctx: Ctx, versionId: string): Promise<RecipeVersionCost> {
  const [own, version] = await Promise.all([
    recipeVersionCost(ctx, versionId),
    unwrap(ctx.db.from("recipe_versions").select("recipes!inner(base_recipe_id)").eq("id", versionId).single()),
  ]);
  const baseRecipeId = version!.recipes.base_recipe_id;
  if (!baseRecipeId) return own;
  const newest = await unwrap(ctx.db.from("recipe_versions").select("id").eq("recipe_id", baseRecipeId)
    .order("version", { ascending: false }).limit(1).maybeSingle());
  if (!newest) return { ...own, costCentsPerBbl: null };
  const base = await recipeVersionCost(ctx, newest.id);
  return {
    costCentsPerBbl: own.costCentsPerBbl === null || base.costCentsPerBbl === null ? null : own.costCentsPerBbl + base.costCentsPerBbl,
    uncosted: names(own.uncosted, base.uncosted),
    unreceived: names(own.unreceived, base.unreceived),
  };
}

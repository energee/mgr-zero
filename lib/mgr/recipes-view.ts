// lib/mgr/recipes-view.ts — view-model for the Recipes list. Each row is a
// recipe's title (its brand with alias, else its own name; recipeTitle in
// lib/mgr/labels.ts) and the day it was added, one RecordTable column each.
// Under the title sit its description (its own name, when it adds to a brand
// title), "No brand yet" for a recipe not linked to a brand, and whether its
// sheet has been written: a recipe saved by name alone is not written yet.
// The list never names a version. `backHref`, `createHref` and
// `waterProfilesHref` are the live destinations of the More back, New recipe
// and the Water profiles row (where a recipe's source and target water come
// from); fixtures leave them unset so the inventory frame stays inert.
// Inventory and live both pass list_recipes rows, so the frame draws live copy.
import type { EmptyState } from "./empty-state";
export type RecipesRowView = {
  key: string;
  title: string;
  /** The recipe's own name under a brand title that it adds to; null otherwise. */
  description: string | null;
  /** False while the recipe brews no brand: its title is its own name, and the row says No brand yet. */
  branded: boolean;
  /** False until the recipe's sheet has been saved once (list_recipes' latest_version is null). */
  written: boolean;
  /** The day the recipe was added, printed ("Nov 3, 2026") so the Added header sorts it as a date. */
  added: string;
  href: string;
};

export type RecipesViewModel = {
  backHref?: string;
  createHref?: string;
  waterProfilesHref?: string;
  rows: RecipesRowView[];
  empty?: EmptyState;
};

export type RecipesSnapshot = {
  backHref?: string;
  createHref?: string;
  waterProfilesHref?: string;
  /** list_recipes rows: title and description as it worked them out, and brand_id to say whether it brews one. */
  recipes: { id: string; title: string; description: string | null; brand_id: string | null; latest_version: number | null; added: string }[];
  /** A search is on, so an empty list means no match, not no recipes. */
  filtered?: boolean;
};

const NO_RECIPES: EmptyState = { title: "No recipes yet" };
const NO_MATCH: EmptyState = { title: "No recipes match" };

export function toRecipesViewProps(s: RecipesSnapshot): RecipesViewModel {
  const { backHref, createHref, waterProfilesHref, recipes } = s;
  return {
    backHref,
    createHref,
    waterProfilesHref,
    empty: recipes.length > 0 ? undefined : s.filtered ? NO_MATCH : NO_RECIPES,
    rows: recipes.map((r) => ({
      key: r.id, title: r.title, description: r.description, branded: r.brand_id !== null, written: r.latest_version !== null, added: r.added, href: `/recipes/${r.id}`,
    })),
  };
}

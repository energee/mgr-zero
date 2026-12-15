// tests/recipe-brand-title.test.ts — a recipe linked to a brand is titled by
// the brand (recipeTitle in lib/mgr/labels.ts), so its own name is optional:
// the table requires a brand or a non-blank name, and the recipe commands say
// so in words. Every read that names a recipe returns the title.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedMaterial } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
type Recipe = { id: string; name: string | null; brand_id: string | null };
type Listed = Recipe & { title: string; description: string | null; latest_version_id: string | null };
let breweryId: string;
let owner: Ctx;
let brewer: Ctx;

const brand = (name: string, alias?: string) => runCommand("upsert_brand", { name, alias }, owner) as Promise<{ id: string }>;
const createRecipe = (input: Record<string, unknown>) => runCommand("create_recipe", input, brewer) as Promise<Recipe>;
const listed = async (id: string, q?: string) => (await runCommand("list_recipes", { q }, brewer) as Listed[]).find((r) => r.id === id);

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  owner = await makeStaffCtx(breweryId, "admin");
  brewer = await makeStaffCtx(breweryId, "brewer");
});

describe("a recipe titled by its brand", () => {
  it("is created with a brand and no name, and every read titles it by the brand with alias", async () => {
    const treeNewt = await brand("Tree Newt #7", "Pond Series #7");
    const recipe = await createRecipe({ brandId: treeNewt.id });
    expect(recipe.name).toBeNull();

    const read = await runCommand("get_recipe", { recipeId: recipe.id }, brewer) as { recipe: Listed };
    expect(read.recipe).toMatchObject({ title: "Tree Newt #7 · Pond Series #7", description: null });
    expect(await listed(recipe.id)).toMatchObject({ title: "Tree Newt #7 · Pond Series #7", description: null });
    // A search finds it by what it is called: the brand's name or alias.
    expect(await listed(recipe.id, "pond series")).toBeDefined();
    const hits = await runCommand("search_entities", { q: "Tree Newt", kinds: ["recipe"] }, brewer) as { id: string; label: string }[];
    expect(hits).toContainEqual(expect.objectContaining({ id: recipe.id, label: "Tree Newt #7 · Pond Series #7" }));
  });

  it("keeps a name that says something the brand does not as the description, and batches read the title", async () => {
    const treeFrog = await brand("Bell Frog");
    const recipe = await createRecipe({ name: "Bell Frog test 2", brandId: treeFrog.id });
    expect(await listed(recipe.id)).toMatchObject({ title: "Bell Frog", description: "Bell Frog test 2" });
    // The description is searched too.
    expect(await listed(recipe.id, "test 2")).toBeDefined();

    const malt = await seedMaterial(breweryId, { name: "Title malt", category: "malt" });
    const version = await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.8,
      ingredients: [{ materialId: malt, perBblQty: 40, stage: "mash" }],
    }, brewer) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-12-01", plannedBbl: 10, recipeVersionId: version.id }, brewer) as { id: string };
    const batches = await runCommand("list_batches", {}, brewer) as { id: string; recipe_name: string | null }[];
    expect(batches.find((b) => b.id === batch.id)?.recipe_name).toBe("Bell Frog");
    // The brew-day plan carries the brand, so the sheet titles the recipe the same way.
    const plan = await runCommand("get_brew_day_plan", { batchId: batch.id }, brewer) as { plan: { recipe: string | null; recipeBrand: { name: string; alias: string | null } | null } };
    expect(plan.plan).toMatchObject({ recipe: "Bell Frog test 2", recipeBrand: { name: "Bell Frog", alias: null } });
  });

  it("refuses a recipe with neither a brand nor a name, in the commands and in the table", async () => {
    await expect(createRecipe({})).rejects.toThrow(/needs a name or a brand/);
    await expect(createRecipe({ name: "   " })).rejects.toThrow(/needs a name or a brand/);
    const raw = await admin.from("recipes").insert({ brewery_id: breweryId, name: null });
    expect(raw.error?.code).toBe("23514");
    const blank = await admin.from("recipes").insert({ brewery_id: breweryId, name: "  " });
    expect(blank.error?.code).toBe("23514");
  });

  it("lets a branded recipe drop its name, and refuses to clear the brand of a recipe without one", async () => {
    const newt = await brand("Newt");
    const recipe = await createRecipe({ name: "Newt draft", brandId: newt.id });
    const cleared = await runCommand("update_recipe", { recipeId: recipe.id, name: " ", note: null }, brewer) as Recipe;
    expect(cleared.name).toBeNull();
    await expect(runCommand("set_recipe_brand", { recipeId: recipe.id, brandId: null }, brewer)).rejects.toThrow(/needs a name or a brand/);

    const unbranded = await createRecipe({ name: "Unbranded draft" });
    await expect(runCommand("update_recipe", { recipeId: unbranded.id, name: "", note: null }, brewer)).rejects.toThrow(/needs a name or a brand/);
  });
});

describe("a recipe that starts from a base (docs/plans/recipe-base.md)", () => {
  it("get_recipe names the base and the beers made from it, by title, and list_recipes can ask for bases only", async () => {
    const base = await createRecipe({ name: "Lineage sour base" });
    const fruited = await brand("Lineage Fruited");
    const final = await createRecipe({ brandId: fruited.id, baseRecipeId: base.id });

    const finalRead = await runCommand("get_recipe", { recipeId: final.id }, brewer) as { recipe: { base_recipe_id: string | null }; startsFrom: unknown; madeFromThis: unknown[] };
    expect(finalRead.recipe.base_recipe_id).toBe(base.id);
    expect(finalRead.startsFrom).toEqual({ id: base.id, title: "Lineage sour base" });
    expect(finalRead.madeFromThis).toEqual([]);
    const baseRead = await runCommand("get_recipe", { recipeId: base.id }, brewer) as { startsFrom: unknown; madeFromThis: unknown[] };
    expect(baseRead).toMatchObject({ startsFrom: null, madeFromThis: [{ id: final.id, title: "Lineage Fruited" }] });

    expect(await listed(final.id)).toMatchObject({ base_recipe_id: base.id });
    const bases = await runCommand("list_recipes", { bases: true }, brewer) as Listed[];
    expect(bases.map((r) => r.id)).toContain(base.id);
    expect(bases.map((r) => r.id)).not.toContain(final.id);
    // With a search too, a final recipe is left out.
    const found = await runCommand("list_recipes", { q: "Lineage", bases: true }, brewer) as Listed[];
    expect(found.map((r) => r.id)).toEqual([base.id]);
  });
});

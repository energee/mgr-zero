// app/(app)/recipes/[id]/page.tsx — the one recipe page. It opens the current
// saved copy in the editor (recipe-version-form.tsx), with the recipe's brand
// and the brands to pick from (with "+ Add" for a new brand when the person may create one), its name and note as stored (for Edit
// name and note) and, from toRecipePageModel, its title and description, the saved date,
// Schedule batch, the figures the saved copy froze, Batch actuals
// (get_recipe_outcomes, asked for the copy being shown, whose grain bill decides
// which other recipes' batches it adds) and As brewed around the sheet. The
// editor also takes each material's cost now (list_material_costs) and works
// the sheet's ingredient cost out as the lines change, and what the brewery's
// finished batches measured (list_batch_measurements), from which Recipe
// numbers suggests the two assumptions. A
// recipe not saved yet opens the blank sheet. ?v=N naming an earlier copy reads
// that copy out read only (RecipeView), and ignores ?from. ?from=N is Use this
// again: the editor opens on the current copy with copy N loaded as an unsaved
// change. A ?v= naming the current copy, or a ?from= that would load nothing,
// redirects to the plain address, so a later save cannot turn it into a
// read-out or load the copy again. A ?v= or ?from= that names no saved copy is
// not found. The page only fetches and renders. Schedule batch opens
// /batches?recipe=<id>, whose New batch sheet starts on the saved recipe
// (schedule_batch). A recipe that starts from a base (a final recipe) has no
// brew day and no Schedule batch; its page links the base under Starts from,
// and a base's page lists Beers made from this. Before the first save, and
// when no recipe starts from this one, Starts from is a pick (set_recipe_base)
// over the recipes that start from no base (list_recipes with bases).
import { redirect } from "next/navigation";
import { KeptEntries } from "@/components/mgr/kept-entries";
import { RecipeView } from "@/components/mgr/views/recipe";
import { canRun } from "@/lib/commands/registry";
import { RecipeEditor } from "./recipe-version-form";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { shouldKeepDraft } from "@/lib/mgr/recipe-draft";
import { toRecipeMaterial, toWaterProfileOption, type RecipeMaterial, type WaterProfileRow } from "@/lib/mgr/recipe-process-view";
import { basePickOptions, loadedNotice, recipeCopyState, recipePageTitle, toRecipePageModel, versionToDraft, type RecipeOutcome } from "@/lib/mgr/recipe-view";
import { toMaterialCosts } from "@/lib/mgr/recipe-cost-view";
import type { BatchMeasurement } from "@/lib/mgr/recipe-assumptions";
import { getRecipePageData } from "../recipe-data";
import { RefreshOnReturn } from "@/components/mgr/refresh-on-return";

type Copy = string | string[] | undefined;
type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ v?: Copy; from?: Copy }>;
};

/** A ?v= or ?from= copy number. A repeated parameter is NaN, which get_recipe refuses, so the page is not found. */
function copyNumber(v: Copy): number | undefined {
  return v === undefined ? undefined : typeof v === "string" ? Number(v) : NaN;
}

export async function generateMetadata({ params, searchParams }: Props) {
  const [{ id }, { v }] = await Promise.all([params, searchParams]);
  const { snapshot } = await getRecipePageData(id, copyNumber(v));
  return { title: recipePageTitle(snapshot) };
}

export default async function RecipePage({ params, searchParams }: Props) {
  const [{ id }, { v, from }] = await Promise.all([params, searchParams]);
  const { brewery, ctx, snapshot } = await getRecipePageData(id, copyNumber(v));
  const [materials, gravityUnit, profiles, brands, outcomes, costs, measurements] = (await Promise.all([
    // Inactive ones too: a line on a material set inactive since still reads its name, not its id.
    runCommand("list_materials", { includeInactive: true }, ctx),
    runCommand("get_gravity_unit", {}, ctx),
    runCommand("list_water_profiles", {}, ctx),
    runCommand("list_brands", {}, ctx),
    runCommand("get_recipe_outcomes", { recipeId: id, version: snapshot.version?.version }, ctx),
    runCommand("list_material_costs", {}, ctx),
    runCommand("list_batch_measurements", {}, ctx),
  ])) as [RecipeMaterial[], { effective: GravityUnit }, WaterProfileRow[], { id: string; name: string; alias: string | null }[], { batches: RecipeOutcome[] }, Parameters<typeof toMaterialCosts>[0], BatchMeasurement[]];
  const { recipe, version } = snapshot;
  const latest = snapshot.versions[0];
  // The base may change only before the first save, and not on a recipe others start from (set_recipe_base refuses both).
  const bases = !version && snapshot.madeFromThis.length === 0
    ? basePickOptions(await runCommand("list_recipes", { bases: true }, ctx) as { id: string; title: string }[], recipe.id)
    : undefined;
  const copy = recipeCopyState(version?.version ?? null, latest);
  if (v !== undefined && copy === "current") redirect(`/recipes/${id}`);
  const model = toRecipePageModel(snapshot, { materials, profiles, unit: gravityUnit.effective, timeZone: brewery.timeZone, outcomes: outcomes.batches });
  // An earlier copy is read as brewed; only the current one is edited.
  if (copy === "earlier") return <RecipeView readOnly model={model} />;

  const initial = versionToDraft(snapshot) ?? undefined;
  // Use this again: the copy ?from names, read beside the current one. A copy that matches what is saved has nothing to load.
  const earlier = from === undefined ? null : (await getRecipePageData(id, copyNumber(from))).snapshot;
  const draft = earlier && versionToDraft(earlier);
  const loaded = earlier?.version && draft && initial && shouldKeepDraft(initial, draft)
    ? { draft, notice: loadedNotice(outcomes.batches, earlier.version.version, latest) }
    : undefined;
  if (from !== undefined && !loaded) redirect(`/recipes/${id}`);
  const { description, saved, savedNote, scheduleHref, recipeNote, actuals, actualsNote, history, figures, figureNotes, startsFrom, madeFromThis } = model;
  return (
    <>
    <RefreshOnReturn />
    <KeptEntries form="recipe" recordId={id}><RecipeEditor
      key={recipe.id}
      recipeId={recipe.id} title={model.title} backHref="/recipes"
      brandId={recipe.brand_id} brands={brands} canCreateBrand={canRun(ctx, "upsert_brand")} storedName={recipe.name} storedNote={recipe.note}
      bases={bases} baseId={recipe.base_recipe_id}
      page={{ description, saved, savedNote, scheduleHref, recipeNote, actuals, actualsNote, history, figures, figureNotes, startsFrom, madeFromThis }}
      // What get_recipe predicted for the saved copy; the editor compares its live preview against these.
      savedFigures={version ? { ogPlato: snapshot.ogPlato, fgPlato: snapshot.fgPlato, abv: snapshot.abv, ibu: snapshot.ibu } : undefined}
      initial={initial} baseVersionId={version?.id ?? null} baseVersion={version?.version ?? 0} loaded={loaded}
      materials={materials.map(toRecipeMaterial)} profiles={profiles.map(toWaterProfileOption)} unit={gravityUnit.effective}
      costs={toMaterialCosts(costs)} measurements={measurements}
     /></KeptEntries>
     </>
  );
}

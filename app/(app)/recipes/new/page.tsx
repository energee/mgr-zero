// app/(app)/recipes/new/page.tsx — a recipe that does not exist yet: the
// Recipe editor (../[id]/recipe-version-form.tsx) with the parent fields on
// top: the brand ("+ Add" for a new brand when the person may create one), then the name,
// which a brand makes an optional description, and Starts from, the recipe
// it is made from (list_recipes with bases), which makes it a final recipe with
// no brew day. One save runs create_recipe
// then create_recipe_version and lands on the recipe.
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { toRecipeMaterial, toWaterProfileOption, type RecipeMaterial, type WaterProfileRow } from "@/lib/mgr/recipe-process-view";
import "@/lib/commands/all";
import { canRun } from "@/lib/commands/registry";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { toMaterialCosts } from "@/lib/mgr/recipe-cost-view";
import type { BatchMeasurement } from "@/lib/mgr/recipe-assumptions";
import { RecipeEditor } from "../[id]/recipe-version-form";
import { basePickOptions } from "@/lib/mgr/recipe-view";
import { navTitle } from "@/lib/mgr/nav";
import { RefreshOnReturn } from "@/components/mgr/refresh-on-return";

export const metadata = { title: navTitle("/recipes/new") };

type Named = { id: string; name: string; alias?: string | null };

export default async function NewRecipePage() {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const [brands, materials, gravityUnit, profiles, costs, measurements, bases] = (await Promise.all([
    runCommand("list_brands", {}, ctx), runCommand("list_materials", {}, ctx), runCommand("get_gravity_unit", {}, ctx), runCommand("list_water_profiles", {}, ctx),
    runCommand("list_material_costs", {}, ctx), runCommand("list_batch_measurements", {}, ctx), runCommand("list_recipes", { bases: true }, ctx),
  ])) as [Named[], RecipeMaterial[], { effective: GravityUnit }, WaterProfileRow[], Parameters<typeof toMaterialCosts>[0], BatchMeasurement[], { id: string; title: string }[]];
  return (
    <>
    <RefreshOnReturn />
    <RecipeEditor
      title="New recipe" backHref="/recipes"
      brands={brands.map(({ id, name, alias }) => ({ id, name, alias }))} canCreateBrand={canRun(ctx, "upsert_brand")} bases={basePickOptions(bases)}
      materials={materials.map(toRecipeMaterial)}
      profiles={profiles.map(toWaterProfileOption)} unit={gravityUnit.effective}
      costs={toMaterialCosts(costs)} measurements={measurements}
    />
    </>
  );
}

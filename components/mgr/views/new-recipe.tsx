// components/mgr/views/new-recipe.tsx — the recipe parent fields: what a
// recipe is before its sheet is saved. The brand it brews, then its name and a
// note. A recipe with a brand is titled by it (recipeTitle), so its name is
// then an optional Description; without a brand the Name is required. The
// brand's hint sits under its picker, which also offers New brand… when the
// caller can create one (onNewBrand opens the New brand sheet). Fields only,
// no form or layout of their own (RecipeView's parentForm row lays them out
// side by side): the live editor (app/(app)/recipes/[id]/recipe-version-form.tsx)
// draws them there, above the blank sheet, so one save creates both. A saved
// recipe has no such fields: its brand is a pick in the page's sentence, and
// its name and note are edited in the Recipe name sheet (RecipeNameView): the
// same two fields without the brand, over their Save. The inventory draws it
// with no onSave; the live sheet (recipes/[id]/schedule-sheets.tsx) runs
// update_recipe. NewBrandView is the New brand sheet's body: a name and an
// optional alias, over Create brand (upsert_brand, live in schedule-sheets.tsx).
"use client";

import { NEW_BRAND, NEW_BRAND_OPTION, nameWithAlias } from "@/lib/mgr/labels";
import { useId, useState } from "react";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { FieldDescription } from "@/components/ui/field";
import { NONE } from "@/components/ui/select";

export type NewRecipeValues = { name: string; brandId: string; note: string };
export type NewRecipeBrand = { id: string; name: string; alias?: string | null };
export const BLANK_RECIPE: NewRecipeValues = { name: "", brandId: "", note: "" };

/** The recipe's own name field: a Description under a brand's title, else the required Name. */
const nameLabel = (branded: boolean) => (branded ? "Description · optional" : "Name");

export function NewRecipeFieldsView({ brands, branded, values, onChange, onNewBrand, busy = false }: {
  /** The brands to pick from; omitted, there is no Brand field (the Recipe name sheet). */
  brands?: NewRecipeBrand[];
  /** Without a Brand field: whether the recipe brews a brand, which makes its name an optional Description. */
  branded?: boolean;
  values?: NewRecipeValues;
  onChange?: (values: NewRecipeValues) => void;
  /** Offers New brand… in the Brand pick; picking it calls this. Omitted when the person cannot create a brand. */
  onNewBrand?: () => void;
  busy?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState(values ?? BLANK_RECIPE);
  const v = onChange ? (values ?? draft) : draft;
  const set = (patch: Partial<NewRecipeValues>) => { const next = { ...v, ...patch }; setDraft(next); onChange?.(next); };
  const hasBrand = brands ? v.brandId !== "" : Boolean(branded);
  const brandOptions = [{ value: NONE, label: "Not decided" }, ...(brands ?? []).map((b) => ({ value: b.id, label: nameWithAlias(b) })), ...(onNewBrand ? [NEW_BRAND_OPTION] : [])];
  return (
    <>
      {brands ? E.pick("Brand · optional", v.brandId || NONE, brandOptions, {
        onChange: (x) => (x === NEW_BRAND ? onNewBrand?.() : set({ brandId: x === NONE ? "" : x })), disabled: busy,
        description: <FieldDescription>The recipe is called by the brand it brews. Leave it undecided to name the recipe yourself; packaging always asks for the brand.</FieldDescription>,
      }) : null}
      {E.edit(nameLabel(hasBrand), v.name, "text", undefined, { onChange: (nextValue: string) => set({ name: nextValue }), id: `${id}-name`, disabled: busy, required: !hasBrand })}
      {E.edit("Note · optional", v.note, "text", undefined, { onChange: (nextValue: string) => set({ note: nextValue }), id: `${id}-note`, disabled: busy })}
    </>
  );
}

/** The Recipe name sheet's body: a saved recipe's name (its Description when it brews a brand) and note, and the Save
 *  that writes them (update_recipe). */
export function RecipeNameView({ values, branded = false, onChange, onSave, busy = false, error }: {
  values: Pick<NewRecipeValues, "name" | "note">;
  /** The recipe brews a brand, so its name is an optional Description. */
  branded?: boolean;
  onChange?: (values: Pick<NewRecipeValues, "name" | "note">) => void;
  onSave?: () => void;
  busy?: boolean;
  error?: string | null;
}) {
  return (
    <div className="flex flex-col gap-4">
      <NewRecipeFieldsView branded={branded} values={{ ...BLANK_RECIPE, ...values }} onChange={onChange && (({ name, note }) => onChange({ name, note }))} busy={busy} />
      <CommandFormMessage error={error} />
      <CommandFormFooter>
        {E.submit(branded ? "Save description and note" : "Save name and note", { type: "button", submitting: busy, reason: branded || values.name.trim() ? undefined : "Enter a name.", onClick: onSave })}
      </CommandFormFooter>
    </div>
  );
}

export type NewBrandValues = { name: string; alias: string };
export const BLANK_BRAND: NewBrandValues = { name: "", alias: "" };

/** The New brand sheet's body: the brand's name and an optional alias (a series name such as "Pond Series #7"), over
 *  Create brand. `abv` is the recipe's predicted ABV, which the new brand takes; absent when there is none. */
export function NewBrandView({ values, abv, onChange, onSave, busy = false, error }: {
  values: NewBrandValues;
  abv?: string;
  onChange?: (values: NewBrandValues) => void;
  onSave?: () => void;
  busy?: boolean;
  error?: string | null;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      {E.edit("Name", values.name, "text", undefined, { onChange: (name: string) => onChange?.({ ...values, name }), id: `${id}-name`, disabled: busy, required: true })}
      {E.edit("Alias · optional", values.alias, "text", undefined, {
        onChange: (alias: string) => onChange?.({ ...values, alias }), id: `${id}-alias`, disabled: busy,
        note: "An informal name, such as a series number, shown after the brand's name.",
      })}
      {abv ? <p className="text-muted-foreground text-sm">The brand takes this recipe&apos;s predicted ABV, {abv}. Add its style and the rest on Catalog.</p> : null}
      <CommandFormMessage error={error} />
      <CommandFormFooter>
        {E.submit("Create brand", { type: "button", submitting: busy, reason: values.name.trim() ? undefined : "Enter a name.", onClick: onSave })}
      </CommandFormFooter>
    </div>
  );
}

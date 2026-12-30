// components/mgr/views/new-recipe.tsx — the recipe parent fields: what a
// recipe is before its sheet is saved. The brand it brews, then its name,
// optional batch size and note, then Starts from when there are recipes it may start from (a final
// recipe, with no brew day of its own). A recipe with a brand is titled by it (recipeTitle), so its name is
// then an optional Description; without a brand the Name is required. The
// brand's hint sits under its picker, with a "+ Add" button beside it when the
// caller can create a brand (AddBrandButton; onNewBrand opens the New brand sheet). Fields only,
// no form or layout of their own (RecipeView's parentForm row lays them out
// side by side): the live editor (app/(app)/recipes/[id]/recipe-version-form.tsx)
// draws them there, above the blank sheet, so one save creates both. A saved
// recipe has no such fields: its brand is a pick in the page's sentence, and
// its name and note are edited in the Recipe name sheet (RecipeNameView): the
// same two fields without the brand, over their Save. The sheet (recipes/[id]/schedule-sheets.tsx) runs
// update_recipe. NewBrandView is the New brand sheet's body: a name and an
// optional alias, over Create brand (upsert_brand, live in schedule-sheets.tsx).
"use client";

import { brandPickOptions } from "@/lib/mgr/labels";
import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/mgr/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useId, useState } from "react";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { NONE } from "@/components/ui/select";
import { BATCH_BBL_BOUNDS } from "@/lib/mgr/recipe-view";

/** `baseId` is the recipe the new one starts from, "" for none. */
export type NewRecipeValues = { name: string; brandId: string; note: string; baseId: string };
export type NewRecipeBrand = { id: string; name: string; alias?: string | null };
export const BLANK_RECIPE: NewRecipeValues = { name: "", brandId: "", note: "", baseId: "" };

/** The recipe's own name field: a Description under a brand's title, else the required Name. */
const nameLabel = (branded: boolean) => (branded ? "Description · optional" : "Name");

export function NewRecipeFieldsView({ brands, bases = [], branded, values, onChange, batchBbl, onBatchBblChange, onBatchBblBlur, onNewBrand, busy = false }: {
  /** The brands to pick from; omitted, there is no Brand field (the Recipe name sheet). */
  brands?: NewRecipeBrand[];
  /** The recipes the new one may start from (basePickOptions); with none there is no Starts from field. */
  bases?: { value: string; label: string }[];
  /** Without a Brand field: whether the recipe brews a brand, which makes its name an optional Description. */
  branded?: boolean;
  values?: NewRecipeValues;
  onChange?: (values: NewRecipeValues) => void;
  /** Only New recipe shows the draft's optional batch size beside its name. */
  batchBbl?: string;
  onBatchBblChange?: (value: string) => void;
  onBatchBblBlur?: () => void;
  /** Draws "+ Add" beside the Brand pick; pressing it calls this. Omitted when the person cannot create a brand. */
  onNewBrand?: () => void;
  busy?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState(values ?? BLANK_RECIPE);
  const v = onChange ? (values ?? draft) : draft;
  const set = (patch: Partial<NewRecipeValues>) => { const next = { ...v, ...patch }; setDraft(next); onChange?.(next); };
  const hasBrand = brands ? v.brandId !== "" : Boolean(branded);
  const brandOptions = brandPickOptions(brands ?? [], { value: NONE, label: "Not decided" });
  return (
    <>
      {brands ? (
        <div className="flex w-full flex-col gap-2 @md:w-auto">
          {/* The pick and its + Add share a row, the button level with the select; the select keeps the other fields' width (w-52) on the desk. */}
          <div className="flex items-end gap-1">
            <div className="min-w-0 flex-1 @md:w-52 @md:flex-none">{E.pick("Brand · optional", v.brandId || NONE, brandOptions, { onChange: (x) => set({ brandId: x === NONE ? "" : x }), disabled: busy, help: "The recipe is called by the brand it brews. Not decided yet? Name the recipe yourself; packaging always asks for the brand." })}</div>
            {onNewBrand ? <AddBrandButton onClick={onNewBrand} disabled={busy} /> : null}
          </div>
        </div>
      ) : null}
      {E.edit(nameLabel(hasBrand), v.name, "text", undefined, { onChange: (nextValue: string) => set({ name: nextValue }), id: `${id}-name`, disabled: busy, required: !hasBrand })}
      {batchBbl !== undefined ? E.edit("Batch size bbl", batchBbl, "number", undefined, { ...BATCH_BBL_BOUNDS, onChange: onBatchBblChange, onBlur: onBatchBblBlur, id: `${id}-batch`, disabled: busy }) : null}
      {E.edit("Note · optional", v.note, "text", undefined, { onChange: (nextValue: string) => set({ note: nextValue }), id: `${id}-note`, disabled: busy })}
      {bases.length ? E.pick("Starts from · optional", v.baseId || NONE, [{ value: NONE, label: "No base recipe" }, ...bases], {
        onChange: (x) => set({ baseId: x === NONE ? "" : x }), disabled: busy,
        help: "For a beer split from another recipe's batch. It has no brew day of its own, so list only what goes in after the split.",
      }) : null}
    </>
  );
}

/** "+ Add" beside a recipe's Brand pick: opens the New brand sheet. A quiet (ghost) button at the field's height, so it
 *  lines up with the select and does not compete with the page's own save. */
export function AddBrandButton({ onClick, disabled = false, className }: { onClick: () => void; disabled?: boolean; className?: string }) {
  return <Button type="button" variant="ghost" onClick={onClick} disabled={disabled} aria-label="New brand" className={cn("w-fit", className)}><Icon icon={PlusSignIcon} />Add</Button>;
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
        help: "An informal name, such as a series number, shown after the brand's name.",
      })}
      {abv ? <p className="text-muted-foreground text-sm">The brand takes this recipe’s predicted ABV, {abv}. Add the rest in Catalog.</p> : null}
      <CommandFormMessage error={error} />
      <CommandFormFooter>
        {E.submit("Create brand", { type: "button", submitting: busy, reason: values.name.trim() ? undefined : "Enter a name.", onClick: onSave })}
      </CommandFormFooter>
    </div>
  );
}

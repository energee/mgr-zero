// app/(app)/batches/new-batch-form.tsx — CommandForm for schedule_batch:
// date and planned barrels commit the slot; brand and recipe version are
// both optional statements of intent (identity is required at packaging,
// not here). Schedule batch names what it still needs (scheduleBatchReason).
// The date starts on the brewery's today. Picking a recipe fills in its brand
// while none is chosen (#1508), and planned barrels follow its saved batch size
// until the brewer types an amount. `recipeVersionId` (the Recipe page's
// Schedule batch link, #1581) opens the sheet on mount with that version and
// its brand chosen. Today's ?new=1 link opens a blank form. Closing or saving
// either drops the link from the URL, so a reload does not reopen the form.
"use client";

import { nameWithAlias } from "@/lib/mgr/labels";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { E } from "@/components/mgr/e";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { ScheduleBatchView } from "@/components/mgr/views/schedule-batch";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { brandAfterRecipePick, scheduleBatchReason } from "@/lib/mgr/schedule-batch-view";
type Brand = { id: string; name: string; alias?: string | null };
type RecipeVersion = { id: string; label: string; brandId?: string | null; batchBbl?: number | null };

export function NewBatchForm({ brands, recipeVersions, today, brandsHref, recipeVersionId: linkedVersionId = "", openFromLink = false }: { brands: Brand[]; recipeVersions: RecipeVersion[]; today?: string; brandsHref: string | null; recipeVersionId?: string; openFromLink?: boolean }) {
  const router = useRouter();
  const linkedBrandId = brandAfterRecipePick("", recipeVersions.find(version => version.id === linkedVersionId)?.brandId);
  const [intendedBrandId, setIntendedBrandId] = useState(linkedBrandId);
  const [recipeVersionId, setRecipeVersionId] = useState(linkedVersionId);
  const [plannedOn, setPlannedOn] = useState(today ?? "");
  // null means the brewer has not typed: follow the selected recipe, including one with no batch size.
  const [typedPlannedBbl, setPlannedBbl] = useState<string | null>(null);
  const recipe = recipeVersions.find(version => version.id === recipeVersionId);
  const plannedBbl = typedPlannedBbl ?? (recipe?.batchBbl == null ? "" : String(recipe.batchBbl));
  const [note, setNote] = useState("");
  const dropLink = () => { if (linkedVersionId || openFromLink) router.replace("/batches", { scroll: false }); };
  const form = useCommandForm("schedule_batch", {
    defaultOpen: Boolean(linkedVersionId) || openFromLink,
    build: () => ({
      intendedBrandId: intendedBrandId || undefined, recipeVersionId: recipeVersionId || undefined,
      plannedOn, plannedBbl: Number(plannedBbl), note: note || undefined,
    }),
    reset: () => { setIntendedBrandId(linkedBrandId); setRecipeVersionId(linkedVersionId); setPlannedOn(today ?? ""); setPlannedBbl(null); setNote(""); },
    onSuccess: dropLink,
  });
  const reason = scheduleBatchReason({ date: plannedOn, plannedBbl });
  const model = {
    recipeId: recipeVersionId,
    recipe: recipe?.label ?? "Not decided",
    recipeOptions: recipeVersions,
    brandId: intendedBrandId,
    brand: brands.find(({ id }) => id === intendedBrandId)?.name ?? "Not decided",
    brandOptions: brands.map((b) => ({ id: b.id, label: nameWithAlias(b) })),
    plannedBbl,
    date: plannedOn,
    today,
    note,
    recipesHref: "/recipes",
    brandsHref,
  };
  const controls = {
    recipeId: (id: string) => {
      setRecipeVersionId(id);
      setIntendedBrandId(brandAfterRecipePick(intendedBrandId, recipeVersions.find(version => version.id === id)?.brandId));
    },
    brandId: setIntendedBrandId,
    plannedBbl: setPlannedBbl,
    date: setPlannedOn,
    note: setNote,
  };
  return (
    <CommandForm open={form.open} onOpenChange={open => { form.setOpen(open); if (!open) dropLink(); }} title="New batch" trigger={<Button size="sm">New batch</Button>}>
      <form onSubmit={event => { if (reason) { event.preventDefault(); return; } void form.submit(event); }} className="flex flex-col gap-4">
        <ScheduleBatchView
          model={model}
          controls={controls}
          messages={<CommandFormMessage error={form.error} />}
          footer={
            <CommandFormFooter>{E.submit("Schedule batch", { submitting: form.submitting, reason })}</CommandFormFooter>
          }
        />
      </form>
    </CommandForm>
  );
}

// app/(app)/batches/[id]/batch-recipe.tsx — binds the shared BatchRecipePick to
// set_batch_recipe on a planned batch or one that started from a transfer: a pick saves the
// picked recipe's latest version on its own, as the brand pick does.
"use client";
import { toast } from "sonner";
import { BatchRecipePick } from "@/components/mgr/views/plan-actions";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function BatchRecipe({ batchId, recipeId, options }: { batchId: string; recipeId: string; options: { value: string; label: string; versionId: string }[] }) {
  const { busy, error, run } = useCommandAction();
  return <BatchRecipePick recipeId={recipeId} busy={busy} error={error} options={options}
    // A pick of the recipe the batch already has would save nothing.
    onChange={next => { const picked = options.find(option => option.value === next); if (picked && next !== recipeId) void run("set_batch_recipe", { batchId, recipeVersionId: picked.versionId }, () => toast.success("Recipe saved")); }} />;
}

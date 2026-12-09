// app/(app)/batches/[id]/batch-brand.tsx — binds the shared BatchBrandPick to
// set_batch_brand: a pick saves on its own, as the recipe page's brand does.
"use client";
import { toast } from "sonner";
import { BatchBrandPick } from "@/components/mgr/views/plan-actions";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { nameWithAlias } from "@/lib/mgr/labels";

export function BatchBrand({ batchId, brandId, brands }: { batchId: string; brandId: string; brands: { id: string; name: string; alias?: string | null }[] }) {
  const { busy, error, run } = useCommandAction();
  return <BatchBrandPick brandId={brandId} busy={busy} error={error}
    options={brands.map(brand => ({ value: brand.id, label: nameWithAlias(brand) }))}
    // A pick of the brand the batch already has would save nothing.
    onChange={next => { if (next !== brandId) void run("set_batch_brand", { batchId, brandId: next }, () => toast.success("Brand saved")); }} />;
}

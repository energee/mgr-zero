// app/(app)/cellar/occupancy-actions.tsx — the cellar verbs for one open
// occupancy (Reading, Transfer, Addition, Complete batch), mounted on Vessel
// detail and a recorded batch's page so neither sends the brewer back to
// Cellar to pick the tank again (#1508). Each sheet opens on this occupancy;
// the cellar map mounts the same forms with no tank chosen.
import { E } from "@/components/mgr/e";
import { runPageQuery } from "@/lib/mgr/page-query";
import { breweryToday, canRun, type Ctx } from "@/lib/commands/registry";
import type { AdditionLot, AdditionMaterial } from "@/lib/mgr/cellar-addition-view";
import { plannedBatchChoices, type CellarTransferViewModel, type TransferOccupancy, type TransferVessel } from "@/lib/mgr/cellar-transfer-view";
import { CellarTransferForm } from "./cellar-transfer-form";
import { CellarAdditionForm } from "./cellar-addition-form";
import { BatchCompletionForm } from "./batch-completion-form";

/** The Addition sheet's choices: the five material fields it reads (not the whole row), and lots grouped by material. */
export function additionChoices(materials: AdditionMaterial[], lots: (AdditionLot & { material_id: string })[]) {
  const lotsByMaterial: Record<string, AdditionLot[]> = {};
  for (const lot of lots) (lotsByMaterial[lot.material_id] ??= []).push(lot);
  return { materials: materials.map(({ id, name, category, base_uom, lot_tracked }) => ({ id, name, category, base_uom, lot_tracked })), lotsByMaterial };
}

/** `readingHref` draws Reading, outline beside the batch page's own primary; Vessel detail leaves it out because its view already has one. */
export async function OccupancyActions({ ctx, occupancyId, batch, readingHref, separateCompletion = false }: {
  ctx: Ctx; occupancyId: string; batch: { id: string; label: string }; readingHref?: string; separateCompletion?: boolean;
}) {
  const [occupancies, vessels, materials, lots, planned, brands, recipes, today] = await Promise.all([
    runPageQuery("list_occupancies", {}, ctx), runPageQuery("list_vessels", {}, ctx),
    runPageQuery("list_materials", {}, ctx), runPageQuery("list_material_lots", {}, ctx),
    runPageQuery("list_batches", { open: false }, ctx), runPageQuery("list_brands", {}, ctx),
    runPageQuery("list_recipes", {}, ctx), breweryToday(ctx),
  ]) as [TransferOccupancy[], TransferVessel[], AdditionMaterial[], (AdditionLot & { material_id: string })[], Parameters<typeof plannedBatchChoices>[0], CellarTransferViewModel["brands"], CellarTransferViewModel["recipes"], string];
  const choices = additionChoices(materials, lots);
  const completion = <BatchCompletionForm batches={[batch]} />;
  return <>
    <div className="flex flex-wrap gap-2">
      {readingHref && E.btn("Reading", "g", readingHref)}
      <CellarTransferForm occupancies={occupancies} vessels={vessels} plannedBatches={plannedBatchChoices(planned)} brands={brands} recipes={recipes} today={today} addVesselHref={canRun(ctx, "upsert_vessel") ? "/cellar/vessels/new" : null} fromId={occupancyId} />
      <CellarAdditionForm occupancies={occupancies} materials={choices.materials} lotsByMaterial={choices.lotsByMaterial} today={today} occupancyId={occupancyId} />
      {!separateCompletion && completion}
    </div>
    {separateCompletion && <section className="mt-5 flex flex-col items-start gap-3 border-t pt-5" aria-label="Batch completion">
      {E.ttl("Batch completion")}
      {E.nav(batch.label, "Review the batch before completing it.", "", undefined, `/batches/${batch.id}`)}
      {completion}
    </section>}
  </>;
}

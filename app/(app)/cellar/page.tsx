// app/(app)/cellar/page.tsx — Beer › Cellar: tanks with beer in them right
// now (list_occupancies), each opening its reading log; latest readings
// come embedded in list_batches({ readings: true, open: true }), one read for
// every tank (every open occupancy belongs to a brewed, uncompleted batch); Transfer is
// cellar-transfer-form.tsx → record_cellar_transfer, which may start one of
// the unstarted plans from list_batches({ open: false }), or split_batch, which
// starts a new batch of one of list_brands, naming the recipe it takes from
// list_recipes (splitRecipe); Addition is
// cellar-addition-form.tsx → record_batch_addition. The Tiles / Rows choice
// comes from the cellar_layout cookie that CellarLayout writes.
import { cookies } from "next/headers";
import { CellarMapView } from "@/components/mgr/views/cellar-map";
import { CELLAR_LAYOUT_COOKIE, cellarReadings, toCellarMapViewProps, type OrderedVessel } from "@/lib/mgr/cellar-map-view";
import type { VesselReading } from "@/lib/mgr/vessel-detail-view";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { canRun } from "@/lib/commands/registry";
import { breweryDate } from "@/lib/date-format";
import "@/lib/commands/all";
import { CellarTransferForm } from "./cellar-transfer-form";
import { plannedBatchChoices, type CellarTransferViewModel, type TransferOccupancy } from "@/lib/mgr/cellar-transfer-view";
import { CellarAdditionForm } from "./cellar-addition-form";
import type { AdditionLot, AdditionMaterial } from "@/lib/mgr/cellar-addition-view";
import { BatchCompletionForm } from "./batch-completion-form";
import { additionChoices } from "./occupancy-actions";
import { navTitle } from "@/lib/mgr/nav";
import { batchLabel } from "@/lib/mgr/doc-no";
import type { TodayItem } from "@/lib/commands/today";

export const metadata = { title: navTitle("/cellar") };

type Occupancy = TransferOccupancy & { batch_id: string; started_at: string };
type Vessel = OrderedVessel & { capacity_bbl: number };
type Batch = {
  id: string; batch_no: number | null; brand_name: string | null;
  active_occupancies: { id: string; latest_reading?: VesselReading | null }[];
};

export default async function CellarPage() {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const [occupancies, vessels, batches, materials, lots, planned, brands, recipes, todayItems] = (await Promise.all([
    runCommand("list_occupancies", {}, ctx), runCommand("list_vessels", {}, ctx), runCommand("list_batches", { readings: true, open: true }, ctx), runCommand("list_materials", {}, ctx),
    runCommand("list_material_lots", {}, ctx), runCommand("list_batches", { open: false }, ctx), runCommand("list_brands", {}, ctx),
    runCommand("list_recipes", {}, ctx), runCommand("get_today", { readingsOnly: true }, ctx),
  ])) as [Occupancy[], Vessel[], Batch[], AdditionMaterial[], (AdditionLot & { material_id: string })[], Parameters<typeof plannedBatchChoices>[0], CellarTransferViewModel["brands"], CellarTransferViewModel["recipes"], TodayItem[]];
  const { materials: additionMaterials, lotsByMaterial } = additionChoices(materials, lots);
  const completionCandidates = batches.map((batch) => ({ id: batch.id, label: batchLabel(batch.batch_no, batch.brand_name) }));

  const readings = cellarReadings(batches);
  const model = toCellarMapViewProps(vessels, occupancies, readings, Object.fromEntries(vessels.map(vessel => [vessel.id, `/cellar/vessels/${vessel.id}`])), occupancyId => `/cellar/${occupancyId}/reading?from=/cellar`, brewery.timeZone, new Date(), todayItems);
  model.backHref = "/beer"; model.addHref = canRun(ctx, "upsert_vessel") ? "/cellar/vessels/new" : null; model.brewHref = "/batches";
  model.layout = (await cookies()).get(CELLAR_LAYOUT_COOKIE)?.value === "Rows" ? "Rows" : "Tiles";
  return <CellarMapView model={model} transfer={<CellarTransferForm occupancies={occupancies} vessels={vessels} plannedBatches={plannedBatchChoices(planned)} brands={brands} recipes={recipes} today={breweryDate(brewery.timeZone)} addVesselHref={model.addHref} disabled={model.actionsOff} />} addition={<CellarAdditionForm occupancies={occupancies} materials={additionMaterials} lotsByMaterial={lotsByMaterial} today={breweryDate(brewery.timeZone)} disabled={model.actionsOff} />} complete={<BatchCompletionForm batches={completionCandidates} />} />;
}

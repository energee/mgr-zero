import { isUuid } from "@/lib/uuid";
// app/(app)/batches/[id]/page.tsx — one batch. A planned batch (not brewed,
// not cancelled) has two tabs, switched by `?tab=` links (openBrewTab picks the
// default: Brew day once Prep pulls are saved, else Prep). PlannedBatchForms draws
// both and keeps what was typed on each. Prep (PrepForm →
// BrewPrepView) saves the pull list; Brew day (BrewTimelineView) starts each
// ingredient from its saved pull (already confirmed), else plan, and adds the
// planned water additions as rows; vessel and date sit in Knockout. Both tabs
// list what happens after knockout, totalled for the planned barrels.
// A recorded batch (history, Correct turn, Add brew turn; once completed, its
// completion day, packaged volume and write-off) and a cancelled one keep BrewDayView; a
// batch started from a transfer names the batch it came from there; the
// timeline does not model corrections or turns. Every state is titled with the
// batch number and brand (batchLabel), as the vessel page names the batch.
// Admin and Brewer can pick its brand (BatchBrand → set_batch_brand) under the
// planned line, or first on a recorded batch: any brand until the batch is
// packaged or completed, then only an empty brand, as its packaged brand (batchBrandOptions).
// Under it a planned batch names its recipe on both tabs, which Admin and Brewer
// can pick (BatchRecipe → set_batch_recipe, batchRecipeOptions).
// A batch started from a transfer has no brew record, so the page names its
// recipe (and the base recipe it starts from, from list_recipes) and draws its
// Cellar plan, totalled for the barrels transferred in; until it is completed
// Admin and Brewer can pick its recipe the same way.
// Its reading log (ReadingHistory, every tank it was in) sits under a recorded batch, each reading with Correct:
// a completed batch is in no tank, so this is where its gravity is fixed.
// Its transfers (BatchTransfers, between its tanks and to or from other batches) and its
// additions after knockout (BatchAdditions, every tank it was in) sit above that log.
// Late packaging sits under a recorded batch: its released tanks awaiting counts
// and the losses found packages can reduce. With no tank left to hold it, or
// split over several (each linked to its own page), Complete batch sits among
// the page's actions.
// get_brew_day is the read; only open vessels not already occupied make
// sense to offer, but record_brew_day itself is the one place that refuses
// an overlap, so every active vessel is offered here (list_vessels hides
// retired ones, and the database refuses beer into them), each one holding
// beer marked with the batch in it (list_occupancies). The browser tab names
// the batch (batchLabel), not the Batches section.
import { cache, Fragment } from "react";
import { notFound } from "next/navigation";
import { batchBrandOptions, batchRecipeOptions, brewedAsPlanned, brewPlanActuals, currentBrewRecords, planRecipe, type BatchLossHistory, type BatchPackagingRun, type BrewPlan, type BrewMaterialSource, type BrewPull, type BrewRecordView } from "@/lib/mgr/brew-day-view";
import { brewIngredients, brewTargets, cellarPlanRows, openBrewTab, waterAdditionRows } from "@/lib/mgr/brew-prep-view";
import { getActiveBrewery } from "@/lib/brewery";
import { E } from "@/components/mgr/e";
import { formatDate } from "@/lib/date-format";
import { andList } from "@/lib/mgr/submit-reason";
import { bblExact } from "@/lib/volume";
import { buildContext } from "@/lib/commands/context";
import { breweryToday, canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { orNotFound } from "@/lib/mgr/not-found";
import { batchLabel } from "@/lib/mgr/doc-no";
import { ChangePlan } from "../../plan-actions";
import { KeptEntries } from "@/components/mgr/kept-entries";
import { PlannedBatchForms } from "./planned-batch-forms";
import { BatchBrand } from "./batch-brand";
import { BatchRecipe } from "./batch-recipe";
import { RecordBrewDayForm } from "./record-brew-day-form";
import { BatchCompletionForm } from "@/app/(app)/cellar/batch-completion-form";
import { OccupancyActions } from "@/app/(app)/cellar/occupancy-actions";
import { occupancyIdentity } from "@/lib/mgr/cellar-transfer-view";
import { batchPhase } from "@/lib/mgr/production-workflow";
import { BatchTransfers } from "@/components/mgr/views/batch-transfers";
import { BatchAdditions } from "@/components/mgr/views/batch-additions";
import { ReadingHistory } from "@/components/mgr/views/reading-history";
import { readingRows } from "@/app/(app)/cellar/reading-rows";
import type { BatchAddition } from "@/lib/mgr/cellar-addition-view";
import type { BatchTransfer } from "@/lib/mgr/cellar-transfer-view";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import type { LoggedReading } from "@/lib/mgr/vessel-detail-view";
import { LatePackaging } from "../../packaging/late-packaging";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { batch } = await getBatchPageData(id);
  return { title: batchLabel(batch.batch_no, batch.brand_name) };
}

type Batch = {
  id: string; batch_no: number | null; intended_brand_id: string | null; brand_name: string | null; recipe_version_id: string | null;
  planned_on: string; planned_bbl: number; brewed_on: string | null; closed_at: string | null; cancelled_at: string | null; note: string | null;
};
type Occupancy = { id: string; vessel_id: string; initial_bbl: number; started_at: string; vessel_name: string };
type StartedFrom = { batch_id: string; batch_no: number | null; brand_name: string | null; bbl: number };
type Brand = { id: string; name: string; alias: string | null };
type Recipe = { id: string; title: string; latest_version_id: string | null; base_recipe_id: string | null };
type Vessel = { id: string; name: string; kind: string; capacity_bbl: number };
type TankOccupancy = { occupancy_id: string; vessel_id: string; vessel_name: string | null; batch_id: string; batch_no: number | null; brand_name: string | null; bbl: number };
type Plan = { batch: { planned_vessel_id: string | null }; plan: BrewPlan; sources: BrewMaterialSource[]; pulls: BrewPull[] };

const getBatchPageData = cache(async function getBatchPageData(id: string) {
  if (!isUuid(id)) notFound();
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  // Confirm the batch exists before its dependent RPCs can fail independently.
  const day = await orNotFound(runCommand("get_brew_day", { batchId: id }, ctx, "this batch")) as {
    batch: Batch; occupancy: Occupancy | null; startedFrom: StartedFrom | null; writeOffBbl: number | null;
    packagedBbl: number | null; packagingBrandIds: string[]; lossHistory: BatchLossHistory | null;
  };
  return { brewery, ctx, ...day };
});

export default async function BatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ id }, { tab }] = await Promise.all([params, searchParams]);
  const { brewery, ctx, batch, occupancy, startedFrom, writeOffBbl, packagedBbl, packagingBrandIds, lossHistory } = await getBatchPageData(id);
  const phase = batchPhase(batch, Boolean(occupancy));
  const recorded = phase === "active" || phase === "completed";
  // set_batch_brand refuses a cancelled batch, so it offers no pick; batchBrandOptions narrows the rest.
  const brandable = !batch.cancelled_at && canRun(ctx, "set_batch_brand");
  const [activeVessels, occupancies, today, plan, history, brands, recipes, packagingRuns, readings, additions, transfers, gravityUnit] = (await Promise.all([
    runCommand("list_vessels", {}, ctx),
    runCommand("list_occupancies", {}, ctx),
    breweryToday(ctx),
    runCommand("get_brew_day_plan", { batchId: id }, ctx),
    runCommand("get_brew_record", { batchId: id }, ctx),
    brandable ? runCommand("list_brands", {}, ctx) : null,
    startedFrom || (phase === "planned" && canRun(ctx, "set_batch_recipe")) ? runCommand("list_recipes", {}, ctx) : null,
    recorded ? runCommand("list_batch_packaging_runs", { batchId: id, includeCancelled: false }, ctx) : [],
    recorded ? runCommand("list_fermentation_readings", { batchId: id, voided: true }, ctx) : [],
    recorded ? runCommand("list_batch_additions", { batchId: id }, ctx) : [],
    recorded ? runCommand("list_batch_transfers", { batchId: id }, ctx) : [],
    runCommand("get_gravity_unit", {}, ctx),
  ])) as [Vessel[], TankOccupancy[], string, Plan, { records: BrewRecordView[] }, Brand[] | null, Recipe[] | null, BatchPackagingRun[], LoggedReading[], BatchAddition[], BatchTransfer[], { effective: GravityUnit }];
  const vessels = activeVessels.map(vessel => {
    const held = occupancies.find(occupancy => occupancy.vessel_id === vessel.id);
    return held ? { ...vessel, holding: occupancyIdentity(held) } : vessel;
  });
  const brandOptions = brands && batchBrandOptions(batch, packagingBrandIds, brands);
  const brand = brandOptions && <BatchBrand batchId={batch.id} brandId={batch.intended_brand_id ?? ""} brands={brandOptions} />;
  // plan.version is the batch's recipe version; the pick is offered where set_batch_recipe would take it.
  const batchRecipe = recipes?.find(recipe => recipe.id === plan.plan.version?.recipe_id);
  const recipeOptions = recipes && canRun(ctx, "set_batch_recipe") ? batchRecipeOptions(batch, startedFrom, recipes) : null;
  const recipePick = recipeOptions && <BatchRecipe batchId={batch.id} recipeId={batchRecipe?.id ?? ""}
    // The batch's own recipe reads with its version, which the printed pull list needs too.
    options={recipeOptions.map(option => option.value === batchRecipe?.id ? { ...option, label: planRecipe(plan.plan) ?? option.label } : option)} />;

  const plannedBbl = Number(batch.planned_bbl), planned = plannedBbl + " bbl · " + formatDate(batch.planned_on);
  const title = batchLabel(batch.batch_no, batch.brand_name);
  if (phase === "planned") {
    // A planned tank retired since Prep is not in list_vessels: start with none chosen rather than a hidden id save_batch_pulls refuses.
    const plannedVessel = vessels.find(vessel => vessel.id === plan.batch.planned_vessel_id)?.id ?? "";
    const tabHrefs = { Prep: `/batches/${batch.id}?tab=prep`, "Brew day": `/batches/${batch.id}?tab=brew-day` };
    const shared = { title, backHref: "/batches", overdue: batch.planned_on < today, ingredients: brewIngredients(plan.plan, plan.pulls, plan.sources, plannedBbl), sources: plan.sources, vesselId: plannedVessel, vessels, planned, note: batch.note ?? undefined, later: cellarPlanRows(plan.plan, plannedBbl) };
    const planActions = <ChangePlan kind="batch" id={batch.id} plannedOn={batch.planned_on} plannedBbl={plannedBbl} />;
    // Prep lists water additions without sources; Brew day confirms their stock use.
    const water = waterAdditionRows(plan.plan, plan.sources, plannedBbl);
    const version = plan.plan.version;
    const unscaledWater = !version?.batch_bbl && Boolean(plan.plan.waterAdditions?.length || version?.mash_water_gal || version?.sparge_water_gal || version?.pre_boil_bbl);
    const identity = <>{brand}{recipePick}</>;
    // One component for both tabs: a tab switch then keeps what was typed on each.
    return <KeptEntries form="brew-day" recordId={batch.id}><PlannedBatchForms tab={openBrewTab(tab, plan.pulls.length > 0)} batchId={batch.id} tabHrefs={tabHrefs} planActions={planActions} brand={identity} prep={{ ...shared, waterAdditions: water.planned, unscaledWater }} brewDay={{
      ...shared, ingredients: [...shared.ingredients, ...water.rows], targets: brewTargets(plan.plan, plannedBbl), waterAdditions: water.reminders, unscaledWater, process: {}, initialBbl: String(plannedBbl), brewedOn: today, today,
      startingGravity: { text: "", unit: gravityUnit.effective },
    }} /></KeptEntries>;
  }
  // A batch split over several tanks: name them all and let the brewer open one, never default to the oldest.
  const tanks = occupancies.filter(tank => tank.batch_id === batch.id);
  const split = tanks.length > 1;
  const tankHref = occupancy ? `/cellar/vessels/${occupancy.vessel_id}` : undefined;
  const confirmedBbl = Number(currentBrewRecords(history.records).reduce((sum, record) => sum + record.initial_bbl, 0).toFixed(8));
  // A batch started from a transfer has no knockout: its volume is the barrels transferred in.
  const initialBbl = history.records.length ? String(confirmedBbl) : startedFrom ? String(startedFrom.bbl) : occupancy ? String(Number(occupancy.initial_bbl)) : recorded ? "" : String(plannedBbl);
  const brewedOn = batch.brewed_on ?? (recorded ? "" : today);
  const model = {
    plan: plan.plan, sources: plan.sources, records: history.records, actuals: brewPlanActuals(plan.plan, plannedBbl, plan.sources), process: {}, confirmEmpty: false,
    title, backHref: "/batches",
    // Brewed as planned, the Planned line would only repeat Knockout and Brewed on.
    planned: recorded && brewedAsPlanned({ bbl: plannedBbl, on: batch.planned_on }, { bbl: initialBbl, on: brewedOn }) ? undefined : planned, note: batch.note ?? undefined,
    today, plannedBbl, recorded, cancelled: !!batch.cancelled_at, vesselId: occupancy?.vessel_id ?? "", vesselName: split ? andList(tanks.map(tank => tank.vessel_name ?? "Tank")) : occupancy?.vessel_name,
    vesselHref: split ? "/cellar" : tankHref, vesselBbl: tanks.length === 1 ? tanks[0].bbl : undefined, vessels,
    initialBbl, brewedOn,
    lossHistory: lossHistory ?? undefined,
    packagingRuns: packagingRuns.map(({ id, run_no, planned_on, started_at, closed_at, packaging_pending, packaged_on, lot_code, formats }) => ({
      id, run_no, planned_on, started_at, closed_at, packaging_pending, packaged_on, lot_code, formats, href: `/packaging/${id}`,
    })),
    startedFrom: startedFrom ? { label: batchLabel(startedFrom.batch_no, startedFrom.brand_name), href: `/batches/${startedFrom.batch_id}`, bbl: startedFrom.bbl } : undefined,
    baseRecipe: recipes?.find(recipe => recipe.id === batchRecipe?.base_recipe_id)?.title,
    completion: batch.closed_at ? { on: formatDate(batch.closed_at, brewery.timeZone), writeOffBbl, packagedBbl } : undefined,
  };
  // A recorded batch still in a tank gets that tank's cellar verbs, so its page is not a dead end (#1508);
  // an open one with no tank left can still be completed. One in several tanks links to each, where the same verbs are.
  const completable = phase === "active" && (split || !occupancy) && canRun(ctx, "complete_batch");
  // The brand pick comes first: it is the batch's identity, then the recipe pick, then the tank's cellar verbs.
  const actions = <>{brand}{recipePick}{split && <div className="flex flex-wrap gap-2">{tanks.map(tank => <Fragment key={tank.vessel_id}>{E.btn(`${tank.vessel_name ?? "Tank"} · ${bblExact(tank.bbl, 3)}`, "g", `/cellar/vessels/${tank.vessel_id}`)}</Fragment>)}</div>}{occupancy && !split && <OccupancyActions ctx={ctx} occupancyId={occupancy.id} batch={{ id: batch.id, label: title }} readingHref={`/cellar/${occupancy.id}/reading?from=/batches/${batch.id}`} />}{completable && <BatchCompletionForm batches={[{ id: batch.id, label: title }]} />}</>;
  // The recipe in the key: a picked recipe brings a new plan, which the form's state would otherwise keep.
  return <><KeptEntries form="brew-turn" recordId={batch.id}><RecordBrewDayForm key={`${batch.id}:${history.records.length}:${batch.recipe_version_id}`} batchId={batch.id} model={model} actions={actions} /></KeptEntries><BatchTransfers batchId={batch.id} transfers={transfers} /><BatchAdditions additions={additions} />{readings.length > 0 && <ReadingHistory rows={readingRows(readings, { unit: gravityUnit.effective, timeZone: brewery.timeZone, openTanks: occupancies.map(tank => tank.occupancy_id), nameTank: true })} />}{recorded ? <LatePackaging ctx={ctx} batchId={batch.id} brands={brands} /> : null}</>;
}

// app/(app)/packaging/page.tsx — Work › Packaging: unfinished runs soonest
// first (list_packaging_runs) and a page of finished ones grouped by packaged
// day (list_packaging_history), each opening its own page to pick a tank,
// start, or close. get_packaging_tanks reads schedule choices and ready tanks together:
// each tank's Schedule link is ?schedule=<occupancy>, which opens the sheet on
// that tank, and its batch links the batch for a role that can open Batches.
// Schedule run is schedule-run-form.tsx → schedule_packaging_run, fed the
// brands, open tanks, SKUs and unfinished runs read here;
// Repack is repack-form.tsx → record_repack, a shape change unrelated to any
// one run. Only load its inputs for members who can use the form.
// Repack's parents come from list_repack_parents: each composed SKU with the
// child it breaks into, so the sheet derives the outbound leg. With none, its
// Break note links Catalog only for a user who may set a format's contents.
// LatePackaging lists released tanks still awaiting their package counts. It
// reads its own SKUs: a package switched off since may still need counting.
// Labels lists each canning date's labels from list_label_needs, read only for a
// member who may run it; Create label order is label-order-button.tsx →
// draft_label_order, on a row only for a member who may run that (toLabelRows).
import { PackagingRunsView } from "@/components/mgr/views/packaging-runs";
import { workHrefsFor } from "@/components/mgr/work-tabs";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { toPackagingRunsViewProps, toReadyToPackage, type PackagingRunSnapshot, type ReadyTank } from "@/lib/mgr/packaging-runs-view";
import type { ScheduleRunData } from "@/lib/mgr/schedule-packaging-run-view";
import { ScheduleRunForm } from "./schedule-run-form";
import { RepackForm, type RepackParent } from "./repack-form";
import { LabelOrderButton } from "./label-order-button";
import { LatePackaging } from "./late-packaging";
import type { LabelNeedRow } from "@/lib/commands/purchasing";
import { canOpen, navTitle } from "@/lib/mgr/nav";
import { breweryDate } from "@/lib/date-format";
import { numberedHistoryPage, pageNumber, pageSize, type NumberedHistoryPage, type HistoryRow } from "@/lib/mgr/history-page";

export const metadata = { title: navTitle("/packaging") };

type Run = PackagingRunSnapshot & { occupancy_id: string | null };
type Brand = { id: string; name: string };
type Occupancy = ScheduleRunData["occupancies"][number];
type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };
type Sku = ScheduleRunData["skus"][number];

export default async function PackagingPage({ searchParams }: { searchParams: Promise<{ repack?: string; schedule?: string; page?: string | string[]; limit?: string | string[] }> }) {
  const { repack, schedule, page: rawPage, limit: rawLimit } = await searchParams;
  const currentPage = pageNumber(rawPage);
  const limit = pageSize(rawLimit);
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const canRepack = canRun(ctx, "record_repack") && canRun(ctx, "list_repack_parents");
  const [runs, recent, brands, tanks, skus, locations, bins, parents, labelNeeds] = (await Promise.all([
    runCommand("list_packaging_runs", {}, ctx), runCommand("list_packaging_history", { page: currentPage, limit }, ctx),
    runCommand("list_brands", {}, ctx), runCommand("get_packaging_tanks", {}, ctx),
    runCommand("list_skus", { active: true }, ctx),
    canRepack ? runCommand("list_locations", {}, ctx) : [], canRepack ? runCommand("list_bins", {}, ctx) : [],
    canRepack ? runCommand("list_repack_parents", {}, ctx) : [],
    canRun(ctx, "list_label_needs") ? runCommand("list_label_needs", {}, ctx) : [],
  ])) as [Run[], NumberedHistoryPage<Run & HistoryRow>, Brand[], { occupancies: Occupancy[]; ready: ReadyTank[] }, Sku[], Location[], Bin[], RepackParent[], LabelNeedRow[]];
  const { occupancies, ready } = tanks;
  const page = numberedHistoryPage(recent, "/packaging", currentPage, limit);
  return <PackagingRunsView
    pending={<LatePackaging ctx={ctx} brands={brands} locations={canRepack ? locations : undefined} bins={canRepack ? bins : undefined} />}
    model={toPackagingRunsViewProps([...runs, ...page.rows], brewery.timeZone, (id) => `/packaging/${id}`, undefined, { needs: labelNeeds, canOrder: canRun(ctx, "draft_label_order") })} pagination={page.pagination}
    labelAction={(row) => <LabelOrderButton plannedOn={row.draftDate!} title={row.title} late={row.late} />}
    ready={toReadyToPackage(ready, (id) => `/packaging?schedule=${id}`, canOpen(brewery.roles, "/batches") ? (id) => `/batches/${id}` : undefined)}
    workHrefs={workHrefsFor(brewery.roles)}
    actions={<div className="flex gap-2"><ScheduleRunForm key={schedule} sourceOccupancyId={schedule} runs={runs} brands={brands} occupancies={occupancies} skus={skus} today={breweryDate(brewery.timeZone)} catalogHref={canRun(ctx, "create_sku") ? "/catalog" : null} />{canRepack ? <RepackForm autoOpen={repack === "1"} locations={locations} bins={bins} parents={parents} formatsHref={canRun(ctx, "create_composed_format") ? "/catalog" : null} /> : null}</div>}
  />;
}

// Batch reads remain at their existing authorized command boundary. Vessels are set up from Cellar.
// ?recipe=<recipe id> (the Recipe page's Schedule batch, #1581) opens New batch
// on that recipe as last saved. ?new=1 opens a blank New batch form.
// Admin also gets Release for ordering on each batch a portal release
// can draw on (list_release_batches, with all their list_releases rows),
// with the same form Planning uses (../catalog/release-form.tsx).
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { BatchesView } from "@/components/mgr/views/batches";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { canRun } from "@/lib/commands/registry";
import { toBatchesViewProps, batchesFromQuery, type BatchListRow } from "@/lib/mgr/batches-view";
import { workHrefsFor } from "@/components/mgr/work-tabs";
import "@/lib/commands/all";
import { NewBatchForm } from "./new-batch-form";
import { navTitle } from "@/lib/mgr/nav";
import { breweryDate } from "@/lib/date-format";
import { batchReleaseForms, releaseDefaultsOf, type ReleaseBatchRow, type ReleaseRow } from "@/lib/mgr/release-view";
import { ReleaseForm } from "../catalog/release-form";
import { numberedHistoryPage, pageNumber, pageSize, type NumberedHistoryPage, type HistoryRow } from "@/lib/mgr/history-page";

export const metadata = { title: navTitle("/batches") };

type Brand = { id: string; name: string };
type Recipe = { id: string; title: string; description: string | null; brand_id: string | null; latest_version_id: string | null; batch_bbl: number | null };

export default async function BatchesPage({ searchParams }: { searchParams: Promise<{ new?: string; recipe?: string; completedPage?: string | string[]; cancelledPage?: string | string[]; completedLimit?: string | string[]; cancelledLimit?: string | string[] }> }) {
  const [params, brewery] = await Promise.all([searchParams, getActiveBrewery()]);
  const { recipe: linkedRecipe } = params;
  const completedPageNumber = pageNumber(params.completedPage);
  const cancelledPageNumber = pageNumber(params.cancelledPage);
  const completedLimit = pageSize(params.completedLimit);
  const cancelledLimit = pageSize(params.cancelledLimit);
  const ctx = await buildContext(brewery.id);
  const canRelease = canRun(ctx, "release_sku");
  const [planned, active, completed, cancelled, brands, recipes, gravity, { releaseBatches, releases }, settings] = (await Promise.all([
    runCommand("list_batches", { open: false }, ctx), runCommand("list_batches", { readings: true, open: true }, ctx),
    runCommand("list_batch_history", { status: "completed", page: completedPageNumber, limit: completedLimit }, ctx),
    runCommand("list_batch_history", { status: "cancelled", page: cancelledPageNumber, limit: cancelledLimit }, ctx),
    runCommand("list_brands", {}, ctx), runCommand("list_recipes", { bases: true }, ctx),
    runCommand("get_gravity_unit", {}, ctx),
    canRelease ? (runCommand("list_release_batches", {}, ctx) as Promise<ReleaseBatchRow[]>).then(async (releaseBatches) => {
      const batchIds = [...new Set(releaseBatches.map((row) => row.batch_id))];
      const releases = batchIds.length ? await runCommand("list_releases", { batchIds }, ctx) as ReleaseRow[] : [];
      return { releaseBatches, releases };
    }) : { releaseBatches: [], releases: [] },
    canRelease ? runCommand("get_brewery", {}, ctx) : undefined,
  ])) as [BatchListRow[], BatchListRow[], NumberedHistoryPage<BatchListRow & HistoryRow>, NumberedHistoryPage<BatchListRow & HistoryRow>, Brand[], Recipe[], { effective: GravityUnit }, { releaseBatches: ReleaseBatchRow[]; releases: ReleaseRow[] }, Parameters<typeof releaseDefaultsOf>[0] | undefined];
  const completedPage = numberedHistoryPage(completed, "/batches", completedPageNumber, completedLimit, { recipe: linkedRecipe, cancelledPage: params.cancelledPage === undefined ? undefined : String(cancelledPageNumber), cancelledLimit: params.cancelledLimit === undefined ? undefined : String(cancelledLimit) }, "completedPage");
  const cancelledPage = numberedHistoryPage(cancelled, "/batches", cancelledPageNumber, cancelledLimit, { recipe: linkedRecipe, completedPage: params.completedPage === undefined ? undefined : String(completedPageNumber), completedLimit: params.completedLimit === undefined ? undefined : String(completedLimit) }, "cancelledPage");
  const recipeVersions = recipes.flatMap(recipe =>
    // The title, then the description that tells two recipes of one brand apart.
    recipe.latest_version_id ? [{ id: recipe.latest_version_id, label: recipe.description ? `${recipe.title} (${recipe.description})` : recipe.title, brandId: recipe.brand_id, batchBbl: recipe.batch_bbl }] : []);
  const today = breweryDate(brewery.timeZone);
  // A link naming no listed recipe, or one without a version, opens nothing: the page reads as plain Batches.
  const linkedVersionId = recipes.find(recipe => recipe.id === linkedRecipe)?.latest_version_id ?? undefined;
  return <BatchesView model={toBatchesViewProps(batchesFromQuery([...planned, ...active, ...completed.rows, ...cancelled.rows], { batch: id => `/batches/${id}`, reading: id => `/cellar/${id}/reading?from=/batches` }, { unit: gravity.effective, today, timeZone: brewery.timeZone },
    batchReleaseForms(releaseBatches, today, releases, settings && releaseDefaultsOf(settings))))}
    releaseAction={(release) => <ReleaseForm title={`Release for ordering · ${release.title}`} forms={[release]} />}
    completedPagination={completedPage.pagination} cancelledPagination={cancelledPage.pagination} cancelledOpen={params.cancelledPage !== undefined || params.cancelledLimit !== undefined}
    createAction={<NewBatchForm openFromLink={params.new === "1"} recipeVersionId={linkedVersionId} brands={brands} recipeVersions={recipeVersions} today={today} brandsHref={canRun(ctx, "upsert_brand") ? "/catalog" : null} />}
    workHrefs={workHrefsFor(brewery.roles)}
  />;
}

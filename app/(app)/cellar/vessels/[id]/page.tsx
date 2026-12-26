import { sentenceCase } from "@/lib/mgr/labels";
import { cache } from "react";
import { notFound } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { requirePagePermission, runPageQuery } from "@/lib/mgr/page-query";
import { canRun } from "@/lib/commands/registry";
import { VesselForm } from "@/app/(app)/batches/vessel-form";
import { VesselDetailView } from "@/components/mgr/views/vessel-detail";
import { VESSEL_TYPES, type LoggedReading } from "@/lib/mgr/vessel-detail-view";
import type { BatchAddition } from "@/lib/mgr/cellar-addition-view";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { getReadingOverdueSince } from "@/lib/mgr/vessel-reading-status";
import { batchLabel, batNo } from "@/lib/mgr/doc-no";
import { formatDateTime } from "@/lib/date-format";
import "@/lib/commands/all";
import { readingRows } from "@/app/(app)/cellar/reading-rows";
import { OccupancyActions } from "@/app/(app)/cellar/occupancy-actions";
import { navTitle } from "@/lib/mgr/nav";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { vessel } = await getVesselPageData(id);
  return { title: vessel?.name ?? navTitle("/cellar/vessels/new") };
}

type Vessel = { id: string; name: string; kind: string; capacity_bbl: number; active: boolean };
type Occupancy = { occupancy_id: string; vessel_id: string; batch_id: string; batch_no: number | null; brand_name: string | null; bbl: number };
/** The batch this one was split off from (get_brew_day's startedFrom). */
type SourceBatch = { batch_id: string; batch_no: number | null; brand_name: string | null };

const getVesselPageData = cache(async function getVesselPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  // Brewers read a vessel; adding and editing one is admin work.
  requirePagePermission(ctx, id === "new" ? "upsert_vessel" : "list_vessels", id === "new" ? "Add vessel" : "Vessel detail");
  if (id === "new") return { brewery, ctx, vessel: null };
  const vessels = await runPageQuery("list_vessels", { retired: true }, ctx) as Vessel[];
  const vessel = vessels.find(vessel => vessel.id === id);
  if (!vessel) notFound();
  return { brewery, ctx, vessel };
});

export default async function VesselPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, vessel } = await getVesselPageData(id);
  if (!vessel) return <VesselForm model={{ title: "Add vessel", backHref: "/cellar", name: "", type: "Fermenter", typeOptions: VESSEL_TYPES, capacity: "" }} />;
  const [occupancies, unit] = await Promise.all([
    runPageQuery("list_occupancies", {}, ctx), runPageQuery("get_gravity_unit", {}, ctx),
  ]) as [Occupancy[], { effective: GravityUnit }];
  const occupancy = occupancies.find(occupancy => occupancy.vessel_id === id);
  const [readings, overdueSince, additions, source]: [LoggedReading[], string | null, BatchAddition[], SourceBatch | null] = occupancy ? await Promise.all([
    runPageQuery("list_fermentation_readings", { occupancyId: occupancy.occupancy_id, voided: true }, ctx) as Promise<LoggedReading[]>,
    getReadingOverdueSince(brewery.id, occupancy.occupancy_id),
    runPageQuery("list_batch_additions", { batchId: occupancy.batch_id }, ctx) as Promise<BatchAddition[]>,
    runPageQuery("get_brew_day", { batchId: occupancy.batch_id }, ctx).then(day => (day as { startedFrom: SourceBatch | null }).startedFrom),
  ]) : [[], null, [], null];
  const model = {
    title: vessel.name, backHref: "/cellar", name: vessel.name, type: sentenceCase(vessel.kind), typeOptions: VESSEL_TYPES, capacity: String(vessel.capacity_bbl), retired: !vessel.active,
    occupancy: occupancy ? { title: `${occupancy.brand_name ?? "No brand yet"} · ${batNo(occupancy.batch_no)}`, detail: `${occupancy.bbl} / ${vessel.capacity_bbl} bbl`, href: `/batches/${occupancy.batch_id}` } : undefined,
    readingHref: occupancy ? `/cellar/${occupancy.occupancy_id}/reading` : undefined,
    readingOverdueSince: overdueSince ? formatDateTime(overdueSince, brewery.timeZone) : null,
    readings: { history: readingRows(readings, { unit: unit.effective, timeZone: brewery.timeZone, openTanks: occupancies.map(tank => tank.occupancy_id) }) },
    additions,
    startedFrom: source ? { label: batchLabel(source.batch_no, source.brand_name), href: `/batches/${source.batch_id}` } : undefined,
  };
  const actions = occupancy && <OccupancyActions ctx={ctx} occupancyId={occupancy.occupancy_id} batch={{ id: occupancy.batch_id, label: batchLabel(occupancy.batch_no, occupancy.brand_name) }} separateCompletion />;
  return canRun(ctx, "upsert_vessel") ? <VesselForm key={id} vesselId={id} model={model} actions={actions} /> : <VesselDetailView model={model} editable={false} actions={actions} />;
}

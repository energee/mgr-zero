// components/mgr/views/batches.tsx — the Batches register. Each lifecycle group
// and the vessel setup list are drawn by the shared RecordTable: a table from
// md up and an unboxed list on the phone. Adapters supply the rows and every
// destination; a fixture row has no href, so its name is an inert tap.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { RecordTable } from "@/components/mgr/views/record-table";
import type { BatchesRowView, BatchesViewModel, BatchOccupancyView, BatchVesselView } from "@/lib/mgr/batches-view";
import { WorkKindTabs } from "@/components/mgr/views/work-kind-tabs";
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";

/** Each group's date column: its header, by the row field it shows. */
const DATE_HEADS = { plannedOn: "Planned on", brewedOn: "Brewed on", completedOn: "Completed on" };

/** A brand or recipe the plan does not name, said in muted words instead of a blank. */
const orMissing = (value: string | null, missing: string) => value ?? <span key={missing} className="text-muted-foreground">{missing}</span>;

/** Where a brewed batch is: one line per open occupancy with its latest reading,
 *  Fermenting or Finished once its gravity shows a trend, and its own Reading
 *  action, or "Not in a tank". */
function Occupancies({ readings }: { readings: BatchOccupancyView[] }) {
  return readings.length ? (
    <ul className="grid gap-1">
      {readings.map(occupancy => <li key={occupancy.key} className="flex items-center justify-between gap-3">
        {/* The text wraps in its own space, so Reading always sits at the line's right end. */}
        <span className="min-w-0 flex-1 break-words"><span className="font-medium">{occupancy.vessel}</span> · {occupancy.reading}{occupancy.state && <> {E.status(occupancy.state, occupancy.state === "Finished" ? "ok" : "")}</>}</span>
        <span className="shrink-0">{E.act("Reading", "info", occupancy.href)}</span>
      </li>)}
    </ul>
  ) : <span className="text-muted-foreground">Not in a tank</span>;
}

/** One lifecycle group. A batch with readings lists its open occupancies in
 *  the vessel cell; any other batch shows the vessel names it has. A group
 *  where no batch has either draws no vessel column at all. A group with
 *  brewed batches adds ABV and Attenuation: each tank's figure so far, or a
 *  completed batch's final one. `date` is the day the group is dated by: Planned and
 *  Cancelled by their planned day, Active by its brew day, Completed by its completion
 *  day. The row itself is the link that opens the batch; an overdue plan's date is
 *  badged, the date last so it never breaks (as on Invoices). */
function GroupTable({ rows, date = "plannedOn" }: { rows: BatchesRowView[]; date?: keyof typeof DATE_HEADS }) {
  const brewed = rows.some(row => row.readings || row.abv !== undefined);
  const vesselHead = rows.some(row => row.readings) ? "Vessel and latest reading" : rows.some(row => row.vessel) ? "Vessel" : null;
  /** A completed batch's final figure, or one figure of a batch's tanks, in tank order; a tank without it is left out. */
  const figure = (row: BatchesRowView, key: "abv" | "attenuation") => row[key] ?? row.readings?.flatMap(occupancy => occupancy[key] ?? []).join(", ") ?? "";
  return <RecordTable
    headers={["Batch", "Brand", "Recipe", DATE_HEADS[date], "Planned barrels", ...(brewed ? ["ABV", "Attenuation"] : []), ...(vesselHead ? [vesselHead] : [])]}
    align={["l", "l", "l", "l", "r", ...(brewed ? ["r" as const, "r" as const] : []), ...(vesselHead ? ["l" as const] : [])]}
    rows={rows.map(row => ({
      key: row.key,
      href: row.href,
      to: "Brew day",
      cells: [
        row.batchNo,
        orMissing(row.brand, "No brand yet"),
        orMissing(row.recipe, "No recipe"),
        row.overdue ? <Fragment key="planned">{E.status("Overdue", "w")} {row.plannedOn}</Fragment> : row[date],
        row.plannedBbl,
        ...(brewed ? [figure(row, "abv"), figure(row, "attenuation")] : []),
        ...(vesselHead ? [row.readings ? <Occupancies key="vessel" readings={row.readings} /> : row.vessel] : []),
      ],
      // A missing brand or recipe sorts last rather than by its muted words;
      // readings sort by their vessels.
      sort: [
        row.batchNo,
        row.brand,
        row.recipe,
        row[date] ?? null,
        row.plannedBbl,
        // Percents sort as numbers; a batch with no figure yet sorts last.
        ...(brewed ? [parseFloat(figure(row, "abv")) || null, parseFloat(figure(row, "attenuation")) || null] : []),
        ...(vesselHead ? [row.readings ? row.readings.map(occupancy => occupancy.vessel).join(", ") || null : row.vessel] : []),
      ],
    }))}
  />;
}

/** Vessel setup: the name opens its edit page, and inactive is said in words. Names sort with their numbers
 *  counted (FV2 before FV10) until a header is chosen. */
function VesselTable({ vessels }: { vessels: BatchVesselView[] }) {
  return <RecordTable
    defaultSort={{ column: 0, desc: false }}
    headers={["Vessel", "Kind", "Capacity (bbl)", "Status"]}
    align={["l", "l", "r", "l"]}
    rows={vessels.map(vessel => ({
      key: vessel.key,
      href: vessel.href,
      to: "Vessel detail",
      cells: [vessel.name, vessel.kind, vessel.capacityBbl, vessel.active ? "Active" : "Inactive"],
    }))}
  />;
}

/** One page of a history group; a page past the last (an old or typed link) says so and links back to page 1. */
function HistoryRows({ rows = [], pagination, date }: { rows?: BatchesRowView[]; pagination?: HistoryNavigationProps; date?: keyof typeof DATE_HEADS }) {
  const first = pagination?.pages?.[0]?.href;
  return rows.length ? <GroupTable rows={rows} date={date} /> : E.blank("No batches on this page", undefined, first && E.btn("Go to page 1", "ghost", first));
}

export function BatchesView({ model, createAction, workHrefs, newVesselHref, completedPagination, cancelledPagination, cancelledOpen }: {
  model: BatchesViewModel; createAction?: ReactNode; workHrefs?: Record<string, string>;
  completedPagination?: HistoryNavigationProps; cancelledPagination?: HistoryNavigationProps; cancelledOpen?: boolean;
  /** null hides New vessel: vessels are admin-managed. */
  newVesselHref?: string | null;
}) {
  return <>
    {E.hd(model.title, createAction !== undefined ? createAction : E.btn("New batch"))}
    <WorkKindTabs chips={model.workChips} current={model.workChips[model.workChipIndex]} tabs={model.workTabs} hrefs={workHrefs} />
    {model.empty && (completedPagination?.currentPage ?? 1) === 1 && (cancelledPagination?.currentPage ?? 1) === 1 ? E.blank(model.empty) : <>
      {([["Planned", model.planned, "plannedOn"], ["Active", model.active, "brewedOn"]] as const).map(([title, rows, date]) => rows.length ? <Fragment key={title}>
        {E.ttl(title)}
        <GroupTable rows={rows} date={date} />
      </Fragment> : null)}
    </>}
    {(!!model.completed?.length || (completedPagination?.currentPage ?? 1) > 1) && <section id="completed" aria-label="Completed batches" className="grid scroll-m-20 gap-3">
      {E.ttl("Completed")}
      <HistoryRows rows={model.completed} pagination={completedPagination} date="completedOn" />
      <HistoryNavigation {...completedPagination} />
    </section>}
    {(!!model.cancelled?.length || (cancelledPagination?.currentPage ?? 1) > 1) && <details id="cancelled" open={cancelledOpen} className="scroll-m-20 rounded border p-3">
      <summary className="cursor-pointer text-sm font-medium">Cancelled ({model.cancelled?.length ?? 0})</summary>
      <div className="mt-3 grid gap-3">
        <HistoryRows rows={model.cancelled} pagination={cancelledPagination} />
        <HistoryNavigation {...cancelledPagination} />
      </div>
    </details>}
    {model.vessels !== undefined && <section aria-label="Vessel setup" className="flex min-w-0 flex-col gap-3">
      {E.ttl("Vessels")}
      <p className="text-sm text-muted-foreground">Set up the tanks and other vessels used for brewing and cellar work.</p>
      {newVesselHref !== null && <div className="self-start">{E.btn("New vessel", "g", newVesselHref)}</div>}
      {!model.vessels.length ? <p className="text-sm text-muted-foreground">No vessels yet</p> : <VesselTable vessels={model.vessels} />}
    </section>}
  </>;
}

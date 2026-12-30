// components/mgr/views/batches.tsx — the Batches register. Each lifecycle group
// is drawn by the shared RecordTable: a table from
// md up and an unboxed list on the phone. Adapters supply the rows and every
// destination; a fixture row has no href, so its name is an inert tap.
// A group with a batch a portal release can draw on adds Ordering: Release for
// ordering (live passes releaseAction, the form), Released, or Ordering closed.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { RecordTable } from "@/components/mgr/views/record-table";
import type { BatchesRowView, BatchesViewModel, BatchOccupancyView } from "@/lib/mgr/batches-view";
import type { BatchReleaseForm } from "@/lib/mgr/release-view";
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
        <span className="shrink-0">{E.act(E.verb("Reading", occupancy.vessel), "info", occupancy.href)}</span>
      </li>)}
    </ul>
  ) : <span className="text-muted-foreground">Not in a tank</span>;
}

/** The live Release for ordering form for one batch's release. */
type ReleaseAction = (release: BatchReleaseForm) => ReactNode;

/** A batch's Ordering cell: Released or Ordering closed once every package is taken,
 *  else the release form. Without `releaseAction` the button is inert, as fixtures draw it. */
function Ordering({ release, releaseAction }: { release: BatchReleaseForm; releaseAction?: ReleaseAction }) {
  if (release.released) return <span className="text-muted-foreground">{release.orderingClosed ? "Ordering closed" : "Released"}</span>;
  return releaseAction?.(release) ?? E.btn("Release for ordering", "g");
}

/** The Ordering cell's sort value; a batch with nothing to release sorts last. */
function orderingSort(release: BatchReleaseForm | undefined) {
  if (!release) return null;
  if (!release.released) return "Not released";
  return release.orderingClosed ? "Ordering closed" : "Released";
}

/** One lifecycle group. A batch with readings lists its open occupancies in
 *  the vessel cell; any other batch shows the vessel names it has. A group
 *  where no batch has either draws no vessel column at all. A group with
 *  brewed batches adds ABV and Attenuation: each tank's figure so far, or a
 *  completed batch's final one. `date` is the day the group is dated by: Planned and
 *  Cancelled by their planned day, Active by its brew day, Completed by its completion
 *  day. The row itself is the link that opens the batch; an overdue plan's date is
 *  badged, the date last so it never breaks (as on Invoices). A group with a batch
 *  that can be released for portal ordering adds Ordering: the release form, or
 *  Released or Ordering closed once every package of the batch is taken. */
function GroupTable({ title, rows, date = "plannedOn", releaseAction }: { title: string; rows: BatchesRowView[]; date?: keyof typeof DATE_HEADS; releaseAction?: ReleaseAction }) {
  const brewed = rows.some(row => row.readings || row.abv !== undefined);
  const ordering = rows.some(row => row.release);
  const vesselHead = rows.some(row => row.readings) ? "Vessel and latest reading" : rows.some(row => row.vessel) ? "Vessel" : null;
  /** A completed batch's final figure, or one figure of a batch's tanks, in tank order; a tank without it is left out. Null when there is none, so a phone card leaves its label out. */
  const figure = (row: BatchesRowView, key: "abv" | "attenuation") => (row[key] ?? row.readings?.flatMap(occupancy => occupancy[key] ?? []).join(", ")) || null;
  return <RecordTable
    sortLabel={`${title.toLowerCase()} batches`}
    headers={["Batch", "Brand", "Recipe", DATE_HEADS[date], brewed ? "Knockout barrels" : "Planned barrels", ...(brewed ? ["ABV", "Attenuation"] : []), ...(vesselHead ? [vesselHead] : []), ...(ordering ? ["Ordering"] : [])]}
    align={["l", "l", "l", "l", "r", ...(brewed ? ["r" as const, "r" as const] : []), ...(vesselHead ? ["l" as const] : []), ...(ordering ? ["l" as const] : [])]}
    rows={rows.map(row => ({
      key: row.key,
      href: row.href,
      cells: [
        row.batchNo,
        orMissing(row.brand, "No brand yet"),
        orMissing(row.recipe, "No recipe"),
        row.overdue ? <Fragment key="planned">{E.status("Overdue", "w")} {row.plannedOn}</Fragment> : row[date],
        row.barrels,
        ...(brewed ? [figure(row, "abv"), figure(row, "attenuation")] : []),
        ...(vesselHead ? [row.readings ? <Occupancies key="vessel" readings={row.readings} /> : row.vessel] : []),
        ...(ordering ? [row.release && <Ordering key="ordering" release={row.release} releaseAction={releaseAction} />] : []),
      ],
      // A missing brand or recipe sorts last rather than by its muted words;
      // readings sort by their vessels.
      sort: [
        row.batchNo,
        row.brand,
        row.recipe,
        row[date] ?? null,
        row.barrels,
        // Percents sort as numbers; a batch with no figure yet sorts last.
        ...(brewed ? [parseFloat(figure(row, "abv") ?? "") || null, parseFloat(figure(row, "attenuation") ?? "") || null] : []),
        ...(vesselHead ? [row.readings ? row.readings.map(occupancy => occupancy.vessel).join(", ") || null : row.vessel] : []),
        ...(ordering ? [orderingSort(row.release)] : []),
      ],
    }))}
  />;
}

/** One page of a history group; a page past the last (an old or typed link) says so and links back to page 1. */
function HistoryRows({ title, rows = [], pagination, date }: { title: string; rows?: BatchesRowView[]; pagination?: HistoryNavigationProps; date?: keyof typeof DATE_HEADS }) {
  const first = pagination?.pages?.[0]?.href;
  return rows.length ? <GroupTable title={title} rows={rows} date={date} /> : E.blank("No batches on this page", undefined, first && E.btn("Go to page 1", "ghost", first));
}

export function BatchesView({ model, createAction, workHrefs, releaseAction, completedPagination, cancelledPagination, cancelledOpen }: {
  model: BatchesViewModel; createAction?: ReactNode; workHrefs?: Record<string, string>;
  /** Absent draws an inert Release for ordering, as fixtures do. */
  releaseAction?: ReleaseAction;
  completedPagination?: HistoryNavigationProps; cancelledPagination?: HistoryNavigationProps; cancelledOpen?: boolean;
}) {
  return <>
    {E.hd(model.title, createAction !== undefined ? createAction : E.btn("New batch"))}
    <WorkKindTabs chips={model.workChips} current={model.workChips[model.workChipIndex]} hrefs={workHrefs} />
    {model.empty && (completedPagination?.currentPage ?? 1) === 1 && (cancelledPagination?.currentPage ?? 1) === 1 ? E.blank(model.empty) : <>
      {([["Planned", model.planned, "plannedOn"], ["Active", model.active, "brewedOn"]] as const).map(([title, rows, date]) => rows.length ? <Fragment key={title}>
        {E.ttl(title)}
        <GroupTable title={title} rows={rows} date={date} releaseAction={releaseAction} />
      </Fragment> : null)}
    </>}
    {(!!model.completed?.length || (completedPagination?.currentPage ?? 1) > 1) && <section id="completed" aria-label="Completed batches" className="grid scroll-m-20 gap-3">
      {E.ttl("Completed")}
      <HistoryRows title="Completed" rows={model.completed} pagination={completedPagination} date="completedOn" />
      <HistoryNavigation {...completedPagination} />
    </section>}
    {(!!model.cancelled?.length || (cancelledPagination?.currentPage ?? 1) > 1) && <details id="cancelled" open={cancelledOpen} className="scroll-m-20 rounded border p-3">
      <summary className="cursor-pointer text-sm font-medium">Cancelled ({model.cancelled?.length ?? 0})</summary>
      <div className="mt-3 grid gap-3">
        <HistoryRows title="Cancelled" rows={model.cancelled} pagination={cancelledPagination} />
        <HistoryNavigation {...cancelledPagination} />
      </div>
    </details>}
  </>;
}

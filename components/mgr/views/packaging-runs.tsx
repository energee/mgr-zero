import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { PackagingRunRowView, PackagingRunsViewModel, ReadyTankRowView } from "@/lib/mgr/packaging-runs-view";
import type { LabelRowView } from "@/lib/mgr/label-orders-view";
import { RecordTable } from "@/components/mgr/views/record-table";
import { WorkKindTabs } from "@/components/mgr/views/work-kind-tabs";
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";

/** Tanks with beer and no run planned: each row opens Schedule run on that tank; the batch opens its own page. */
function ReadyTable({ rows }: { rows: ReadyTankRowView[] }) {
  return <RecordTable
    sortLabel="tanks ready to package"
    headers={["Tank", "Brand", "Batch", "Volume", "Next action"]}
    align={["l", "l", "l", "r", "l"]}
    rows={rows.map(row => ({
      key: row.key,
      href: row.href,
      cells: [row.tank, row.brand, row.batchHref ? <Fragment key="batch">{E.link(row.batch, row.batchHref)}</Fragment> : row.batch, row.volume, <Fragment key="action">{E.act(E.verb("Schedule", row.tank), "info", row.href)}</Fragment>],
      sort: [row.tank, row.brand, row.batch, row.volume, null],
    }))}
  />;
}

function UpcomingTable({ rows }: { rows: PackagingRunRowView[] }) {
  return <RecordTable
    sortLabel="upcoming runs"
    headers={["Run", "Brand", "Planned date", "Source", "Planned quantity", "Next action"]}
    align={["l", "l", "l", "l", "r", "l"]}
    rows={rows.map(row => ({
      key: row.key,
      href: row.href,
      note: row.shortfall ? <span className="text-warning-foreground">{row.shortfall}</span> : undefined,
      cells: [
        row.runNo,
        row.brand ?? "No brand",
        <Fragment key="date">{row.date}{row.overdue ? <> {E.status("Overdue", "w")}</> : null}</Fragment>,
        row.source ?? "No source yet",
        row.quantity,
        <Fragment key="action">{E.act(E.verb(row.verb, row.runNo), row.tone, row.href)}</Fragment>,
      ],
      sort: [row.runNo, row.brand, row.date, row.source, row.quantity, null],
    }))}
  />;
}

/** How a closed run's barrels split between cans or bottles (solid) and kegs (light). */
function OutputMix({ row }: { row: PackagingRunRowView }) {
  if (row.kegPercent === undefined) return row.output;
  return <span className="inline-flex items-center gap-2">
    <span role="img" aria-label={`${100 - row.kegPercent}% cans and bottles, ${row.kegPercent}% kegs by volume`} className="flex h-2 w-20 shrink-0 overflow-hidden rounded-full bg-primary/30">
      <span className="bg-primary" style={{ width: `${100 - row.kegPercent}%` }} />
    </span>
    {row.output}
  </span>;
}

/** Barrels packaged against the plan: the track is the plan and the fill is what was packaged. With no plan to compare, the figure stands alone, muted. */
function PackagedOfPlanned({ row }: { row: PackagingRunRowView }) {
  const textClass = row.planPercent === undefined ? "text-muted-foreground" : row.belowPlan ? "font-medium text-warning-foreground" : undefined;
  return <span className="inline-flex items-center gap-2">
    {row.planPercent !== undefined && <span aria-hidden className="flex h-2 w-24 shrink-0 overflow-hidden rounded-full bg-muted">
      <span className={row.belowPlan ? "bg-warning-foreground" : "bg-primary"} style={{ width: `${row.planPercent}%` }} />
    </span>}
    <span className={textClass}>{row.packaged}</span>
  </span>;
}

const swatch = (className: string) => <span className={`mr-1 inline-block size-2 rounded-sm ${className}`} />;

/** Finished runs under a heading per packaged day. The day order is the point, so the columns do not sort. */
function RecentTable({ rows }: { rows: PackagingRunRowView[] }) {
  const packaged = rows.some(row => row.packaged !== undefined);
  return <>
    {rows.some(row => row.kegPercent !== undefined) && <p className="flex gap-4 text-xs text-muted-foreground">
      <span>{swatch("bg-primary")}Cans and bottles</span><span>{swatch("bg-primary/30")}Kegs</span>
    </p>}
    <RecordTable
      sortable={false}
      headers={["Run", "Brand", "Output", ...(packaged ? ["Packaged of planned"] : [])]}
      align={["l", "l", "l", ...(packaged ? ["l" as const] : [])]}
      rows={rows.map(row => ({
        key: row.key,
        href: row.href,
        heading: row.heading,
        cells: [
          row.runNo,
          row.brand ?? "No brand",
          row.status && row.status !== "Closed" ? <Fragment key="status">{E.status(row.status)}</Fragment> : <OutputMix key="output" row={row} />,
          ...(packaged ? [row.packaged === undefined ? undefined : <PackagedOfPlanned key="packaged" row={row} />] : []),
        ],
      }))}
    />
  </>;
}

/** One row per canning date: the date, what its labels need, and Create label order (from the page's `labelAction`) or the order's number as a link. */
function LabelRows({ rows, labelAction }: { rows: LabelRowView[]; labelAction?: (row: LabelRowView) => ReactNode }) {
  return <section aria-label="Labels" className="flex flex-col gap-1 [&_[data-slot=item-description]]:line-clamp-none">
    {E.ttl("Labels")}
    {rows.map(row => <Fragment key={row.key}>{E.row(row.title, row.detail,
      row.draftDate ? labelAction?.(row) : row.po ? E.act(row.po.text, "primary", row.po.href) : "",
      row.late ? "w" : "")}</Fragment>)}
  </section>;
}

/** `labelAction` draws Create label order for a Labels row the member may order; the page passes it as Planning passes its draft button. */
export function PackagingRunsView({ model, ready = [], actions, workHrefs, pagination, labelAction, pending }: { model: PackagingRunsViewModel; ready?: ReadyTankRowView[]; actions?: ReactNode; workHrefs?: Record<string, string>; pagination?: HistoryNavigationProps; labelAction?: (row: LabelRowView) => ReactNode; pending?: ReactNode }) {
  return <>
    {E.hd("Packaging", actions !== undefined ? actions : E.btn("Schedule run"))}
    <WorkKindTabs chips={model.workChips} current={model.workChips[4]} hrefs={workHrefs} />
    {pending}
    {model.empty && ready.length === 0 && (pagination?.currentPage ?? 1) === 1 ? E.blank(model.empty) : <>
      {ready.length > 0 && <>{E.ttl("Ready to package")}<ReadyTable rows={ready} /></>}
      {model.labels.length > 0 && <LabelRows rows={model.labels} labelAction={labelAction} />}
      {E.ttl("Upcoming")}
      {model.upcoming.length > 0 ? <UpcomingTable rows={model.upcoming} /> : E.polite("No runs scheduled.")}
      {model.recent.length > 0 && <>{E.ttl("Recent")}<RecentTable rows={model.recent} /></>}
    </>}
    <HistoryNavigation {...pagination} />
  </>;
}

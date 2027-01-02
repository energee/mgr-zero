import { breweryDate, formatDate } from "@/lib/date-format";
import { bblExact } from "@/lib/volume";
import { batNo, runNo } from "@/lib/mgr/doc-no";
import type { EmptyState } from "@/lib/mgr/empty-state";
import { WORK_CHIPS } from "@/lib/mgr/work-view";
import { packagingPhase, PENDING_RECONCILIATION } from "./production-workflow";
import { toLabelRows, type LabelRowView } from "./label-orders-view";
import type { LabelNeedRow } from "@/lib/commands/purchasing";

export type PackagingRunSnapshot = {
  id: string;
  run_no: number;
  planned_on: string;
  /** The day a closed run was packaged; null when it was cancelled or made no stock. */
  packaged_on?: string | null;
  started_at: string | null;
  closed_at: string | null;
  cancelled_at: string | null;
  brand_name: string | null;
  vessel_name: string | null;
  packaging_pending?: boolean;
  qty_planned: number;
  /** The plan, one entry per package unit, counted at each format's volume. */
  planned?: PackagedOutput[];
  /** Materials an unfinished run's plan is short of, after earlier planned runs take theirs from stock on hand and on order. */
  shortages?: { name: string; short: number; unit: string }[];
  /** What a closed run actually packaged, one entry per package unit. */
  outputs?: PackagedOutput[];
};

/** A count in one package unit. `bbl` is that count at the format's volume (for a closed run's output, the volume frozen at close); null when a format has none. */
export type PackagedOutput = { unit: "case" | "keg" | "each"; qty: number; bbl: number | null };

export type PackagingRunRowView = {
  key: string;
  runNo: string;
  brand: string | null;
  date: string;
  source: string | null;
  quantity: string;
  status?: "Closed" | "Cancelled" | "Started, then cancelled";
  overdue?: boolean;
  shortfall?: string;
  /** Set on the first Recent row of each day: the day, its closed runs and their barrels. */
  heading?: string;
  /** Actual output in words, such as "93 cases · 19 kegs". */
  output?: string;
  /** Share of the packaged barrels that went into kegs, 0 to 100. */
  kegPercent?: number;
  /** Barrels packaged, against the plan when there is one: "9.3 of 9.6 bbl" or "6 bbl". */
  packaged?: string;
  /** Packaged as a percent of plan, capped at 100 for the bar; unset with no plan to compare. */
  planPercent?: number;
  belowPlan?: boolean;
  verb?: string;
  tone?: "info" | "attention";
  href?: string;
};

export type PackagingRunsViewModel = {
  upcoming: PackagingRunRowView[];
  recent: PackagingRunRowView[];
  /** The Labels section: one row per canning date with labels to order or a label order not yet received. */
  labels: LabelRowView[];
  /** Set only when there are no runs at all. */
  empty?: EmptyState;
  workChips: string[];
};

const UNIT_WORDS = { case: ["case", "cases"], keg: ["keg", "kegs"], each: ["unit", "units"] } as const;
const UNIT_ORDER = Object.keys(UNIT_WORDS);
/** A run that packaged under this percent of its plan is drawn as a warning. */
const BELOW_PLAN_PERCENT = 90;
const tenths = (bbl: number) => bbl.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** Barrels across outputs, or undefined when any format has no volume. */
export function packagedBbl(outputs: { bbl: number | null }[]) {
  return outputs.every(output => output.bbl !== null) ? outputs.reduce((sum, output) => sum + output.bbl!, 0) : undefined;
}

/** How a packaged SKU is counted, whether on the run or in a delivery. */
export function packageUnit(format: { package_type: string | null; units_per_case: number | null } | null): PackagedOutput["unit"] {
  if (format?.package_type === "keg") return "keg";
  return format?.units_per_case ? "case" : "each";
}

export function packageQuantity(qty: number, unit: PackagedOutput["unit"]) {
  return `${qty} ${UNIT_WORDS[unit][qty === 1 ? 0 : 1]}`;
}

/** "1 case · 6 kegs": cases, then kegs, then loose units; a recorded zero is still stated. */
export function outputWords(outputs: Pick<PackagedOutput, "unit" | "qty">[]) {
  if (outputs.length === 0) return undefined;
  return [...outputs].sort((a, b) => UNIT_ORDER.indexOf(a.unit) - UNIT_ORDER.indexOf(b.unit))
    .map(output => packageQuantity(output.qty, output.unit)).join(" · ");
}

function kegPercent(outputs: PackagedOutput[]) {
  const total = packagedBbl(outputs);
  if (!total) return undefined;
  return Math.round(packagedBbl(outputs.filter(output => output.unit === "keg"))! / total * 100);
}

/** Barrels packaged against barrels planned. With nothing planned, or a volume unknown, the packaged barrels stand alone. */
function againstPlan(run: PackagingRunSnapshot): Pick<PackagingRunRowView, "packaged" | "planPercent" | "belowPlan"> {
  const packaged = packagedBbl(run.outputs ?? []);
  if (packaged === undefined || !run.outputs?.length) return {};
  const planned = packagedBbl(run.planned ?? []);
  if (!planned) return { packaged: `${tenths(packaged)} bbl` };
  const percent = Math.round(packaged / planned * 100);
  return {
    packaged: `${tenths(packaged)} of ${tenths(planned)} bbl`,
    planPercent: Math.min(percent, 100),
    belowPlan: percent < BELOW_PLAN_PERCENT,
  };
}

/** The day a finished run is listed under in Recent. */
const finishedDay = (run: PackagingRunSnapshot) => run.packaged_on ?? run.planned_on;

/** "Sep 4, 2026 · 2 runs · 14.5 bbl packaged" for one day's finished runs. */
function dayHeading(day: PackagingRunSnapshot[]) {
  const closed = day.filter(run => packagingPhase(run, Boolean(run.vessel_name)) === "closed");
  const bbl = packagedBbl(closed.flatMap(run => run.outputs ?? []));
  return [
    formatDate(finishedDay(day[0])),
    closed.length > 0 && `${closed.length} ${closed.length === 1 ? "run" : "runs"}`,
    !!bbl && `${bblExact(bbl, 1)} packaged`,
  ].filter(Boolean).join(" · ");
}

/** "1,480 Can ends short", then how many more materials are short. */
function shortfallWords(shortages: NonNullable<PackagingRunSnapshot["shortages"]>) {
  if (shortages.length === 0) return undefined;
  const [first, ...more] = shortages;
  const words = `${first.short.toLocaleString("en-US")} ${first.name} short`;
  return more.length === 0 ? words : `${words}, and ${more.length} more ${more.length === 1 ? "material" : "materials"}`;
}

function row(run: PackagingRunSnapshot, today: string, href?: string): PackagingRunRowView {
  const shortfall = shortfallWords(run.shortages ?? []);
  const common = {
    key: run.id,
    runNo: runNo(run.run_no),
    brand: run.brand_name,
    date: formatDate(run.planned_on),
    source: run.vessel_name,
    // Without a plan by unit, the bare count stands: no unit is guessed.
    quantity: outputWords(run.planned ?? []) ?? String(run.qty_planned),
    href,
  };
  const phase = packagingPhase(run, Boolean(run.vessel_name));
  // Finished runs open their record without suggesting they can be reopened.
  if (phase === "cancelled") return { ...common, status: run.started_at ? "Started, then cancelled" : "Cancelled" };
  if (phase === "closed") return {
    ...common,
    status: "Closed",
    output: outputWords(run.outputs ?? []),
    kegPercent: kegPercent(run.outputs ?? []),
    ...againstPlan(run),
  };
  if (run.packaging_pending) return { ...common, verb: PENDING_RECONCILIATION, tone: "attention" };
  const verb = shortfall ? "Resolve" : phase === "started" ? "Close" : phase === "planned" ? "Start" : "Pick source";
  return {
    ...common,
    overdue: run.planned_on < today,
    shortfall,
    verb,
    tone: shortfall || phase === "started" ? "attention" : "info",
  };
}

/** A closed or cancelled run is history; everything else is still upcoming. */
function finished(run: PackagingRunSnapshot): boolean {
  const phase = packagingPhase(run, Boolean(run.vessel_name));
  return phase === "closed" || phase === "cancelled";
}

/** `timeZone` is breweries.timezone: an open run, started or not, is overdue once the brewery's own day passes its planned date, as on Today.
 *  Label orders use the query's brewery-local `late` flag.
 *  Recent is grouped by packaged day, newest first. A page of history is in created order, so it is re-sorted here.
 *  `labels` are list_label_needs rows and whether this member may run draft_label_order. */
export function toPackagingRunsViewProps(runs: PackagingRunSnapshot[], timeZone: string, hrefFor?: (id: string) => string, at: Date = new Date(), labels: { needs: LabelNeedRow[]; canOrder: boolean } = { needs: [], canOrder: false }): PackagingRunsViewModel {
  const today = breweryDate(timeZone, at);
  const done = runs.filter(finished).sort((a, b) => finishedDay(b).localeCompare(finishedDay(a)));
  return {
    upcoming: runs.filter((run) => !finished(run)).map((run) => row(run, today, hrefFor?.(run.id))),
    recent: done.map((run, index) => ({
      ...row(run, today, hrefFor?.(run.id)),
      heading: index > 0 && finishedDay(run) === finishedDay(done[index - 1]) ? undefined : dayHeading(done.filter(other => finishedDay(other) === finishedDay(run))),
    })),
    labels: toLabelRows(labels.needs, labels.canOrder),
    empty: runs.length === 0 ? { title: "No runs planned" } : undefined,
    workChips: WORK_CHIPS,
  };
}

/** A tank from list_occupancies({ readyToPackage: true }): beer in a brite tank with no run planned from it. */
export type ReadyTank = { occupancy_id: string; batch_id: string; vessel_name: string | null; brand_name: string | null; batch_no: number | null; bbl: number };
export type ReadyTankRowView = { key: string; tank: string; brand: string; batch: string; volume: string; href?: string; batchHref?: string };

/** Ready to package rows. `hrefFor` opens Schedule run on that tank; `batchHrefFor` opens the batch,
 *  passed only for a role that can open Batches. The inventory leaves both out. */
export function toReadyToPackage(tanks: ReadyTank[], hrefFor?: (occupancyId: string) => string, batchHrefFor?: (batchId: string) => string): ReadyTankRowView[] {
  return tanks.map(tank => ({
    key: tank.occupancy_id,
    tank: tank.vessel_name ?? "Unnamed tank",
    brand: tank.brand_name ?? "No brand",
    batch: batNo(tank.batch_no),
    volume: bblExact(tank.bbl, 1),
    href: hrefFor?.(tank.occupancy_id),
    batchHref: batchHrefFor?.(tank.batch_id),
  }));
}

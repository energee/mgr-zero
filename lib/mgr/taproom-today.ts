import type { TapInterval } from "./tap-board-state";
import { breweryDate, formatDate, formatDateTime } from "@/lib/date-format";
import { plural } from "@/lib/mgr/plural";
import { bblExact } from "@/lib/volume";

export type TaproomTodayRow = { label: string; detail: string; href: string; verb: string };
type Count = { counted_on: string; created_at: string };
type Report = {
  as_of: string;
  reason: string | null;
  rows: { variance_bbl: number | null }[];
  periods: { coverage_complete: boolean; reason: string | null }[];
};

/** `timeZone` is breweries.timezone: the tap, count and variance times print in it (#442). */
export function taproomTodayRows(location: { id: string; name: string }, open: TapInterval[], counts: Count[], report: Report, timeZone: string): TaproomTodayRow[] {
  const latestTap = [...open].sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
  const latestCount = counts[0];
  let countDetail = "no saved count observed";
  if (latestCount) {
    const saved = new Date(latestCount.created_at);
    countDetail = `last saved ${formatDateTime(saved, timeZone)}`;
    if (breweryDate(timeZone, saved) !== latestCount.counted_on) {
      countDetail = `counted ${formatDate(latestCount.counted_on)} · ${countDetail}`;
    }
  }
  const values = report.rows.map((row) => row.variance_bbl);
  const variance = values.length > 0 && values.every((value) => value !== null)
    ? values.reduce<number>((sum, value) => sum + Number(value), 0)
    : null;
  const partialCoverage = variance !== null && report.periods.some((period) => !period.coverage_complete && period.reason === null);
  return [
    { label: "Tap board", detail: `${location.name} · ${plural(open.length, "keg")} on tap${latestTap ? ` · last opened ${formatDateTime(latestTap.opened_at, timeZone)}` : " · no open kegs observed"}`, href: `/taproom/board?location=${location.id}`, verb: "Open" },
    { label: "Weekly count", detail: `${location.name} · ${countDetail}`, href: `/taproom?location=${location.id}`, verb: "Count" },
    { label: "Variance · 4 weeks", detail: `${location.name} · ${variance === null ? (report.reason ?? "comparison unavailable").replaceAll("_", " ") : `${bblExact(variance, 4)} expected minus actual${partialCoverage ? " · partial POS coverage" : ""}`} · as of ${formatDateTime(report.as_of, timeZone)}`, href: `/taproom/variance?location=${location.id}&weeks=4`, verb: "Review" },
  ];
}

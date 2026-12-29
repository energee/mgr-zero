// lib/mgr/report-transactions-export.ts — the CSV of every transaction behind a
// compliance report, whose rows add up to the figures the period page prints (#2527).
import type { Report, ReportTransaction, ReportTransactions } from "@/lib/commands/compliance";
import { csvCell } from "./destination-state-export";
import { sentenceCase } from "./labels";
import { CLASS_LABEL, reportLineTitle } from "./monthly-compliance-view";

const HEADER = ["counts_on", "report_line", "class", "in_or_out", "movement", "beer", "package", "quantity", "barrels", "state", "document", "customer"];
const FORM_LINES = ["packaged", "returnedToBrewery", "countOverage", "openingStock", "countShortage"] as const;

/** A tiny rounding amount prints as -0.0000003, not -3e-7. */
const cell = (value: string | number) =>
  typeof value === "number" ? `"${value.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 8 })}"` : csvCell(value);

/** An amount under the report line, class and side it counts on. The class table's cells are a line of their own. */
type Amount = [line: string, packageClass: string, side: string, bbl: number];
const classCell = (packageClass: keyof typeof CLASS_LABEL, side: "in" | "out", bbl: number): Amount =>
  ["Class table", CLASS_LABEL[packageClass], sentenceCase(side), bbl];

/** The figures on the report that these rows make up. */
const reportAmounts = (figures: Report["figures"]): Amount[] => [
  ...FORM_LINES.map((key): Amount => [reportLineTitle(key), "", "", figures[key] ?? 0]),
  ...Object.entries(figures.removals).map(([key, bbl]): Amount => [reportLineTitle(key), "", "", bbl]),
  ...figures.lines.flatMap(({ class: packageClass, in: into, out }) => [classCell(packageClass, "in", into), classCell(packageClass, "out", out)]),
];

/** What one row adds to the report: its line, and its class's In or Out. A cellar row has no class cell. */
const rowAmounts = (row: ReportTransaction): Amount[] => [
  ...(row.line ? [[reportLineTitle(row.line), "", "", row.bbl] satisfies Amount] : []),
  ...(row.class !== "cellar" && (row.side === "in" || row.side === "out") ? [classCell(row.class, row.side, row.bbl)] : []),
];

function addUp(amounts: Amount[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [line, packageClass, side, bbl] of amounts) {
    const key = JSON.stringify([line, packageClass, side]);
    totals.set(key, (totals.get(key) ?? 0) + bbl);
  }
  return totals;
}

/** The whole file, or null when there is nothing to put in it. After the transactions come the rows that explain every
 *  difference from the page: the report prints two decimals, and a filed report keeps its figures when records change. */
export function reportTransactionsCsv({ figures, filedFigures, rows }: ReportTransactions): string | null {
  const counted = addUp(rows.flatMap(rowAmounts));
  const generated = addUp(reportAmounts(figures));
  // A report filed before a figure existed does not print it, so that figure keeps its generated value.
  const printed = addUp(reportAmounts({ ...figures, ...filedFigures }));
  const difference = (key: string, movement: string, from: Map<string, number>, to: Map<string, number>) => {
    const bbl = Number(((to.get(key) ?? 0) - (from.get(key) ?? 0)).toFixed(8));
    return bbl ? [["", ...JSON.parse(key) as string[], movement, "", "", "", bbl, "", "", ""]] : [];
  };
  const records = [
    ...rows.map(row => [
      row.countsOn, row.line ? reportLineTitle(row.line) : "Not on the report", row.class === "cellar" ? "Cellar" : CLASS_LABEL[row.class],
      sentenceCase(row.side ?? ""), sentenceCase(row.type), row.beer ?? "", row.package ?? "", row.qty ?? "", row.bbl, row.state ?? "", row.document ?? "", row.customer ?? "",
    ]),
    ...[...new Set([...counted.keys(), ...generated.keys(), ...printed.keys()])].flatMap(key => [
      ...difference(key, "Rounding on the report", counted, generated),
      ...difference(key, "Differs from the filed report", generated, printed),
    ]),
  ];
  return records.length ? [HEADER, ...records].map(record => record.map(cell).join(",")).join("\r\n") + "\r\n" : null;
}

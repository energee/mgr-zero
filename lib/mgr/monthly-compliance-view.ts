import type { Filing, FilingRecord, FormFigure, LossReview, Report, StateTransaction } from "@/lib/commands/compliance";
import { destinationStateTotals } from "./destination-state-export";
import { money } from "./money";
import { US_STATE_CODES } from "./enums";
import { sentenceCase } from "./labels";
import { bblExact, bblFixed } from "@/lib/volume";
import { formatDate } from "@/lib/date-format";
import type { EmptyState } from "./empty-state";
import { periodStatus, type PeriodStatus } from "@/lib/compliance-period";
import { batNo } from "./doc-no";
import { submitReason } from "./submit-reason";
import { booksVerb } from "./compliance-months-view";
import { complianceWarning, filingState, fullyAllocatedReason, overlappingFiling, reportFilingReason } from "./reporting-workflow";

export type MonthlyComplianceSnapshot = {
  monthLabel: string;
  timeZone: string;
  today: string;
  report: Report;
  filing?: Filing;
  filings?: FilingRecord[];
  /** Name by user id for the current team; anyone who has left is missing. */
  names?: ReadonlyMap<string, string>;
  losses: LossReview[];
  backHref?: string;
};

export type MonthlyComplianceViewModel = ComplianceFiguresViewModel & {
  title: string;
  timeZone: string;
  periodStatus: PeriodStatus;
  periodStart: string;
  backHref?: string;
  filing?: { state: "filed" | "needs_amendment"; date?: string; by?: string; note?: string };
  /** Another filing already holds days of this unfiled period, so it can never be filed. */
  alreadyCovered: boolean;
  amendments?: { id: string; oldBasis: string; newBasis: string; actor: string; at: string; reason: string; invalidPeriod: boolean; figures: ComplianceFiguresViewModel }[];
  /** The report's warnings in staff words, drawn under step 2's figures. */
  warnings: string[];
  /** Why Save filed snapshot is off, printed beside it: the blocking warnings in the same
   *  words as step 2 (#1143, #1122), or the filed snapshot that already covers the period;
   *  null when the report can be filed. */
  fileReason: string | null;
  losses: { source: LossReview; key: string; title: string; detail: string; reason?: string; allocations: { key: string; title: string; detail: string; bbl: string }[] }[];
};

export type ComplianceFiguresViewModel = {
  balances: boolean;
  stockWarnings: string[];
  lines: string[][];
  inProcess: string;
  inProcessAsOf?: string;
  packaged: string;
  formFigures: { key: string; title: string; detail: string; bbl: string }[];
  removals: { key: string; title: string; bbl: string }[];
  cellarRemovals: { key: string; title: string; bbl: string }[];
  stateRows: string[][];
  stateExport?: { periodStart: string; periodEnd: string; facts: StateTransaction[] };
  byState: { key: string; title: string; bbl: string }[];
};

const REMOVAL_LABEL: Record<string, string> = {
  taxable: "Taxpaid removals", export: "Export", vessel_supplies: "Supplies for vessels", research: "Research",
  transfer_in_bond: "Transferred in bond", destruction: "Destroyed", loss: "Losses", sample: "Samples", festival_removal: "Festival removals",
};
const FORM_FIGURES: { key: FormFigure; title: string; detail: string }[] = [
  { key: "beerProduced", title: "Beer produced", detail: "Adds each brew turn's volume, by Brewed on." },
  { key: "returnedToBrewery", title: "Returned to brewery", detail: "Adds beer returned to finished goods. Included in In." },
  { key: "countOverage", title: "Count overage", detail: "Adds adjustments that added stock. Included in In." },
  { key: "openingStock", title: "Opening stock entered", detail: "Adds opening balances. Included in In." },
  { key: "countShortage", title: "Count shortage", detail: "Adds adjustments that removed stock. Included in Out." },
];
export const CLASS_LABEL = { keg: "Kegs", can: "Cans", bottle: "Bottles" } as const;
const removalBbl = (key: string, value: number) => key === "loss" ? bblExact(value, 8) : bblFixed(value);
const label = (value: string) => REMOVAL_LABEL[value] ?? sentenceCase(value);
/** A report line's title on this page, from its key in the report's figures: Packaged, Count overage, Taxpaid removals. */
export const reportLineTitle = (key: string) => FORM_FIGURES.find((figure) => figure.key === key)?.title ?? label(key);

function toComplianceFigures(figures: Report["figures"]): ComplianceFiguresViewModel {
  return {
    balances: figures.balances,
    stockWarnings: figures.lines.filter(line => line.begin < 0 || line.end < 0)
      .map(line => complianceWarning(`${line.class} has negative stock`)),
    lines: figures.lines.map((line) => [CLASS_LABEL[line.class], line.begin.toFixed(2), line.in.toFixed(2), line.out.toFixed(2), line.end.toFixed(2)]),
    inProcess: bblFixed(figures.inProcess),
    inProcessAsOf: figures.inProcessAsOf ? formatDate(figures.inProcessAsOf) : undefined,
    packaged: bblFixed(figures.packaged),
    formFigures: FORM_FIGURES.flatMap(({ key, title, detail }) => {
      const bbl = figures[key];
      return bbl === undefined ? [] : [{ key, title, detail, bbl: bblFixed(bbl) }];
    }),
    removals: Object.entries(figures.removals).map(([key, value]) => ({ key, title: label(key), bbl: removalBbl(key, value) })),
    cellarRemovals: Object.entries(figures.cellarRemovals ?? {}).map(([key, value]) => ({ key, title: `Cellar · ${label(key)}`, bbl: bblExact(value, 8) })),
    stateRows: destinationStateTotals(figures.stateTransactions ?? []).map(row => [row.state, bblExact(row.outwardBbl, 8), bblExact(row.returnedBbl, 8), bblExact(row.adjustmentBbl, 8), bblExact(row.volumeBbl, 8), money(row.invoicedCents), money(row.creditedCents), money(row.salesCents)]),
    stateExport: figures.stateTransactions ? { periodStart: figures.periodStart, periodEnd: figures.periodEnd, facts: figures.stateTransactions } : undefined,
    byState: Object.entries(figures.byState).map(([key, value]) => ({ key, title: `Taxpaid to ${key}`, bbl: bblFixed(value) })),
  };
}

export function toMonthlyComplianceViewProps(snapshot: MonthlyComplianceSnapshot): MonthlyComplianceViewModel {
  const figures = snapshot.report.figures;
  return {
    ...toComplianceFigures(figures),
    title: snapshot.monthLabel,
    timeZone: snapshot.timeZone,
    periodStatus: periodStatus(figures, snapshot.today),
    periodStart: formatDate(figures.periodStart),
    backHref: snapshot.backHref,
    filing: snapshot.filing ? {
      state: filingState(snapshot.filing),
      date: snapshot.filing.filed_at ? formatDate(snapshot.filing.filed_at, snapshot.timeZone) : undefined,
      by: snapshot.names?.get(snapshot.filing.filed_by ?? ""),
      note: snapshot.filing.note?.trim() || undefined,
    } : undefined,
    alreadyCovered: !snapshot.filing && overlappingFiling(snapshot.report, snapshot.filings) !== undefined,
    amendments: snapshot.filing?.basis_amendments?.map(row => ({
      id: row.correction_id,
      oldBasis: row.correction.old_basis ? formatDate(row.correction.old_basis) : "Not set",
      newBasis: row.correction.new_basis ? formatDate(row.correction.new_basis) : "Not set",
      actor: snapshot.names?.get(row.correction.corrected_by) ?? "Former team member",
      at: row.correction.corrected_at,
      reason: row.correction.reason,
      invalidPeriod: row.correction.new_basis !== null && figures.periodStart < row.correction.new_basis,
      figures: toComplianceFigures(row.new_figures),
    })),
    warnings: snapshot.report.warnings.map(complianceWarning),
    fileReason: reportFilingReason(snapshot.report, snapshot.filings),
    losses: snapshot.losses.map((loss) => ({
      source: loss,
      key: loss.adjustment_id,
      ...lossText(loss),
      reason: fullyAllocatedReason(loss),
      allocations: loss.allocations.map((allocation) => ({
        key: allocation.id,
        title: sentenceCase(allocation.classification),
        detail: `${allocation.destination_state ? `Destination ${allocation.destination_state}` : allocation.tax_treatment ? `Reported as ${label(allocation.tax_treatment)}` : ""} · reattributed earlier`.replace(/^ · /, ""),
        bbl: bblExact(Number(allocation.bbl), 8),
      })),
    })),
  };
}

/** What tells one loss from another: its batch and kind, then the tank it left, its day and its barrels. */
export function lossText(loss: LossReview): { title: string; detail: string } {
  return {
    title: `${batNo(loss.batch_no)} · ${loss.kind} loss`,
    detail: [
      `From ${loss.vessel}`,
      formatDate(loss.lost_on),
      `recorded ${bblExact(Number(loss.original_bbl), 8)}`,
      Number(loss.recovered_bbl) > 0 && `${bblExact(Number(loss.recovered_bbl), 8)} packaged later`,
      `${bblExact(Number(loss.remaining_bbl), 8)} left to reattribute`,
    ].filter(Boolean).join(" · "),
  };
}

function bblUnits(value: string) {
  if (!/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/.test(value) || !/[1-9]/.test(value)) return null;
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole || "0") * BigInt(100_000_000) + BigInt(fraction.padEnd(8, "0") || "0");
}

/** The remaining loss as the BBL field's starting text, so the whole-loss case is pick a target and Save (#1510).
 *  Trims the stored decimal's trailing zeros as text: Number() would print 0.0000005 as "5e-7", which bblUnits rejects. */
export function remainingAmountText(remaining: string) {
  return remaining.includes(".") ? remaining.replace(/\.?0+$/, "") : remaining;
}

/** Where a reattributed loss goes; each posts to its own TTB line. */
export type LossTarget = "sample" | "taproom" | "destruction";

/** Keep the reason and Save eligibility on the same exact, eight-decimal comparison. The target starts unchosen ("")
 *  because a wrong default would post the loss to the wrong TTB line (#1510). */
export function lossReviewReason(amount: string, remaining: string, target: LossTarget | "", state: string): string | null {
  const amountUnits = bblUnits(amount);
  const remainingUnits = bblUnits(remaining);
  const missing: string[] = [];
  if (amountUnits === null) missing.push("a positive amount with up to eight decimal places");
  else if (remainingUnits === null || amountUnits > remainingUnits) missing.push(`an amount no greater than the remaining ${bblExact(Number(remaining), 8)}`);
  if (!target) missing.push("a target");
  if (target === "sample" && !US_STATE_CODES.some(code => code === state)) missing.push("a US destination state");
  return submitReason(missing);
}

/** The Before the books opened empty state: `detail` says why there is no report;
 *  `action` is absent for roles that cannot open Settings. */
export type BeforeBooksState = EmptyState & { detail: string; action?: { label: string; href?: string } };

/** A period that starts before the books opened has no report; say so instead of failing (#987).
 *  Settings is admin-only, so only an admin gets Open Settings; anyone else gets
 *  no link that would land on No access (the #1020 Menu pattern). */
export function beforeBooksState(booksOpenedOn: string, admin: boolean, today: string): BeforeBooksState {
  const title = `Books ${booksVerb(booksOpenedOn, today)} ${formatDate(booksOpenedOn)}`;
  const detail = "MGR reports from the first full period that starts on or after that day, so this period cannot be reported in MGR.";
  return admin ? { title, detail, action: { label: "Open Settings", href: "/settings/brewery" } } : { title, detail };
}

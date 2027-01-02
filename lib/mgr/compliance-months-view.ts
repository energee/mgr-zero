// lib/mgr/compliance-months-view.ts — view-model for Compliance months.
import type { FilingSummary } from "@/lib/commands/compliance";
import { cadenceOf, filingPeriodLabel, firstPeriodFrom, periodLabel, periodOver, periodRange, unfiledMonths, type Cadence } from "@/lib/compliance-period";
import { formatDate } from "@/lib/date-format";
import { bblFixed } from "@/lib/volume";
import type { EmptyState } from "./empty-state";
import { filingState, reportingBooksState } from "./reporting-workflow";

export type ComplianceNavView = {
  key: string;
  title: string;
  detail: string;
  tone?: "" | "ok" | "w";
  href?: string;
};

export type ComplianceMonthsViewModel = {
  backHref?: string;
  /** The filing cadence tabs (Monthly, Quarterly, Annual) and the one shown. */
  cadences: string[];
  cadence: number;
  /** The periods of the shown cadence; the name predates quarters and years. */
  months: ComplianceNavView[];
  /** Shown in place of the periods when there are none; `detail` says why, under it. */
  empty?: EmptyState & { detail?: string };
  registry: ComplianceNavView;
  /** The lots a lot code, beer or material search found; none before a search. */
  lots: ComplianceNavView[];
  /** Shown in place of the lots when a search matched none. */
  lotsEmpty?: EmptyState;
};

/** A lot code, beer or material search that found no lot (#1510). */
export const noLotMatch: EmptyState = { title: "No lot code, beer or material matches" };

const CADENCE_WORD: Record<Cadence, string> = { month: "monthly", quarter: "quarterly", year: "annual" };

/** "open" while the books-opened day is still after `today` (the brewery's day), else "opened" (#1496). */
export const booksVerb = (booksOpenedOn: string, today: string) => (reportingBooksState(booksOpenedOn, today) === "books_scheduled" ? "open" : "opened");

/** A cadence lists no period while every recent one starts before the books
 *  opened (#987); the title names the first one MGR will report, and the
 *  detail says why the earlier ones are missing. */
export function noPeriodsYet(cadence: Cadence, booksOpenedOn: string, today: string): EmptyState & { detail: string } {
  return {
    title: `First ${CADENCE_WORD[cadence]} period: ${periodLabel(firstPeriodFrom(booksOpenedOn, cadence))}`,
    detail: `Books ${booksVerb(booksOpenedOn, today)} ${formatDate(booksOpenedOn)}. MGR reports from the first full ${cadence} that starts on or after that day.`,
  };
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A period with no filing of its own whose days another filing already holds, so it can never be filed (#2739). */
function settledRow(key: string, overlapping: FilingSummary[], today: string): ComplianceNavView {
  const { periodStart, periodEnd } = periodRange(key)!;
  const title = periodLabel(key);
  const covering = overlapping.find((filing) => filing.period_start <= periodStart && filing.period_end >= periodEnd);
  if (!covering) {
    const parts = `Filed in parts · ${count(overlapping.length, "filing")}`;
    const unfiled = unfiledMonths(key, overlapping, today).length;
    // Older unfiled months appear on Monthly only when selected.
    return unfiled ? { key, title, detail: `${parts} · ${count(unfiled, "month")} not filed`, tone: "w" } : { key, title, detail: parts };
  }
  const detail = `Covered by the ${filingPeriodLabel(covering)} filing`;
  return filingState(covering) === "needs_amendment"
    ? { key, title, detail: `${detail} · Needs amendment`, tone: "w" }
    : { key, title, detail, tone: "ok" };
}

/** One period row: filed (with its day and taxpaid barrels), needs amendment,
 *  not filed, or still in progress, in sentence case (#1144). An ended, unfiled
 *  period reads No activity when `active` is false: the report reads no row
 *  dated in it (list_compliance_active_periods, #1209). It is still
 *  Not filed, because an empty period is filed too. The live page adds
 *  the href; inventory rows stay inert. A filing whose filed_at is unset still
 *  reads as filed; only its day is unknown. `overlapping` is the filings that
 *  share a day with a period that has none of its own (settledRow). */
export function periodRow(key: string, filing: FilingSummary | undefined, today: string, timeZone: string, active: boolean, overlapping: FilingSummary[] = []): ComplianceNavView {
  if (!filing && overlapping.length) return settledRow(key, overlapping, today);
  const title = periodLabel(key);
  if (!filing) {
    if (!periodOver(key, today)) return { key, title, detail: `In progress · File after the ${cadenceOf(key)} ends` };
    return { key, title, detail: `Not filed · ${active ? "Ready to review" : "No activity"}`, tone: "w" };
  }
  const filed = filing.filed_at ? `Filed ${formatDate(filing.filed_at, timeZone)}` : "Filed";
  return filingState(filing) === "needs_amendment"
    ? { key, title, detail: `Needs amendment · ${filed}`, tone: "w" }
    : { key, title, detail: `${filed} · ${bblFixed(filing.taxable_bbl ?? 0)} taxpaid`, tone: "ok" };
}

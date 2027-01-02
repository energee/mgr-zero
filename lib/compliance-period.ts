// lib/compliance-period.ts — one reporting period as the URL segment:
// a month YYYY-MM, a quarter YYYY-Qn, or a year YYYY; its date range, and its
// label. A TTB filing covers exactly one of these (#486). The UI files TTB
// periods; other jurisdictions and ranges are reachable through the API.
import { formatDate } from "@/lib/date-format";

export const JURISDICTION = "TTB";

export type Cadence = "month" | "quarter" | "year";

const pad = (n: number) => String(n).padStart(2, "0");

/** The year, first month (1-12), and month count a period key covers. */
function span(key: string): { y: number; m: number; n: number } | null {
  if (key.slice(0, 4) === "0000") return null;
  let r = /^(\d{4})-(\d{2})$/.exec(key);
  if (r) return Number(r[2]) >= 1 && Number(r[2]) <= 12 ? { y: Number(r[1]), m: Number(r[2]), n: 1 } : null;
  r = /^(\d{4})-Q([1-4])$/.exec(key);
  if (r) return { y: Number(r[1]), m: (Number(r[2]) - 1) * 3 + 1, n: 3 };
  r = /^(\d{4})$/.exec(key);
  return r ? { y: Number(r[1]), m: 1, n: 12 } : null;
}

export function periodRange(key: string): { periodStart: string; periodEnd: string } | null {
  const s = span(key);
  if (!s) return null;
  const last = new Date(Date.UTC(s.y, s.m - 1 + s.n, 0));
  return { periodStart: `${s.y}-${pad(s.m)}-01`, periodEnd: `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-${pad(last.getUTCDate())}` };
}

/** The key of the calendar month, quarter, or year that is exactly start..end; null for any other range. */
export function periodKey(start: string, end: string): string | null {
  // The month, quarter and year that contain start; the one whose range is exactly start..end wins.
  const year = start.slice(0, 4);
  const month = start.slice(5, 7);
  const candidates = [`${year}-${month}`, `${year}-Q${Math.ceil(Number(month) / 3)}`, year];
  return candidates.find((key) => {
    const range = periodRange(key);
    return range?.periodStart === start && range.periodEnd === end;
  }) ?? null;
}

/** Whether two date ranges share a day. A filing reserves every day in it, so it settles each period it overlaps. */
export const overlapsRange = (filing: { period_start: string; period_end: string }, range: { periodStart: string; periodEnd: string }) =>
  filing.period_start <= range.periodEnd && filing.period_end >= range.periodStart;

/** A filing's period in words: "Q4 2026", or its two dates when it is not one calendar period. */
export function filingPeriodLabel(filing: { period_start: string; period_end: string }): string {
  const key = periodKey(filing.period_start, filing.period_end);
  return key ? periodLabel(key) : `${formatDate(filing.period_start)} through ${formatDate(filing.period_end)}`;
}

export const cadenceOf = (key: string): Cadence => (key.includes("Q") ? "quarter" : key.length === 4 ? "year" : "month");

/** A period can be filed only once it is over in the brewery's calendar (#429). */
export const periodOver = (key: string, today: string) => (periodRange(key)?.periodEnd ?? "") < today;

/** The months of a period that none of these filings touches, once their quarter is over. A month of the
 *  current quarter is not late for a quarterly filer, and the Monthly tab still lists it. */
export function unfiledMonths(key: string, filings: { period_start: string; period_end: string }[], today: string): string[] {
  const s = span(key)!;
  return Array.from({ length: s.n }, (_, i) => s.m + i)
    .filter((month) => periodOver(`${s.y}-Q${Math.ceil(month / 3)}`, today))
    .map((month) => `${s.y}-${pad(month)}`)
    .filter((month) => !filings.some((filing) => overlapsRange(filing, periodRange(month)!)));
}

export type PeriodStatus = "Past" | "Current" | "Upcoming";

/** Calendar position in the brewery's day, independent of live figures or a filed snapshot. */
export function periodStatus(range: { periodStart: string; periodEnd: string }, today: string): PeriodStatus {
  if (range.periodStart > today) return "Upcoming";
  if (range.periodEnd < today) return "Past";
  return "Current";
}

export function periodLabel(key: string): string {
  const c = cadenceOf(key);
  if (c === "year") return key;
  if (c === "quarter") return `${key.slice(5)} ${key.slice(0, 4)}`;
  return new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

const RECENT: Record<Cadence, number> = { month: 3, quarter: 4, year: 2 };

/** generate_compliance_report refuses a period that starts before the books opened; no report covers it.
 *  `key` must be a valid period key (callers check periodRange first); any other key throws. */
export const startsBeforeBooks = (key: string, booksOpenedOn: string | null) =>
  booksOpenedOn !== null && periodRange(key)!.periodStart < booksOpenedOn;

/** The key of the period of `cadence` that is `back` periods before the one holding `day` (YYYY-MM-DD). */
function periodBack(day: string, cadence: Cadence, back: number): string {
  const [y, mo] = day.split("-").map(Number);
  if (cadence === "year") return String(y - back);
  const step = cadence === "quarter" ? 3 : 1;
  const d = new Date(Date.UTC(y, mo - 1 - back * step, 1));
  const [yy, m] = [d.getUTCFullYear(), d.getUTCMonth() + 1];
  return cadence === "quarter" ? `${yy}-Q${Math.ceil(m / 3)}` : `${yy}-${pad(m)}`;
}

/** Recent periods ending with the one holding `today` (YYYY-MM-DD), newest first; one that starts before the books opened is left out. */
export function recentPeriods(today: string, cadence: Cadence, booksOpenedOn: string | null = null): string[] {
  const keys = Array.from({ length: RECENT[cadence] }, (_, i) => periodBack(today, cadence, i));
  return keys.filter((key) => !startsBeforeBooks(key, booksOpenedOn));
}

/** Recent and filed periods, plus a selected eligible month; newest first, with no duplicates.
 *  Filed snapshots remain reachable even after a reporting-basis correction. */
export function listedPeriods(today: string, cadence: Cadence, booksOpenedOn: string | null, filedKeys: Iterable<string>, selectedMonth = ""): string[] {
  const keys = new Set([...recentPeriods(today, cadence, booksOpenedOn), ...filedKeys]);
  if (cadence === "month" && /^\d{4}-\d{2}$/.test(selectedMonth) && periodRange(selectedMonth)
    && selectedMonth <= today.slice(0, 7) && !startsBeforeBooks(selectedMonth, booksOpenedOn)) {
    keys.add(selectedMonth);
  }
  return [...keys].sort().reverse();
}

/** The first period of `cadence` that starts on or after the books opened: the one holding that day, or the next. */
export function firstPeriodFrom(booksOpenedOn: string, cadence: Cadence): string {
  const holding = periodBack(booksOpenedOn, cadence, 0);
  return startsBeforeBooks(holding, booksOpenedOn) ? periodBack(booksOpenedOn, cadence, -1) : holding;
}

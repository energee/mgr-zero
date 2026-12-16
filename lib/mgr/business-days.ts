// lib/mgr/business-days.ts — counting a vendor's lead time in business days
// (Monday to Friday, no holiday calendar). This is the TypeScript twin of the
// SQL function public.add_business_days, which dates Planning's buy-by; both
// are tested on the rows in tests/business-day-cases.ts so the rules cannot drift.
import { shiftDays } from "./release-view";

/** `day` (YYYY-MM-DD) plus `days` business days; a negative count goes back.
 *  Zero returns `day` unchanged, even on a weekend. A weekend start counts from
 *  the Monday after when going forward and from the Friday before when going
 *  back, so a buy-by plus the lead time never lands after the need. UTC date
 *  math, and no loop over `days`: whole weeks by arithmetic, then the remainder. */
export function addBusinessDays(day: string, days: number): string {
  if (days === 0) return day;
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 Sunday … 6 Saturday
  // Days from a weekend `day` to the weekday the count starts on; 0 on a weekday.
  let toStart = 0;
  if (weekday === 6) toStart = days > 0 ? 2 : -1;
  else if (weekday === 0) toStart = days > 0 ? 1 : -2;
  const fromMonday = (weekday + toStart + 6) % 7; // the start's place in its week: 0 Monday … 4 Friday
  const n = fromMonday + days; // business days counted from that week's Monday
  const weeks = Math.floor(n / 5); // floor, not truncation, so a negative n lands in an earlier week
  return shiftDays(day, toStart - fromMonday + 7 * weeks + (n - 5 * weeks));
}

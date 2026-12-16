// tests/business-day-cases.ts — the shared fixture for counting business days
// (Monday to Friday, no holidays). Both the SQL function
// public.add_business_days and its TypeScript twin are tested against these
// rows, so the two rules cannot drift apart.
export const BUSINESS_DAY_CASES: { from: string; days: number; expected: string }[] = [
  { from: "2026-12-23", days: -5, expected: "2026-12-16" }, // the label vendor's case
  { from: "2026-12-16", days: 5, expected: "2026-12-23" }, // forward
  { from: "2026-12-18", days: 1, expected: "2026-12-21" }, // Friday to Monday
  { from: "2026-12-21", days: -1, expected: "2026-12-18" }, // Monday back to Friday
  { from: "2026-12-19", days: 1, expected: "2026-12-22" }, // starts on a Saturday: counts from the Monday after
  { from: "2026-12-19", days: -1, expected: "2026-12-17" }, // starts on a Saturday, back: counts from the Friday before
  { from: "2026-12-23", days: 0, expected: "2026-12-23" }, // zero
  { from: "2026-12-16", days: 10, expected: "2026-12-30" }, // two whole weeks
  { from: "2026-12-20", days: 1, expected: "2026-12-22" }, // starts on a Sunday: counts from the Monday after
  { from: "2026-12-20", days: -1, expected: "2026-12-17" }, // starts on a Sunday, back: counts from the Friday before
  { from: "2026-12-23", days: -7, expected: "2026-12-14" }, // more than a week back
  { from: "2027-03-12", days: 1, expected: "2027-03-15" }, // across the daylight-saving change
  { from: "2026-12-19", days: -5, expected: "2026-12-11" }, // a Saturday need, five back: the Friday before, then five
  { from: "2026-12-19", days: 5, expected: "2026-12-28" }, // a Saturday start, five forward: the Monday after, then five
];

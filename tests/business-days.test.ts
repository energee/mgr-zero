// tests/business-days.test.ts — addBusinessDays against the shared fixture its
// SQL twin, public.add_business_days, is tested on, and against a day-by-day count.
import { describe, expect, it } from "vitest";
import { addBusinessDays } from "../lib/mgr/business-days";
import { BUSINESS_DAY_CASES } from "./business-day-cases";

const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isWeekday = (ms: number) => ![0, 6].includes(new Date(ms).getUTCDay());

/** The rule spelled out one day at a time: a weekend start first moves to the
 *  Monday after going forward, or the Friday before going back, then counts. */
function stepByStep(from: string, days: number): string {
  let ms = Date.parse(`${from}T00:00:00Z`);
  const step = Math.sign(days) * DAY_MS;
  if (days !== 0) while (!isWeekday(ms)) ms += step;
  for (let left = Math.abs(days); left > 0; left--) {
    do ms += step; while (!isWeekday(ms));
  }
  return iso(ms);
}

describe("addBusinessDays", () => {
  it.each(BUSINESS_DAY_CASES)("$from plus $days business days is $expected", ({ from, days, expected }) => {
    expect(addBusinessDays(from, days)).toBe(expected);
  });

  it("returns a weekend day unchanged for zero", () => {
    expect(addBusinessDays("2026-12-19", 0)).toBe("2026-12-19");
  });

  it("matches a day-by-day count from every day of two weeks, 30 days either way", () => {
    for (let start = 0; start < 14; start++) {
      const from = iso(Date.parse("2026-12-14T00:00:00Z") + start * DAY_MS);
      for (let days = -30; days <= 30; days++) expect(addBusinessDays(from, days), `${from} ${days}`).toBe(stepByStep(from, days));
    }
  });

  it("never dates a buy-by whose lead time lands after the need", () => {
    for (let start = 0; start < 14; start++) {
      const need = iso(Date.parse("2026-12-14T00:00:00Z") + start * DAY_MS);
      for (let days = 1; days <= 30; days++) {
        const arrives = addBusinessDays(addBusinessDays(need, -days), days);
        expect(arrives <= need, `${need} ${days}: arrives ${arrives}`).toBe(true);
      }
    }
  });
});

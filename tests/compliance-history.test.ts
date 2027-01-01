import { describe, expect, it } from "vitest";
import { listedPeriods, periodOver, periodRange } from "@/lib/compliance-period";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/compliance";

describe("monthly compliance history", () => {
  it.each(["0000-05", "0000-Q1", "0000"])("refuses year zero in the period parser and activity API: %s", key => {
    expect(periodRange(key)).toBeNull();
    expect(getCommandDefinition("list_compliance_active_periods")!.input.safeParse({ periods: [key] }).success).toBe(false);
  });

  it("makes an unfiled month four months back reachable alongside recent and filed months", () => {
    expect(listedPeriods("2026-06-15", "month", "2025-01-01", ["2026-03"], "2026-02"))
      .toEqual(["2026-06", "2026-05", "2026-04", "2026-03", "2026-02"]);
  });

  it("includes selected and filed months only once, including a filed month before a corrected opening", () => {
    expect(listedPeriods("2026-06-15", "month", "2026-02-15", ["2026-05", "2026-03", "2026-01"], "2026-03"))
      .toEqual(["2026-06", "2026-05", "2026-04", "2026-03", "2026-01"]);
  });

  it("starts at the first full month after a mid-month opening", () => {
    expect(listedPeriods("2026-06-15", "month", "2026-02-15", [], "2026-02"))
      .toEqual(["2026-06", "2026-05", "2026-04"]);
    expect(listedPeriods("2026-06-15", "month", "2026-02-15", [], "2026-03"))
      .toContain("2026-03");
    expect(listedPeriods("2026-06-15", "month", "2026-02-01", [], "2026-02"))
      .toContain("2026-02");
  });

  it("allows all history with no opening date and crosses a year boundary", () => {
    expect(listedPeriods("2026-01-15", "month", null, [], "2025-09"))
      .toEqual(["2026-01", "2025-12", "2025-11", "2025-09"]);
    expect(listedPeriods("2026-01-15", "month", null, [], "2000-01"))
      .toContain("2000-01");
  });

  it("keeps the current month in progress and leaves future or malformed selections out", () => {
    for (const selected of ["2026-06", "2026-07", "2026-13", "2026", "2026-Q1", ""]) {
      const periods = listedPeriods("2026-06-15", "month", null, [], selected);
      expect(periods).toEqual(["2026-06", "2026-05", "2026-04"]);
      expect(periodOver(periods[0], "2026-06-15")).toBe(false);
    }
    expect(listedPeriods("2026-06-15", "month", "2026-06-20", [], "2026-02")).toEqual([]);
  });

  it("does not change quarterly or annual navigation", () => {
    expect(listedPeriods("2026-06-15", "quarter", null, ["2020-Q1"], "2020-02"))
      .toEqual(["2026-Q2", "2026-Q1", "2025-Q4", "2025-Q3", "2020-Q1"]);
    expect(listedPeriods("2026-06-15", "year", null, ["2020"], "2020-02"))
      .toEqual(["2026", "2025", "2020"]);
  });
});

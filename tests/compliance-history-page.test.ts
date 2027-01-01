import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { Filing } from "@/lib/commands/compliance";

const state = vi.hoisted(() => ({ booksOpenedOn: null as string | null, filings: [] as Filing[], inspected: [] as string[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "America/New_York" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ roles: ["admin"] }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: async (name: string, input: { periods?: string[] }) => {
  if (name === "list_compliance_reports") return { today: "2026-06-25", booksOpenedOn: state.booksOpenedOn, filings: state.filings };
  if (name === "list_compliance_active_periods") {
    state.inspected = input.periods ?? [];
    return state.inspected.filter(key => key === "2026-02");
  }
  return [];
} }));

import CompliancePage from "@/app/(app)/compliance/page";

beforeEach(() => { state.booksOpenedOn = null; state.filings = []; state.inspected = []; });
const page = async (month = "") => renderToStaticMarkup(await CompliancePage({ searchParams: Promise.resolve({ month }) }));

it("inspects only ended unfiled periods while keeping old filed snapshots and the current month visible", async () => {
  state.filings = [{ jurisdiction: "TTB", period_start: "2021-03-01", period_end: "2021-03-31", figures: { removals: {} }, filed_at: null } as Filing];
  const html = await page("2026-02");
  expect(state.inspected).toEqual(["2026-05", "2026-04", "2026-02"]);
  expect(html).toContain("March 2021");
  expect(html).toContain("In progress");
  expect(html).toContain("Ready to review");
});

it.each(["Feb 2026", "02/2026", "2026-13", "0000-05", "2026-07"])("explains a rejected month %s without losing the submitted value", async month => {
  const html = await page(month);
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain('aria-describedby="compliance-history-month-error"');
  expect(html).toContain(`value="${month}"`);
  expect(html).toContain("YYYY-MM");
  expect(html).toContain("2026-06");
  expect(state.inspected).not.toContain(month);
});

it("explains why a partial opening month cannot be selected", async () => {
  state.booksOpenedOn = "2026-02-15";
  const html = await page("2026-02");
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain("2026-03");
  expect(html).toContain('value="2026-02"');
});

it.each(["2026-06-20", "2026-08-01"])("omits the month control when books opened %s and no full month has started", async opened => {
  state.booksOpenedOn = opened;
  const html = await page();
  expect(html).not.toContain("compliance-history-month");
  expect(html).not.toContain("Show month");
  expect(html).toContain("First monthly period");
  expect(state.inspected).toEqual([]);
});

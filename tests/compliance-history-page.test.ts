import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { FilingSummary } from "@/lib/commands/compliance";
import { SEARCH_QUERY_MAX_LENGTH } from "@/lib/mgr/search-view";

const state = vi.hoisted(() => ({ booksOpenedOn: null as string | null, filings: [] as FilingSummary[], inspected: [] as string[], searches: {} as Record<string, string> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "America/New_York" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ roles: ["admin"] }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: async (name: string, input: { periods?: string[]; jurisdiction?: string; q?: string }) => {
  if (input.q) state.searches[name] = input.q;
  if (name === "list_compliance_reports") return {
    today: "2026-06-25", booksOpenedOn: state.booksOpenedOn,
    filings: state.filings.filter(f => !input.jurisdiction || f.jurisdiction === input.jurisdiction),
  };
  if (name === "list_compliance_active_periods") {
    state.inspected = input.periods ?? [];
    return state.inspected.filter(key => key === "2026-02");
  }
  return [];
} }));

import CompliancePage from "@/app/(app)/compliance/page";

beforeEach(() => { state.booksOpenedOn = null; state.filings = []; state.inspected = []; state.searches = {}; });
const page = async (month = "") => renderToStaticMarkup(await CompliancePage({ searchParams: Promise.resolve({ month }) }));

it("inspects only ended unfiled periods while keeping old filed snapshots and the current month visible", async () => {
  state.filings = [{ jurisdiction: "TTB", period_start: "2021-03-01", period_end: "2021-03-31", taxable_bbl: 3, filed_at: null } as FilingSummary];
  const html = await page("2026-02");
  expect(state.inspected).toEqual(["2026-05", "2026-04", "2026-02"]);
  expect(html).toContain("March 2021");
  expect(html).toContain("In progress");
  expect(html).toContain("Ready to review");
});

it("cuts a long lot search to what search_entities accepts instead of failing the page", async () => {
  await CompliancePage({ searchParams: Promise.resolve({ q: "a".repeat(100) }) });
  const accepted = "a".repeat(SEARCH_QUERY_MAX_LENGTH);
  expect(state.searches).toEqual({ list_lots: accepted, search_entities: accepted });
});

it("opens an earlier month covered by a TTB quarter but ignores a state filing", async () => {
  const quarter = { jurisdiction: "US-PA", period_start: "2026-01-01", period_end: "2026-03-31" } as FilingSummary;
  state.filings = [quarter];
  expect(await page("2026-02")).toContain("Not filed · Ready to review");
  state.filings.push({ ...quarter, jurisdiction: "TTB" });
  const html = await page("2026-02");
  expect(html).toContain("Covered by the Q1 2026 filing");
  expect(html).toContain('href="/compliance/2026-02"');
  expect(state.inspected).not.toContain("2026-02");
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

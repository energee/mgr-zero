// app/(app)/compliance/page.tsx — Compliance months (screen record Compliance
// months): ?cadence=month|quarter|year picks the tab; the recent periods of
// that cadence, a selected earlier month and every filed one, each with its
// filing state (periodRow;
// list_compliance_active_periods tells an empty ended period from one to review), the
// Licenses link, and a search (?q=) whose matches each start a trace:
// finished-goods lots by code or beer (list_lots), then ingredient lots by
// code or material (search_entities, material_lot); none before a search
// (#1510). Sales and Admin.
import { z } from "zod";
import { ListControls } from "@/components/mgr/list-controls";
import { E } from "@/components/mgr/e";
import { ComplianceMonthsView } from "@/components/mgr/views/compliance-months";
import { getActiveBrewery } from "@/lib/brewery";
import { formatDate } from "@/lib/date-format";
import { buildContext } from "@/lib/commands/context";
import type { FilingSummary, LotRowOut } from "@/lib/commands/compliance";
import type { SearchHit } from "@/lib/commands/search";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { cadenceOf, firstPeriodFrom, JURISDICTION, listedPeriods, overlapsRange, periodKey, periodOver, periodRange, type Cadence } from "@/lib/compliance-period";
import { noLotMatch, noPeriodsYet, periodRow } from "@/lib/mgr/compliance-months-view";
import { listParams } from "@/lib/mgr/list-params";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/compliance") };

const CADENCES: [Cadence, string][] = [["month", "Monthly"], ["quarter", "Quarterly"], ["year", "Annual"]];
const complianceParams = z.object({ cadence: z.string().catch(""), month: z.string().catch(""), q: z.string().trim().max(100).catch("") });

export default async function CompliancePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { params: { cadence: asked, month, q } } = listParams(complianceParams, await searchParams);
  const on = Math.max(0, CADENCES.findIndex(([c]) => c === asked));
  const cadence = CADENCES[on][0];
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const { filings, today, booksOpenedOn } = await runCommand("list_compliance_reports", { jurisdiction: JURISDICTION }, ctx) as {
    filings: FilingSummary[]; today: string; booksOpenedOn: string | null;
  };
  const filed = new Map(filings.flatMap((f) => {
    const key = periodKey(f.period_start, f.period_end);
    return key && cadenceOf(key) === cadence ? [[key, f] as const] : [];
  }));
  const months = listedPeriods(today, cadence, booksOpenedOn, filed.keys(), month);
  const overlaps = new Map<string, FilingSummary[]>();
  for (const key of months) {
    if (filed.has(key)) continue;
    const range = periodRange(key)!;
    const matches = filings.filter(f => overlapsRange(f, range));
    if (matches.length) overlaps.set(key, matches);
  }
  const periodsToInspect = months.filter(key => !filed.has(key) && !overlaps.has(key) && periodOver(key, today));
  const [activePeriods, lots, materialLots] = await Promise.all([
    periodsToInspect.length ? runCommand("list_compliance_active_periods", { periods: periodsToInspect }, ctx) : [],
    q ? runCommand("list_lots", { q }, ctx) : [],
    q ? runCommand("search_entities", { q, kinds: ["material_lot"] }, ctx) : [],
  ]) as [string[], LotRowOut[], SearchHit[]];
  const lotRows = [
    ...lots.map((l) => ({ key: l.id, title: l.code, detail: `${l.brands?.name ?? ""} · packaged ${formatDate(l.packaged_on)}`, href: `/compliance/lots/${l.id}` })),
    ...materialLots.map((hit) => ({ key: hit.id, title: hit.label, detail: hit.detail, href: hit.href })),
  ];
  const firstMonth = booksOpenedOn ? firstPeriodFrom(booksOpenedOn, "month") : undefined;
  const currentMonth = today.slice(0, 7);
  const monthError = month && !months.includes(month)
    ? `Enter a valid month as YYYY-MM, no later than ${currentMonth}${firstMonth ? ` and no earlier than ${firstMonth}` : ""}.`
    : undefined;
  return (
    <ComplianceMonthsView
      model={{
        backHref: "/more",
        cadences: CADENCES.map(([, name]) => name),
        cadence: on,
        months: months.map((m) => ({ ...periodRow(m, filed.get(m), today, brewery.timeZone, activePeriods.includes(m), overlaps.get(m)), href: `/compliance/${m}` })),
        empty: booksOpenedOn ? noPeriodsYet(cadence, booksOpenedOn, today) : undefined,
        registry: { key: "registry", title: "Licenses", detail: "Your brewery’s state licenses.", href: "/compliance/licenses" },
        lots: lotRows,
        lotsEmpty: q && lotRows.length === 0 ? noLotMatch : undefined,
      }}
      linkRows
      cadenceHrefs={Object.fromEntries(CADENCES.map(([c, name]) => [name, `/compliance?cadence=${c}`]))}
      periodControls={cadence === "month" && (!firstMonth || firstMonth <= currentMonth) ? <form method="get" action="/compliance" aria-label="Find an earlier month" className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <input type="hidden" name="cadence" value="month" />
        {q && <input type="hidden" name="q" value={q} />}
        {E.edit("Earlier month", month, "month", undefined, {
          id: "compliance-history-month", name: "month", required: true,
          min: firstMonth ?? "0001-01", max: currentMonth,
          placeholder: "YYYY-MM", pattern: "(?!0000)[0-9]{4}-(0[1-9]|1[0-2])",
          error: monthError,
        })}
        {E.submit("Show month", { variant: "outline" })}
      </form> : undefined}
      controls={<ListControls resultCount={q ? lotRows.length : undefined} search={{ label: "Search lot code, beer or material", value: q, keep: { ...(on > 0 ? { cadence } : {}), ...(month ? { month } : {}) }, path: "/compliance" }} />}
    />
  );
}

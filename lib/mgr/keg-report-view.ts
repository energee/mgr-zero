// lib/mgr/keg-report-view.ts — view-model for Keg report: the words for
// get_keg_report's numbers (utilization, age buckets with deposits at risk,
// customers holding kegs over 90 days, utilization per pool × size, and
// customers whose kegs out disagree with their kegs on deposit, #577). The
// inventory fixture is a KegReport too, so both render through this adapter.
import type { EmptyState } from "./empty-state";
import { formatDate } from "@/lib/date-format";
import { SIZE_LABEL } from "./keg-labels";
import { kegShortageText, type KegShortage } from "./keg-fleet-view";
import { money } from "./money";
import { kegReportState } from "./supply-workflow";

export type KegReport = {
  shortages: KegShortage[];
  fleet: { out: number; total: number; utilization: number | null };
  bySize: { pool_id: string; pool_name: string; keg_size: string; out: number; total: number }[];
  aging: { bucket: string; kegs: number; deposit_cents: number }[];
  customers: { customer_id: string; name: string; over_90: number; oldest_at: string | null }[];
  mismatches: { customer_id: string; name: string; pool_id: string; pool_name: string; keg_size: string; kegs_out: number; kegs_on_deposit: number }[];
  /** Pools in service, with or without kegs: tells "add a pool" from "record kegs" when bySize is empty (#988). */
  activePools: number;
};

export type KegReportViewModel = {
  /** Keg fleet's path on the live page. The inventory passes none, so the back
   *  link, the empty state's action and the customer rows stay inert. */
  backHref?: string;
  headline: [string, string];
  shortages: string[];
  recordHref?: string;
  aging: string[][];
  /** `href` is set by the live page only; the inventory leaves rows unlinked. */
  customers: { key: string; href?: string; title: string; detail: string; overdue: boolean }[];
  sizes: { key: string; title: string; detail: string; trailing?: string }[];
  /** Deposit mismatches; `href` as for customers. */
  mismatches: { key: string; href?: string; title: string; detail: string }[];
  /** `action` labels the button and `href` is where it goes: Keg fleet to add
   *  a pool, or its Record keg event sheet once a pool is in service. `href`
   *  is set only with backHref; the inventory's button is then inert. */
  empty?: EmptyState & { action: string; href?: string };
};

const BUCKET_LABEL: Record<string, string> = { "0-30": "0–30 days", "31-60": "31–60 days", "61-90": "61–90 days", "90+": "Over 90 days" };
const pct = (out: number, total: number) => total ? `${Math.round((out / total) * 100)}%` : "—";

/** `timeZone` is breweries.timezone: the oldest-shipped day is the brewery's day, not oldest_at's UTC prefix (#442). */
export function toKegReportViewProps(r: KegReport, timeZone: string, backHref?: string): KegReportViewModel {
  const recordHref = backHref && `${backHref}?recordEvent=1`;
  return {
    backHref, recordHref,
    shortages: r.shortages.map(kegShortageText),
    headline: r.bySize.some(s => s.out > s.total)
      ? [String(r.fleet.out), "Kegs out · fleet incomplete"]
      : [pct(r.fleet.out, r.fleet.total), `${r.fleet.out} of ${r.fleet.total} kegs out`],
    aging: r.aging.map((a) => [BUCKET_LABEL[a.bucket] ?? a.bucket, String(a.kegs), money(a.deposit_cents)]),
    customers: r.customers.map((c) => ({
      key: c.customer_id, href: backHref === undefined ? undefined : `/kegs/customers/${c.customer_id}`, title: c.name, overdue: c.over_90 > 0,
      detail: `${c.over_90 || "none"} over 90 days${c.oldest_at ? ` · oldest shipped ${formatDate(c.oldest_at, timeZone)}` : ""}`,
    })),
    mismatches: r.mismatches.map((m) => ({
      key: `${m.customer_id}-${m.pool_id}-${m.keg_size}`, href: backHref === undefined ? undefined : `/kegs/customers/${m.customer_id}`, title: m.name,
      detail: `${m.pool_name} ${SIZE_LABEL[m.keg_size] ?? m.keg_size} · ${m.kegs_out} out · ${m.kegs_on_deposit} on deposit`,
    })),
    sizes: r.bySize.map((s) => ({
      key: `${s.pool_id}-${s.keg_size}`, title: `${s.pool_name} ${SIZE_LABEL[s.keg_size] ?? s.keg_size}`,
      detail: s.out > s.total ? `${s.out} out · fleet not recorded` : `${s.out} of ${s.total} out`,
      trailing: s.out > s.total ? undefined : `${pct(s.out, s.total)} utilized`,
    })),
    empty: r.bySize.length ? undefined : kegReportState(r) === "no_kegs_recorded"
      ? { title: "No kegs recorded yet", action: "Record keg event", href: recordHref }
      : { title: "No keg pools", action: "Open Keg fleet", href: backHref },
  };
}

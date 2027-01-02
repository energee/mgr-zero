// lib/mgr/keg-history-view.ts — view-model for Keg event history: the ledger
// rows and the Keg pool and Customer scopes (ScopePick options; "all" selects
// every pool or customer), with the links the live page gives each option.
import { z } from "zod";
import type { ScopeOption } from "@/components/mgr/scope-pick";
import type { EmptyState } from "./empty-state";
import { listParams } from "./list-params";
export type KegHistoryRowView = {
  key: string;
  title: string;
  detail: string;
  warning?: boolean;
  ok?: boolean;
};

export type KegHistoryViewModel = {
  backHref?: string;
  pool: string;
  poolOptions: ScopeOption[];
  customer: string;
  customerOptions: ScopeOption[];
  rows: KegHistoryRowView[];
  /** `action` labels Record keg event; `href` opens it on Keg fleet, live only. */
  empty?: EmptyState & { action?: string; href?: string };
};

export type KegHistorySnapshot = Partial<Omit<KegHistoryViewModel, "empty">>;

export function toKegHistoryViewProps(s: KegHistorySnapshot): KegHistoryViewModel {
  const rows = s.rows ?? [];
  const pool = s.pool ?? "all";
  const customer = s.customer ?? "all";
  // Asking to widen the filter only makes sense when a filter is set.
  const filtered = pool !== "all" || customer !== "all";
  return {
    backHref: s.backHref,
    pool,
    poolOptions: s.poolOptions ?? [{ value: "all", label: "All pools" }],
    customer,
    customerOptions: s.customerOptions ?? [{ value: "all", label: "All customers" }],
    rows,
    empty: rows.length > 0 ? undefined
      : filtered ? { title: "No matching events" }
      : { title: "No keg events yet", action: "Record keg event", href: s.backHref && `${s.backHref}?recordEvent=1` },
  };
}

export type KegPlace = { reason: string; customer_id: string | null; locations: { name: string }; bins: { name: string } };

/** Where a keg event happened. A keg lost at a customer comes off that customer's
 *  balance and never touches the bin recorded with it, so that event has no place. */
export function kegEventPlace(event: KegPlace): string | undefined {
  if (event.reason === "lost" && event.customer_id) return undefined;
  return `${event.locations.name} / ${event.bins.name}`;
}

type Named = { id: string; name: string };

/** A param that is not one uuid scopes nothing: every pool, every customer. */
const historyParams = z.object({
  pool: z.uuid().optional().catch(undefined),
  customer: z.uuid().optional().catch(undefined),
});

/** The ?pool= and ?customer= scope of /kegs/history, and each picker's options.
 *  An option links to the page with its one scope changed and the other kept,
 *  so the two filters combine; "all" drops that scope from the link. */
export function kegHistoryScope(searchParams: Record<string, string | string[] | undefined>) {
  const { params: { pool: poolId, customer: customerId }, hrefWith } = listParams(historyParams, searchParams);
  const path = "/kegs/history";
  return {
    poolId,
    customerId,
    poolOptions: (pools: Named[]): ScopeOption[] => [
      { value: "all", label: "All pools", href: hrefWith(path, { pool: undefined }) },
      ...pools.map((p) => ({ value: p.id, label: p.name, href: hrefWith(path, { pool: p.id }) })),
    ],
    customerOptions: (customers: Named[]): ScopeOption[] => [
      { value: "all", label: "All customers", href: hrefWith(path, { customer: undefined }) },
      ...customers.map((c) => ({ value: c.id, label: c.name, href: hrefWith(path, { customer: c.id }) })),
    ],
  };
}

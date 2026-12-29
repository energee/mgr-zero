// app/(app)/kegs/history/page.tsx — Keg event history (screen record Keg
// event history): the immutable keg ledger newest first from
// list_keg_events, one ?page= of ?limit= rows, scoped by ?pool= and ?customer=;
// each Keg pool and Customer option carries the href that selects it
// (kegHistoryScope).
import { formatDate } from "@/lib/date-format";
import { KegHistoryView } from "@/components/mgr/views/keg-history";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { numberedHistoryPage, pageNumber, pageSize, type NumberedHistoryPage } from "@/lib/mgr/history-page";
import { kegEventPlace, kegHistoryScope, toKegHistoryViewProps, type KegPlace } from "@/lib/mgr/keg-history-view";
import "@/lib/commands/all";
import { REASON_LABEL, SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { navTitle } from "@/lib/mgr/nav";

export const metadata = { title: navTitle("/kegs/history") };

type Named = { id: string; name: string };
type Event = KegPlace & { id: string; pool_id: string; keg_size: string; qty: number; at: string; note: string | null };

export default async function KegHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const scope = kegHistoryScope(params);
  const currentPage = pageNumber(params.page);
  const limit = pageSize(params.limit);
  const { poolId, customerId } = scope;
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const [history, pools, allCustomers] = (await Promise.all([
    runCommand("list_keg_events", { poolId, customerId, page: currentPage, limit }, ctx),
    runCommand("list_keg_pools", {}, ctx),
    runCommand("list_customers", {}, ctx),
  ])) as [NumberedHistoryPage<Event> & { customerIds: string[] }, Named[], Named[]];
  const customers = allCustomers.filter((c) => history.customerIds.includes(c.id) || c.id === customerId);
  const { rows, pagination } = numberedHistoryPage(history, "/kegs/history", currentPage, limit, { pool: poolId, customer: customerId });
  const name = (list: Named[], id: string | null) => list.find((x) => x.id === id)?.name;
  return (
    <KegHistoryView
      pagination={pagination}
      model={toKegHistoryViewProps({
        backHref: "/kegs",
        pool: poolId ?? "all",
        poolOptions: scope.poolOptions(pools),
        customer: customerId ?? "all",
        customerOptions: scope.customerOptions(customers),
        rows: rows.map((e) => ({
          key: e.id,
          title: `${REASON_LABEL[e.reason] ?? e.reason}${e.customer_id ? ` · ${name(customers, e.customer_id) ?? "customer"}` : ""}`,
          detail: [formatDate(e.at, brewery.timeZone), `${e.qty} × ${name(pools, e.pool_id) ?? "pool"} ${SIZE_LABEL[e.keg_size] ?? e.keg_size}`, kegEventPlace(e), e.note].filter(Boolean).join(" · "),
          warning: e.reason === "lost",
          ok: e.reason === "returned",
        })),
      })}
    />
  );
}

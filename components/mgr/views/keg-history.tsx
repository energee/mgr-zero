// components/mgr/views/keg-history.tsx — Keg event history: the keg ledger
// newest first, one page at a time, scoped by the Keg pool and Customer picks
// (ScopePick, so the URL holds the scope).
import { E } from "@/components/mgr/e";
import { ScopePick } from "@/components/mgr/scope-pick";
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";
import type { KegHistoryViewModel } from "@/lib/mgr/keg-history-view";

export function KegHistoryView({ model, pagination }: { model: KegHistoryViewModel; pagination?: HistoryNavigationProps }) {
  // A page past the end is empty, but the ledger is not.
  const pastEnd = (pagination?.currentPage ?? 1) > 1;
  const empty: KegHistoryViewModel["empty"] = model.empty && pastEnd ? { title: "No keg events on this page" } : model.empty;
  return (
    <>
      {E.back("Keg fleet", "Keg event history", undefined, model.backHref)}
      {E.cols(
        <ScopePick label="Keg pool" value={model.pool} options={model.poolOptions} />,
        <ScopePick label="Customer" value={model.customer} options={model.customerOptions} search />,
      )}
      {empty
        ? E.blank(empty, undefined, empty.action && E.btn(empty.action, "p", empty.href))
        : model.rows.map((row) => (
          // Unclamped: on a phone the place can fill two lines, and the document number comes after it.
          <div key={row.key} className="[&_[data-slot=item-description]]:line-clamp-none">
            {E.row(row.title, row.detail, "", row.warning ? "w" : row.ok ? "ok" : "")}
          </div>
        ))}
      <HistoryNavigation {...pagination} />
    </>
  );
}

// components/mgr/views/portal-orders.tsx — portal Order history. Live passes
// linkRows: every row then opens its order from anywhere on it, and Reorder or
// Continue / edit sits above that link as its own.
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";
import Link from "next/link";
import { E, ROW_LINK_COVER } from "@/components/mgr/e";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import type { PortalOrdersViewModel } from "@/lib/mgr/portal-orders-view";

export function PortalOrdersView({
  model,
  pagination,
  linkRows,
}: {
  pagination?: HistoryNavigationProps;
  model: PortalOrdersViewModel;
  /** Live list: rows and their Reorder or Continue / edit are links. */
  linkRows?: boolean;
}) {
  return (
    <>
      {E.hd("Order history")}
      {model.empty
        ? E.blank((pagination?.currentPage ?? 1) > 1 ? { title: "No orders on this page" } : model.empty)
        : model.rows.map((row) => {
          const detail = <>{row.detail}{row.beers && <span className="block wrap-anywhere">{row.beers}</span>}</>;
          return (
            <div key={row.key} className="[&_[data-slot=item-content]]:min-w-0 [&_[data-slot=item-description]]:line-clamp-none">
              {row.verb
                ? E.row(linkRows ? <Link href={row.href} prefetch={rowLinkPrefetch(row.href)} className={ROW_LINK_COVER}>{row.title}</Link> : row.title, detail, <>{E.act(E.verb(row.verb, row.title), "primary", linkRows ? row.actionHref : undefined, undefined, undefined, "relative z-10")}{E.arrow(null)}</>, row.warning ? "w" : "")
                : E.nav(row.title, detail, row.warning ? "w" : "", undefined, linkRows ? row.href : undefined)}
            </div>
          );
        })}
      {E.info(<>{model.info}{model.breweryPhone && E.call(model.breweryPhone)}</>)}
      <HistoryNavigation {...pagination} />
    </>
  );
}

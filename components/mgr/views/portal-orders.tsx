// components/mgr/views/portal-orders.tsx — portal Order history. Live passes
// linkRows so verbs/nav are real links.
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";
import Link from "next/link";
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import type { PortalOrdersViewModel } from "@/lib/mgr/portal-orders-view";

export function PortalOrdersView({
  model,
  pagination,
  linkRows,
}: {
  pagination?: HistoryNavigationProps;
  model: PortalOrdersViewModel;
  /** Live list: Reorder and nav rows are links. */
  linkRows?: boolean;
}) {
  return (
    <>
      {E.hd("Order history")}
      {model.empty
        ? E.blank((pagination?.currentPage ?? 1) > 1 ? { title: "No orders on this page" } : model.empty)
        : model.rows.map((row) => (
          <Fragment key={row.key}>
            {row.verb
              ? E.row(linkRows ? <Link href={row.href} prefetch={rowLinkPrefetch(row.href)} className="underline underline-offset-4">{row.title}</Link> : row.title, row.detail, E.act(row.verb, "primary", linkRows ? row.actionHref : undefined), row.warning ? "w" : "")
              : E.nav(row.title, row.detail, row.warning ? "w" : "", undefined, linkRows ? row.href : undefined)}
          </Fragment>
        ))}
      {E.info(<>{model.info}{model.breweryPhone && E.call(model.breweryPhone)}</>)}
      <HistoryNavigation {...pagination} />
    </>
  );
}

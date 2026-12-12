// components/mgr/views/portal-invoices.tsx — Portal Invoice history. Live
// passes linkRows so every row opens its invoice (an unpaid row by its number
// and its total); inventory leaves Pay unlabeled. Rows come from toPortalInvoicesViewProps(portal_invoices).
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";
import Link from "next/link";
import { Fragment } from "react";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { E } from "@/components/mgr/e";
import type { PortalInvoicesViewModel } from "@/lib/mgr/portal-invoices-view";

/** A live row opens its invoice as Order history opens orders: an unpaid row's number and
 *  total are links, and any other row is one link with its total beside its status. */
function liveRow(row: PortalInvoicesViewModel["rows"][number]) {
  if (!row.unpaid) return E.nav(row.title, `${row.detail} · ${row.total}`, row.tone, undefined, row.href);
  const title = <Link href={row.href} prefetch={rowLinkPrefetch(row.href)} className="underline underline-offset-4">{row.title}</Link>;
  return E.row(title, row.detail, E.act(row.total, "info", row.href), row.tone);
}

export function PortalInvoicesView({
  model,
  pagination,
  linkRows,
}: {
  pagination?: HistoryNavigationProps;
  model: PortalInvoicesViewModel;
  /** Live list: every row opens its invoice; an unpaid row's total is a link too. Inventory draws Pay. */
  linkRows?: boolean;
}) {
  return (
    <>
      {E.hd("Invoices")}
      {model.empty
        ? E.blank(model.empty)
        : model.rows.map((row) => (
          <Fragment key={row.key}>
            {linkRows ? liveRow(row) : E.row(row.title, row.unpaid ? `${row.detail} · ${row.total}` : row.detail, row.unpaid ? E.act("Pay", "info") : row.total, row.tone)}
          </Fragment>
        ))}
      <HistoryNavigation {...pagination} />
    </>
  );
}

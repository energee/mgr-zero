// Portal invoice history: every live row is one link to its invoice.
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";
import { Fragment } from "react";
import { E } from "@/components/mgr/e";
import type { PortalInvoicesViewModel } from "@/lib/mgr/portal-invoices-view";

export function PortalInvoicesView({
  model,
  pagination,
  linkRows,
}: {
  pagination?: HistoryNavigationProps;
  model: PortalInvoicesViewModel;
  /** Live list: every row opens its invoice. */
  linkRows?: boolean;
}) {
  return (
    <>
      {E.hd("Invoices")}
      {model.empty
        ? E.blank((pagination?.currentPage ?? 1) > 1 ? { title: "No invoices on this page" } : model.empty)
        : model.rows.map((row) => (
          <Fragment key={row.key}>
            {E.nav(row.title, `${row.detail} · ${row.total}`, row.tone, undefined, linkRows ? row.href : undefined)}
          </Fragment>
        ))}
      <HistoryNavigation {...pagination} />
    </>
  );
}

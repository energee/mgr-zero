// Vendor names open details (#1586). Rows show status, typed and observed lead time, contract count and Edit.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { RecordTable } from "@/components/mgr/views/record-table";
import type { VendorsRowView, VendorsViewModel } from "@/lib/mgr/vendors-view";

export function VendorsView({
  model,
  header,
  controls,
  createAction,
  rowTrailing,
  footer,
  linkRows,
}: {
  model: VendorsViewModel;
  header?: ReactNode;
  /** The search strip (components/mgr/list-controls.tsx). */
  controls?: ReactNode;
  createAction?: ReactNode;
  rowTrailing?: (row: VendorsRowView) => ReactNode;
  footer?: ReactNode;
  /** Live: each name links to its vendor page. */
  linkRows?: boolean;
}) {
  return (
    <>
      {header ?? E.back("More", "Vendors", createAction !== undefined ? createAction : E.btn("Add vendor"), model.backHref)}
      {controls}
      {model.empty
        ? E.blank(model.empty)
        : <RecordTable
          // The action column needs no visible header: its button names the verb.
          headers={["Vendor", "Status", "Planning lead time", "Observed lead time", "Contracts", <span key="action" className="sr-only">Actions</span>]}
          align={["l", "l", "l", "l", "r", "l"]}
          rows={model.rows.map((row) => ({
            key: row.key,
            href: linkRows ? row.href : undefined,
            cells: [
              row.name, row.status, row.leadTime,
              row.observedHref && linkRows ? E.link(`${row.observed} · Check dates`, row.observedHref) : row.observed,
              row.contracts,
              <span key="action">{rowTrailing ? rowTrailing(row) : E.act("Edit")}</span>,
            ],
          }))}
        />}
      {footer ?? (
        <>
          {E.nav("Materials", model.materials)}
          {E.nav("Contracts", model.contracts)}
        </>
      )}
    </>
  );
}

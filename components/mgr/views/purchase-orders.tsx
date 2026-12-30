// components/mgr/views/purchase-orders.tsx — Purchase orders list. Live supplies
// actions, links and the Status pick (`filter`); the shared model draws the list
// and Work chips.
import { Fragment, type ReactNode } from "react";
import { E, ROW_LINK_COVER } from "@/components/mgr/e";
import type { PurchaseOrdersRowView, PurchaseOrdersViewModel } from "@/lib/mgr/purchase-orders-view";
import { WorkKindTabs } from "@/components/mgr/views/work-kind-tabs";

export function PurchaseOrdersView({
  model,
  createAction,
  workHrefs,
  filter,
}: {
  model: PurchaseOrdersViewModel;
  createAction?: ReactNode;
  workHrefs?: Record<string, string>;
  /** The Status pick above the rows. */
  filter?: ReactNode;
}) {
  return (
    <>
      {E.hd(model.title, createAction)}
      <WorkKindTabs chips={model.workChips} current={model.workChips[model.workChipIndex]} hrefs={workHrefs} />
      {filter && <div className="md:w-64">{filter}</div>}
      {model.empty ? E.blank(model.empty) : <PurchaseOrderRows rows={model.rows} />}
    </>
  );
}

/** The order rows: an open order's next action covers its row, a closed one is
 *  a plain link. The list and one vendor's page (#1586) both draw these. */
export function PurchaseOrderRows({ rows }: { rows: PurchaseOrdersRowView[] }) {
  return rows.map((row) => (
    <Fragment key={row.key}>
      {row.verb
        ? E.row(row.title, row.overdue ? <>{E.status("Overdue", "w")} {row.detail}</> : row.detail, E.act(<>{row.verb}<span className="sr-only"> {row.title}</span></>, row.tone, row.href, undefined, undefined, ROW_LINK_COVER), row.warning ? "w" : "")
        : E.nav(row.title, row.detail, row.warning ? "w" : "", undefined, row.href)}
    </Fragment>
  ));
}

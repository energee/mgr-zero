// components/mgr/views/materials-on-hand.tsx — Materials on hand, drawn by the
// shared RecordTable (#1516): name, type, on hand, lot tracking and status, then Edit
// (the material's definition) beside Count (stock at one bin). No material
// page exists, so the name is plain text. The live page passes MaterialForm and
// CountForm as rowEdit and rowCount, and CountForm as countSheet (every listed
// material in one bin, #1583).
import type { ReactNode } from "react";
import Link from "next/link";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { E } from "@/components/mgr/e";
import { RecordTable } from "@/components/mgr/views/record-table";
import type { MaterialsOnHandRowView, MaterialsOnHandViewModel } from "@/lib/mgr/materials-on-hand-view";

export function MaterialsOnHandView({
  model,
  header,
  controls,
  createAction,
  countSheet,
  rowEdit,
  rowCount,
}: {
  model: MaterialsOnHandViewModel;
  header?: ReactNode;
  /** The search strip (components/mgr/list-controls.tsx). */
  controls?: ReactNode;
  createAction?: ReactNode;
  /** Count sheet beside Add material; drawn only when materials are listed. */
  countSheet?: ReactNode;
  rowEdit?: (row: MaterialsOnHandRowView) => ReactNode;
  rowCount?: (row: MaterialsOnHandRowView) => ReactNode;
}) {
  return (
    <>
      {header ?? E.back("Beer", "Materials on hand", <div className="flex flex-wrap gap-2">
        {!model.empty && (countSheet !== undefined ? countSheet : E.btn("Count sheet", "g"))}
        {createAction !== undefined ? createAction : E.btn("Add material")}
      </div>, model.backHref)}
      {controls}
      {model.empty
        ? E.blank(model.empty, undefined, model.purchaseOrdersHref ? E.act("Purchase orders", "primary", model.purchaseOrdersHref) : undefined)
        : <RecordTable
          // The action column needs no visible header: its buttons name the verbs.
          headers={["Material", "Type", "On hand", "Lot-tracked", "Status", <span key="actions" className="sr-only">Actions</span>]}
          align={["l", "l", "r", "l", "l", "l"]}
          rows={model.rows.map((row) => ({
            key: row.key,
            href: null,
            cells: [
              row.name, row.type, row.onHand,
              row.lotDetails ? <details key="lots" className="max-w-64 whitespace-normal wrap-anywhere">
                <summary className="cursor-pointer font-medium underline underline-offset-4">{row.lots}</summary>
                {row.lotDetails.map(lot => <div key={lot.id} className="py-1">
                  {lot.href ? <Link href={lot.href} prefetch={rowLinkPrefetch(lot.href)} className="underline whitespace-nowrap">{lot.code}</Link> : <span className="whitespace-nowrap">{lot.code}</span>}
                  <p className="text-sm text-muted-foreground">{lot.detail}</p>
                </div>)}
              </details> : row.lots,
              row.status,
              <span key="actions" className="flex gap-2">
                {rowEdit ? rowEdit(row) : E.act("Edit")}
                {rowCount ? rowCount(row) : E.act("Count", "info")}
              </span>,
            ],
            sort: [row.name, row.type, row.onHandSort, row.lots, row.status, null],
          }))}
        />}
    </>
  );
}

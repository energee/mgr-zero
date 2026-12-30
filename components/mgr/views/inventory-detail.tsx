import type { ReactNode } from "react";
import { sentenceCase } from "@/lib/mgr/labels";
import { E } from "@/components/mgr/e";
import { countsOn, movementTypeLabel, opensSource, type InventoryDetailViewModel, type InventoryMovement } from "@/lib/mgr/inventory-detail-view";
import { formatDateTime } from "@/lib/date-format";
import { bblFixed } from "@/lib/volume";
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";

/** Record movement requires permission. Name the source document unless movementAction already links to it. */
export function InventoryDetailView({ model, headerAction, movementAction, footer, pagination }: {
  model: InventoryDetailViewModel; headerAction?: ReactNode; movementAction?: (movement: InventoryMovement) => ReactNode; footer?: ReactNode; pagination?: HistoryNavigationProps;
}) {
  return <>
    {E.back("Finished goods", model.sku.name, headerAction !== undefined ? headerAction : E.btn("Record movement"), model.backHref)}
    {!model.sku.active && E.fld("Status", "Inactive · history retained")}
    {E.num(String(model.available), `Available · ${model.onHandTotal} on hand${model.onTap ? ` · ${model.onTap} on tap` : ""} · ${model.allocated} allocated`)}
    {E.ttl("On hand by location")}
    {model.onHand.length ? model.onHand.map(row => <div key={row.location_id} className="[&_[data-slot=item-description]]:line-clamp-none">{E.row(row.locations?.name ?? row.location_id, row.detail, String(row.qty))}</div>) : E.blank("No inventory recorded yet")}
    {E.ttl("Movement history")}
    {model.movements.length ? model.movements.map(m => <div key={m.id} id={`movement-${m.id}`}>
      {E.row(`${Number(m.qty) > 0 ? "+" : ""}${m.qty} · ${movementTypeLabel(m)}`, "", movementAction?.(m), "", undefined, <>
        {/* A lot code never breaks at its hyphens on a phone. */}
        <p className="text-sm">{m.locations?.name ?? "—"} · {m.bins?.name ?? "—"} · {m.lot_id ? <span className="whitespace-nowrap">{m.lots?.code ?? "—"}</span> : "Untracked"} · {bblFixed(m.bbl)}{m.tax_treatment ? ` · ${sentenceCase(m.tax_treatment)}` : ""}{m.dest_state ? ` · ${m.dest_state}` : ""}</p>
        <p className="text-xs text-muted-foreground">{formatDateTime(m.created_at, model.timeZone)}{countsOn(m, model.timeZone)}{m.note ? ` · ${m.note}` : ""}{m.ref_label && !(movementAction && opensSource(m, model.canOpenRuns)) ? ` · ${m.ref_label}` : ""}</p>
      </>)}
    </div>) : E.blank("No movements recorded yet")}
    {pagination && <HistoryNavigation {...pagination} />}
    {footer}
  </>;
}

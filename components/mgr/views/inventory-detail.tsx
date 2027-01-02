import type { ReactNode } from "react";
import Link from "next/link";
import type { StaffRole } from "@/lib/commands/registry";
import { canOpen } from "@/lib/mgr/nav";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { sentenceCase } from "@/lib/mgr/labels";
import { E } from "@/components/mgr/e";
import { countsOn, movementTypeLabel, opensSource, type InventoryDetailViewModel, type InventoryMovement } from "@/lib/mgr/inventory-detail-view";
import { formatDateTime } from "@/lib/date-format";
import { bblFixed } from "@/lib/volume";
import { HistoryNavigation, type HistoryNavigationProps } from "./history-navigation";

/** Record movement requires permission. Name the source document unless movementAction already links to it. */
export function InventoryDetailView({ model, headerAction, movementAction, footer, pagination, roles = [] }: {
  model: InventoryDetailViewModel; headerAction?: ReactNode; movementAction?: (movement: InventoryMovement, name: string) => ReactNode; footer?: ReactNode; pagination?: HistoryNavigationProps; roles?: readonly StaffRole[];
}) {
  return <>
    {E.back("Finished goods", model.sku.name, headerAction !== undefined ? headerAction : E.btn("Record movement"), model.backHref)}
    {!model.sku.active && E.fld("Status", "Inactive · history retained")}
    {E.num(String(model.available), `Available · ${model.onHandTotal} on hand${model.onTap ? ` · ${model.onTap} on tap` : ""} · ${model.allocated} allocated`)}
    {E.ttl("On hand by location")}
    {model.onHand.length ? model.onHand.map(row => <div key={row.location_id} className="[&_[data-slot=item-description]]:line-clamp-none">{E.row(row.locations?.name ?? row.location_id, row.detail, String(row.qty))}</div>) : E.blank("No inventory recorded yet")}
    {E.ttl("Movement history")}
    {model.movements.length ? model.movements.map((m, index) => {
      const title = `${Number(m.qty) > 0 ? "+" : ""}${m.qty} · ${movementTypeLabel(m)}`;
      const time = formatDateTime(m.created_at, model.timeZone);
      // Even identical movements recorded together have distinct positions in the history.
      const position = ((pagination?.currentPage ?? 1) - 1) * (pagination?.limit ?? 0) + index + 1;
      let lotCode: ReactNode = "Untracked";
      if (m.lot_id) {
        const href = `/compliance/lots/${m.lot_id}`;
        lotCode = canOpen(roles, href)
          ? <Link className="underline whitespace-nowrap" href={href} prefetch={rowLinkPrefetch(href)}>{m.lots?.code ?? "—"}</Link>
          : <span className="whitespace-nowrap">{m.lots?.code ?? "—"}</span>;
      }
      return <div key={m.id} id={`movement-${m.id}`}>
      {E.row(title, "", movementAction?.(m, `${title} · ${m.locations?.name ?? m.location_id} · ${time} · row ${position}`), "", undefined, <>
        {/* A lot code never breaks at its hyphens on a phone. */}
        <p className="text-sm">{m.locations?.name ?? "—"} · {m.bins?.name ?? "—"} · {lotCode} · {bblFixed(m.bbl)}{m.tax_treatment ? ` · ${sentenceCase(m.tax_treatment)}` : ""}{m.dest_state ? ` · ${m.dest_state}` : ""}</p>
        <p className="text-xs text-muted-foreground">{time}{countsOn(m, model.timeZone)}{m.note ? ` · ${m.note}` : ""}{m.ref_label && !(movementAction && opensSource(m, model.canOpenRuns)) ? ` · ${m.ref_label}` : ""}</p>
      </>)}
    </div>;
    }) : E.blank("No movements recorded yet")}
    {pagination && <HistoryNavigation {...pagination} />}
    {footer}
  </>;
}

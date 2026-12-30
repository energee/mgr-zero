// components/mgr/views/run-closed.tsx — a closed run's planned facts and close day, committed lot, actual output, count correction history and material history;
// first, when its tank holds only a small heel, the prompt with the Complete batch slot.
import type { ReactNode } from "react";
import Link from "next/link";
import type { StaffRole } from "@/lib/commands/registry";
import { canOpen } from "@/lib/mgr/nav";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { PackagingMaterialHistory, PackagingMaterialCorrection } from "./packaging-materials";
import { E } from "@/components/mgr/e";
import { formatDate } from "@/lib/date-format";
import { bblExact } from "@/lib/volume";
import { packagingBalance } from "@/lib/mgr/close-packaging-run-view";
import { packagedBbl } from "@/lib/mgr/packaging-runs-view";
import type { RunClosedViewModel } from "@/lib/mgr/run-closed-view";

export type { RunClosedViewModel };

export function RunClosedView({
  model,
  action,
  complete,
  roles = [],
}: {
  model: RunClosedViewModel;
  roles?: readonly StaffRole[];
  action?: ReactNode | null;
  /** Complete batch for the run's batch, drawn under model.heel. */
  complete?: ReactNode;
}) {
  const lotHref = model.lot ? `/compliance/lots/${model.lot.id}` : undefined;
  let lotCode: ReactNode = "Not recorded";
  if (model.lot) {
    lotCode = lotHref && canOpen(roles, lotHref)
      ? <Link className="underline whitespace-nowrap" href={lotHref} prefetch={rowLinkPrefetch(lotHref)}>{model.lot.code}</Link>
      : <span className="whitespace-nowrap">{model.lot.code}</span>;
  }
  return (
    <>
      {E.back(model.backTo ?? "Packaging", <span className="flex flex-wrap items-center gap-2">{model.title}{E.status(model.state)}</span>, undefined, model.backHref)}
      {model.heel ? <>{E.info(model.heel)}{complete}</> : null}
      {E.fld("Source", model.source)}
      {E.fld("Planned", formatDate(model.plannedOn))}
      {E.fld("Closed", formatDate(model.closedAt, model.timeZone))}
      {model.bblDrawn !== undefined ? E.fld("Barrels drawn", model.bblDrawn === null ? "Not recorded" : bblExact(model.bblDrawn, 3)) : null}
      {model.outputs ? E.info(packagingBalance(packagedBbl(model.outputs), model.bblDrawn)) : null}
      {model.lot !== undefined ? <>
        {E.fld("Lot", lotCode)}
        {model.lot ? E.fld("Packaged on", formatDate(model.lot.packaged_on)) : null}
        {model.lot?.best_by ? E.fld("Best by", formatDate(model.lot.best_by)) : null}
      </> : null}
      {model.outputs ? <>
        {E.ttl("Actual outputs")}
        {model.outputs.length ? <>
          <div className="hidden md:block">{E.tbl(["SKU", "Actual quantity"], model.outputs.map(row => [
            row.sku_name ?? row.sku_id, row.qty_actual === null ? "Not recorded" : row.qty_actual,
          ]), ["l", "r"])}</div>
          <div className="flex flex-col gap-3 md:hidden">{model.outputs.map(row => <section key={row.sku_id} className="min-w-0 rounded-lg border p-3 wrap-anywhere">
            {E.ttl(row.sku_name ?? row.sku_id)}
            {E.fld("Recorded units", row.qty_actual === null ? "Not recorded" : row.qty_actual.toLocaleString("en-US"))}
          </section>)}</div>
        </> : E.info("No outputs recorded.")}
      </> : null}
      {model.countHistory?.length ? <>
        {E.ttl("Count history")}
        {model.countHistory.map(record => <section key={record.id} className="flex min-w-0 flex-col gap-2 wrap-anywhere">
          {E.fld("Corrected", formatDate(record.created_at, model.timeZone))}
          {E.fld("Reason", record.reason)}
          {E.fld("Barrels drawn · before → after", `${bblExact(record.previous_bbl_drawn, 3)} → ${bblExact(record.replacement_bbl_drawn, 3)}`)}
          {record.previous_outputs.map(previous => <div key={previous.sku_id}>
            {E.fld(`${model.outputs?.find(output => output.sku_id === previous.sku_id)?.sku_name ?? previous.sku_id} · before → after`,
              `${previous.qty_actual.toLocaleString("en-US")} → ${(record.replacement_outputs.find(output => output.sku_id === previous.sku_id)?.qty_actual ?? 0).toLocaleString("en-US")}`)}
          </div>)}
        </section>)}
      </> : null}
      {model.records ? <PackagingMaterialHistory records={model.records} timeZone={model.timeZone} /> : null}
      {model.correction ? <PackagingMaterialCorrection {...model.correction} /> : null}
      {action}
    </>
  );
}

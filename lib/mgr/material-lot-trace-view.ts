// lib/mgr/material-lot-trace-view.ts — pure material recall display model.
import { formatDate } from "@/lib/date-format";
import { bblFixed } from "@/lib/volume";
import { batNo, runNo } from "./doc-no";
import { toPendingBrewTurnRows, toRecipientViews, type LotTraceRecipientView, type LotTraceRowView, type LotTraceSnapshot, type PendingBrewTurn } from "./lot-trace-view";
import { sentenceCase } from "./labels";
import type { StaffRole } from "@/lib/commands/registry";
import { canOpen } from "./nav";
import type { RecipientMovement } from "./lot-trace-view";

export type MaterialLotTraceSnapshot = {
  lot: { id: string; code: string; material: string; unit: string; vendor: string | null; received_on: string | null; best_by: string | null };
  on_hand: number;
  pending_turns: PendingBrewTurn[];
  used: { id: string; qty: number; at: string; stage: string; batch_id: string | null; run_id: string | null }[];
  batches: { id: string; batch_no: number; brewed_on: string | null; closed_at: string | null }[];
  tanks: { occupancy_id: string; batch_id: string; batch_no: number; vessel: string; bbl: number; packaging_pending_on: string | null }[];
  runs: { id: string; run_no: number; closed_at: string | null }[];
  lots: { id: string; code: string; packaged_on: string; brand: string }[];
  movements: RecipientMovement[];
  recipients: LotTraceSnapshot["recipients"];
  unlinked_qty: number;
  warning: string;
};
export type MaterialLotTraceViewModel = {
  title: string; detail: string; balance: string; backHref?: string;
  pendingTurns: LotTraceRowView[];
  tanks: LotTraceRowView[];
  uses: { id: string; title: string; detail: string; href?: string }[];
  lots: { id: string; title: string; detail: string; href?: string }[];
  recipients: LotTraceRecipientView[]; note: string;
};

/** `timeZone` is breweries.timezone: a use is dated by the brewery's day, not its UTC prefix (#442). */
export function toMaterialLotTraceViewProps(snapshot: MaterialLotTraceSnapshot, timeZone: string, backHref?: string, roles: readonly StaffRole[] = []): MaterialLotTraceViewModel {
  const batches = new Map(snapshot.batches.map(batch => [batch.id, batch]));
  const runs = new Map(snapshot.runs.map(run => [run.id, run]));
  return {
    title: snapshot.lot.code, backHref,
    pendingTurns: toPendingBrewTurnRows(snapshot.pending_turns),
    tanks: snapshot.tanks.map(tank => ({
      key: tank.occupancy_id,
      title: `${batNo(tank.batch_no)} · ${tank.vessel}`,
      detail: tank.packaging_pending_on ? "Emptied, awaiting packaging counts" : undefined,
      trailing: bblFixed(tank.bbl),
    })),
    detail: [snapshot.lot.material, snapshot.lot.vendor, snapshot.lot.received_on && `received ${formatDate(snapshot.lot.received_on)}`].filter(Boolean).join(" · "),
    balance: `${Number(snapshot.on_hand)} ${snapshot.lot.unit} recorded on hand`,
    uses: snapshot.used.map(use => {
      const href = use.batch_id ? `/batches/${use.batch_id}` : use.run_id ? `/packaging/${use.run_id}` : undefined;
      return {
        id: use.id,
        href: backHref && href && canOpen(roles, href) ? href : undefined,
        title: use.batch_id ? batNo(batches.get(use.batch_id)!.batch_no) : use.run_id ? runNo(runs.get(use.run_id)!.run_no) : "Unlinked consumption",
        detail: [ `${Number(use.qty)} ${snapshot.lot.unit}`, sentenceCase(use.stage), formatDate(use.at, timeZone),
          use.batch_id && batches.get(use.batch_id)!.closed_at ? "Completed" : null,
        ].filter(Boolean).join(" · "),
      };
    }),
    lots: snapshot.lots.map(lot => ({ id: lot.id, title: lot.code, detail: `${lot.brand} · packaged ${formatDate(lot.packaged_on)}`, href: backHref ? `/compliance/lots/${lot.id}` : undefined })),
    recipients: toRecipientViews(snapshot.recipients, backHref, snapshot.movements),
    note: snapshot.warning + (Number(snapshot.unlinked_qty) > 0 ? ` ${snapshot.unlinked_qty} ${snapshot.lot.unit} of recorded consumption has no batch or run link.` : ""),
  };
}

// lib/mgr/transfers-view.ts — view-model for the Transfers list (list_stock_transfers).
import type { EmptyState } from "./empty-state";
import { plural } from "./plural";
import { trfNo } from "./doc-no";
import { sentenceCase } from "./labels";
import { WORK_CHIPS } from "./work-view";
import { stockTransferWorkflow } from "./fulfillment-workflow";
import { hasAnyRole } from "./roles";

export type TransfersRowView = {
  key: string;
  title: string;
  detail: string;
  href: string;
  verb?: string;
  tone?: "info" | "success";
  warning: boolean;
};

export type TransfersViewModel = {
  title: string;
  rows: TransfersRowView[];
  empty?: EmptyState;
  workChips: string[];
  workChipIndex: number;
};

export type TransfersRowSnapshot = {
  id: string;
  transfer_no: number | null;
  status: string;
  from_name: string;
  to_name: string;
  line_count: number;
};

export type TransfersSnapshot = {
  transfers: TransfersRowSnapshot[];
  roles?: readonly string[];
};

export function toTransfersViewProps({ transfers, roles }: TransfersSnapshot): TransfersViewModel {
  const canReceive = roles === undefined || hasAnyRole(roles, ["admin", "warehouse"]);
  return {
    title: "Transfers",
    empty: transfers.length === 0 ? { title: "No transfers yet: New transfer moves stock between locations" } : undefined,
    workChips: WORK_CHIPS,
    workChipIndex: 2,
    rows: transfers.map((t) => {
      const verb = stockTransferWorkflow(t.status).actions?.find(action => action.command === "receive_stock_transfer");
      const open = t.status !== "received" && t.status !== "cancelled";
      return {
        key: t.id,
        title: trfNo(t.transfer_no),
        detail: `${t.from_name} to ${t.to_name} · ${plural(t.line_count, "line")} · ${sentenceCase(t.status)}`,
        href: `/transfers/${t.id}`,
        verb: canReceive ? verb?.label : undefined,
        tone: canReceive && verb ? "success" : undefined,
        warning: open,
      };
    }),
  };
}

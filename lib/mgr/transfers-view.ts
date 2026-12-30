// lib/mgr/transfers-view.ts — view-model for the Transfers list (list_stock_transfers).
import { formatDate } from "@/lib/date-format";
import type { EmptyState } from "./empty-state";
import { plural } from "./plural";
import { trfNo } from "./doc-no";
import { sentenceCase } from "./labels";
import { WORK_CHIPS } from "./work-view";
import { stockTransferPolicy } from "./fulfillment-workflow";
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
  sku?: string;
  created_at: string;
  received_at: string | null;
};

export type TransfersSnapshot = {
  timeZone: string;
  transfers: TransfersRowSnapshot[];
  roles?: readonly string[];
};

export function singleTransferSku(lines: { sku_id: string | null }[], labels: ReadonlyMap<string, string>) {
  const skuId = lines.length === 1 ? lines[0].sku_id : null;
  return skuId ? labels.get(skuId) : undefined;
}

export function toTransfersViewProps({ transfers, roles, timeZone }: TransfersSnapshot): TransfersViewModel {
  const canReceive = roles === undefined || hasAnyRole(roles, ["admin", "warehouse"]);
  return {
    title: "Transfers",
    empty: transfers.length === 0 ? { title: "No transfers yet: New transfer moves stock between locations" } : undefined,
    workChips: WORK_CHIPS,
    workChipIndex: 2,
    rows: transfers.map((t) => {
      const policy = stockTransferPolicy(t.status);
      const status = t.received_at
        ? `Received ${formatDate(t.received_at, timeZone)}`
        : `${sentenceCase(t.status)} · Created ${formatDate(t.created_at, timeZone)}`;
      return {
        key: t.id,
        title: trfNo(t.transfer_no),
        detail: `${t.from_name} to ${t.to_name} · ${t.sku ?? plural(t.line_count, "line")} · ${status}`,
        href: `/transfers/${t.id}`,
        verb: canReceive && policy.canReceive ? "Receive" : undefined,
        tone: canReceive && policy.canReceive ? "success" : undefined,
        warning: policy.open,
      };
    }),
  };
}

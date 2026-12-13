// lib/mgr/transfer-detail-view.ts — view-model for Transfer detail (get_stock_transfer).
import { trfNo } from "./doc-no";
import { sentenceCase } from "./labels";
import { stockTransferWorkflow } from "./fulfillment-workflow";
import { hasAnyRole } from "./roles";
import { isNumber, numberNotationError, toTicks } from "./quantity-input";

export type TransferDetailLineView = {
  key: string;
  title: string;
  detail: string;
  qty: string;
};

export type TransferSourceLine = {
  id: string;
  qty: number;
  step: number;
  sources: { lotId: string | null; name: string; lotCode: string | null; qty: number }[];
};

export type TransferReceiveLine = {
  lineId: string;
  sources: { lotId: string | null; qty: number }[];
};

export type TransferDetailViewModel = {
  backHref?: string;
  title: string;
  from: string;
  to: string;
  status: string;
  note?: string;
  lines: TransferDetailLineView[];
  sources?: TransferSourceLine[];
  received: boolean;
  /** Also when Cancel transfer is offered: until received or cancelled (#578). */
  nextVerb?: string;
  cancelBlockedReason?: string;
  cancelReason?: string;
};

export type TransferDetailSnapshot = {
  transfer: {
    id: string;
    transfer_no: number | null;
    status: string;
    note?: string | null;
    cancel_reason?: string | null;
    from_name: string;
    to_name: string;
    deliveries?: { delivered_at: string | null }[];
  };
  lines: {
    id: string;
    name: string;
    from_bin: string;
    to_bin: string;
    qty: number;
    unit: string;
    qty_picked?: number | null;
  }[];
  sources?: TransferSourceLine[];
  backHref?: string;
  roles?: readonly string[];
};

export function toTransferDetailViewProps({ transfer, lines, sources, backHref, roles }: TransferDetailSnapshot): TransferDetailViewModel {
  const received = transfer.status === "received";
  const workflow = stockTransferWorkflow(transfer.status, transfer.deliveries?.some(stop => !stop.delivered_at));
  const canAct = roles === undefined || hasAnyRole(roles, ["admin", "warehouse"]);
  const cancelBlocked = workflow.actions?.find(action => action.command === "cancel_stock_transfer")?.blockedBy;
  return {
    backHref: backHref ?? "/transfers",
    title: trfNo(transfer.transfer_no),
    from: transfer.from_name,
    to: transfer.to_name,
    status: sentenceCase(transfer.status),
    note: transfer.note ?? undefined,
    received,
    sources,
    nextVerb: canAct ? workflow.actions?.find(action => action.command === "receive_stock_transfer")?.label : undefined,
    cancelBlockedReason: cancelBlocked ? workflow.recovery : undefined,
    cancelReason: transfer.cancel_reason ?? undefined,
    lines: lines.map((l) => ({
      key: l.id,
      title: l.name,
      detail: `${l.from_bin} to ${l.to_bin}`,
      qty: l.qty_picked == null ? `${l.qty} ${l.unit}` : `${l.qty_picked} of ${l.qty} ${l.unit}`,
    })),
  };
}

/** One receive source's quantity: what was typed, else the whole picked
 *  quantity when the line has a single source (nothing to split), else blank. */
export const transferSourceQty = (typed: string | undefined, sourceCount: number, picked: number): string =>
  typed ?? (sourceCount === 1 ? String(picked) : "");

/** Reject invalid source entries before omitting unused lots from the receipt. */
export function transferReceiveReason(lines: TransferSourceLine[], quantities: Record<string, Record<string, string>>): string | null {
  for (const line of lines) {
    let total = 0;
    const decimals = line.step === 0.0001 ? 4 : 2;
    for (const source of line.sources) {
      const text = transferSourceQty(quantities[line.id]?.[source.lotId ?? ""], line.sources.length, line.qty);
      if (text.trim() === "") continue;
      const notation = numberNotationError(text);
      if (notation) return notation;
      const qty = Number(text);
      const places = text.trim().split(".")[1]?.replace(/0+$/, "").length ?? 0;
      if (!isNumber(text) || qty < 0 || places > decimals) return `Enter nonnegative quantities with at most ${decimals} decimal places.`;
      if (qty > source.qty) return `${source.name}: only ${source.qty} is available from this source.`;
      total += toTicks(qty);
    }
    if (total !== toTicks(line.qty)) return `Choose sources totaling ${line.qty} for every line.`;
  }
  return null;
}

/** Preserve source identity while omitting lots that contribute no stock. */
export function transferReceiveSources(lines: TransferSourceLine[], quantities: Record<string, Record<string, string>>): TransferReceiveLine[] {
  return lines.map(line => ({
    lineId: line.id,
    sources: line.sources.map(source => ({
      lotId: source.lotId,
      qty: Number(transferSourceQty(quantities[line.id]?.[source.lotId ?? ""], line.sources.length, line.qty)),
    })).filter(source => source.qty > 0),
  }));
}

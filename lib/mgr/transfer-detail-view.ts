// lib/mgr/transfer-detail-view.ts — view-model for Transfer detail (get_stock_transfer).
import { formatDate } from "@/lib/date-format";
import { trfNo } from "./doc-no";
import { sentenceCase } from "./labels";
import { stockTransferPolicy } from "./fulfillment-workflow";
import { hasAnyRole } from "./roles";
import { fromTicks, isNumber, numberNotationError, toTicks } from "./quantity-input";

export type TransferDetailLineView = {
  key: string;
  title: string;
  detail: string;
  qty: string;
};

export type TransferSourceLine = {
  id: string;
  /** What can be received: the pick, or the requested quantity while there is none. */
  qty: number;
  /** What the transfer asked for: the most a pick may be. */
  requested: number;
  step: number;
  sources: { lotId: string | null; name: string; lotCode: string | null; qty: number }[];
};

export type TransferReceiveLine = {
  lineId: string;
  qty: number;
  sources: { lotId: string | null; qty: number }[];
};

export type TransferDetailViewModel = {
  backHref?: string;
  title: string;
  from: string;
  to: string;
  status: string;
  created: string;
  receivedOn?: string;
  note?: string;
  lines: TransferDetailLineView[];
  sources?: TransferSourceLine[];
  received: boolean;
  /** Received, with less on some line than it asked for. */
  receivedShort: boolean;
  /** Also when Cancel transfer is offered: until received or cancelled (#578). */
  nextVerb?: string;
  cancelBlockedReason?: string;
  cancelReason?: string;
};

export type TransferDetailSnapshot = {
  timeZone: string;
  transfer: {
    created_at: string;
    received_at: string | null;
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
    /** What the receipt moved, once received; null when the ledger cannot tell this line from another. */
    qty_received?: number | null;
  }[];
  sources?: TransferSourceLine[];
  backHref?: string;
  roles?: readonly string[];
};

export function toTransferDetailViewProps({ transfer, lines, sources, backHref, roles, timeZone }: TransferDetailSnapshot): TransferDetailViewModel {
  const received = transfer.status === "received";
  const policy = stockTransferPolicy(transfer.status, transfer.deliveries?.some(stop => !stop.delivered_at));
  const canAct = roles === undefined || hasAnyRole(roles, ["admin", "warehouse"]);
  return {
    backHref: backHref ?? "/transfers",
    title: trfNo(transfer.transfer_no),
    from: transfer.from_name,
    to: transfer.to_name,
    status: sentenceCase(transfer.status),
    created: formatDate(transfer.created_at, timeZone),
    receivedOn: transfer.received_at ? formatDate(transfer.received_at, timeZone) : undefined,
    note: transfer.note ?? undefined,
    received,
    receivedShort: lines.some(l => notReceived(l) > 0),
    sources,
    nextVerb: canAct && policy.canReceive ? "Receive" : undefined,
    cancelBlockedReason: policy.cancelBlockedBy ? policy.recovery : undefined,
    cancelReason: transfer.cancel_reason ?? undefined,
    lines: lines.map((l) => {
      const unknown = l.qty_received === null;
      const moved = unknown ? null : l.qty_received ?? l.qty_picked;
      const missing = notReceived(l);
      return {
        key: l.id,
        title: l.name,
        detail: `${l.from_bin} to ${l.to_bin}${missing > 0 ? ` · ${missing} not received` : ""}${unknown ? " · received quantity not known" : ""}`,
        qty: moved == null ? `${l.qty} ${l.unit}` : `${moved} of ${l.qty} ${l.unit}`,
      };
    }),
  };
}

/** How much of a received line never moved; zero before the receipt, or when that is not known. */
const notReceived = (line: TransferDetailSnapshot["lines"][number]): number =>
  line.qty_received == null ? 0 : fromTicks(toTicks(line.qty) - toTicks(line.qty_received));

/** One receive source's quantity: what was typed, else the whole picked
 *  quantity when the line has a single source (nothing to split), else blank. */
export const transferSourceQty = (typed: string | undefined, sourceCount: number, picked: number): string =>
  typed ?? (sourceCount === 1 ? String(picked) : "");

type TypedSources = Record<string, string>;

const sourceText = (line: TransferSourceLine, typed: TypedSources | undefined, lotId: string | null): string =>
  transferSourceQty(typed?.[lotId ?? ""], line.sources.length, line.qty);

/** What the line's sources add up to, or null while every source is blank: blank is unfinished, not zero. */
function transferLineTotal(line: TransferSourceLine, typed: TypedSources | undefined): number | null {
  const filled = line.sources.map(source => sourceText(line, typed, source.lotId)).filter(isNumber);
  return filled.length ? fromTicks(filled.reduce((ticks, text) => ticks + toTicks(Number(text)), 0)) : null;
}

/** The sentence above a line's sources: how much is being received, and where any shortfall stays.
 *  With `canRaisePick`, a line picked short also names what was requested, which Add to route still accepts. */
export function transferLineStatus(line: TransferSourceLine, typed: TypedSources | undefined, canRaisePick = false): string {
  const total = transferLineTotal(line, typed);
  const twoLimits = canRaisePick && line.qty < line.requested;
  if (total === null) return twoLimits ? `Enter up to ${line.qty} to receive, or up to ${line.requested} to add to a route.` : `Enter up to ${line.qty} from these sources.`;
  const short = fromTicks(toTicks(line.qty) - toTicks(total));
  if (twoLimits && short < 0) return `${total} entered: ${line.qty} picked, ${line.requested} requested.`;
  return `Receiving ${total} of ${line.qty}${twoLimits ? ` picked, ${line.requested} requested` : ""}.${short > 0 ? ` The other ${short} stay recorded in the source bin.` : ""}`;
}

/** Why the receipt cannot be sent yet, or null. A line may take less than its `limit`, never more:
 *  what it can receive, or for a new pick what it asked for. */
export function transferReceiveReason(lines: TransferSourceLine[], quantities: Record<string, TypedSources>, limit: "qty" | "requested" = "qty"): string | null {
  for (const line of lines) {
    for (const source of line.sources) {
      const text = sourceText(line, quantities[line.id], source.lotId);
      if (text.trim() === "") continue;
      const notation = numberNotationError(text);
      if (notation) return notation;
      const qty = Number(text);
      const places = text.trim().split(".")[1]?.replace(/0+$/, "").length ?? 0;
      if (line.step === 1 && places > 0) return "Enter whole kegs.";
      const decimals = line.step === 0.0001 ? 4 : 2;
      if (!isNumber(text) || qty < 0 || places > decimals) return `Enter nonnegative quantities with at most ${decimals} decimal places.`;
      if (qty > source.qty) return `${source.name}: only ${source.qty} is available from this source.`;
    }
    const total = transferLineTotal(line, quantities[line.id]);
    if (total === null && line.qty > 0) return "Enter a quantity on every line. Enter 0 where nothing is received.";
    if (total !== null && toTicks(total) > toTicks(line[limit])) return `${line.sources[0].name}: enter at most ${line[limit]} in total.`;
  }
  if (lines.every(line => !transferLineTotal(line, quantities[line.id]))) return "Nothing would be received. Cancel the transfer instead.";
  return null;
}

/** Why the transfer cannot go on a route as entered, or null. Before departure the entries become the pick.
 *  In transit (`pickFixed`) the pick can no longer change, so a typed quantity that differs from it would be lost. */
export function transferRouteReason(lines: TransferSourceLine[], quantities: Record<string, TypedSources>, pickFixed: boolean): string | null {
  if (!pickFixed) return transferReceiveReason(lines, quantities, "requested");
  for (const line of lines) {
    const typed = Object.values(quantities[line.id] ?? {}).some(text => text.trim());
    if (typed && transferLineTotal(line, quantities[line.id]) !== line.qty) return `${line.sources[0].name}: ${line.qty} already left on a route. Enter any difference when you receive it.`;
  }
  return null;
}

/** Each line's total and the lots it comes from, leaving out lots that contribute no stock. */
export function transferReceiveSources(lines: TransferSourceLine[], quantities: Record<string, TypedSources>): TransferReceiveLine[] {
  return lines.map(line => ({
    lineId: line.id,
    qty: transferLineTotal(line, quantities[line.id]) ?? 0,
    sources: line.sources
      .map(source => ({ lotId: source.lotId, qty: Number(sourceText(line, quantities[line.id], source.lotId)) }))
      .filter(source => source.qty > 0),
  }));
}

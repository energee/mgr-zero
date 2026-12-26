// lib/mgr/pick-view.ts — view-model for the Pick sheet.
import { formatDate } from "@/lib/date-format";
import { formatLabel, byFormat, type BrandedSku } from "./brand-lines";
import { docNo, orderParty } from "./doc-no";
import { hasAtMostTwoDecimals, isNumber, numberNotationError } from "./quantity-input";
import { shipSourceLabel } from "./ship-view";
import { submitReason } from "./submit-reason";
import type { ShipSources } from "@/lib/commands/orders";

export type PickLineView = {
  key: string;
  /** Format heading; lines arrive grouped by it (brand-lines.ts). */
  group?: string;
  /** The brand, or the SKU name when it has no brand and format. */
  name: string;
  /** The brand's alias, muted under the brand. */
  alias?: string;
  qty: number;
  /** qty_ordered: record_pick refuses a pick above it (#471), so the field caps here. */
  ordered: number;
  /** "w" (Short) only for a valid count below ordered. */
  tone?: "" | "w" | "ok";
  /** Why the typed count cannot be saved, drawn under the field (#1484). */
  error?: string;
  /** "Only N available" when on-hand at the source is below ordered; the count still starts at ordered (#1484). */
  available?: string;
  /** Each bin and lot holding this SKU at the source (shipSourceLabel); absent when the read has no sources. */
  sources?: string[];
};

export type PickViewModel = {
  backTo: string;
  backHref?: string;
  title: string;
  /** Who the pick is for, when it ships, and whether the customer collects it, under the title. */
  subtitle: string;
  /** The order's note, typed by staff or the buyer. */
  note?: string;
  lines: PickLineView[];
  /** Why Done picking is withheld (submitReason), or null when every count is valid. */
  reason: string | null;
};

export type PickSnapshot = {
  backHref?: string;
  order: { id: string; order_no: number | null; from_location_id: string; requested_ship_date?: string | null; customers?: { name: string } | null; to_location?: { name: string } | null; kind?: string; needs_restock?: boolean; pickup?: boolean; note?: string | null };
  lines: {
    id: string;
    sku_id: string;
    qty_ordered: number;
    qty_picked: number | null;
    /** Latest server short_pick event for this line; invalidates unchanged counts after recovery replay. */
    shortPickEventId?: string;
    skus: BrandedSku;
  }[];
  locations: { id: string; name: string }[];
  /** get_order's on-hand at the order's source; absent leaves availability unjudged. */
  sourceOnHand?: { sku_id: string; qty: number }[];
  /** get_order_ship_sources: the bins and lots Ship will ask for. */
  sources?: { stock: ShipSources["stock"]; bins: { id: string; name: string }[] };
};

/** A count Pick can save: a typed decimal from 0 to ordered, to two places. A blank is not 0
 *  (#433) and record_pick refuses more than ordered (#471). */
function countError(value: string, ordered: number): string | undefined {
  const count = Number(value);
  if (!isNumber(value) || count < 0 || count > ordered) return numberNotationError(value) ?? `Enter a count from 0 to ${ordered}.`;
  if (!hasAtMostTwoDecimals(count)) return "Enter at most two decimal places.";
  return undefined;
}

/** Where Done picking goes (#1503): on to Ship (Complete transfer for a
 *  taproom transfer) when every line was counted in full and no staged beer
 *  waits to be put back; otherwise back to the order. */
export function pickDoneHref(order: PickSnapshot["order"], lines: PickSnapshot["lines"], qtys: Record<string, string>): string {
  const full = lines.every((line) => Number(qtys[line.id]) >= Number(line.qty_ordered));
  if (!full || order.needs_restock) return `/orders/${order.id}`;
  return `/orders/${order.id}/${order.kind === "taproom_transfer" ? "complete" : "ship"}`;
}

/** Map get_order onto PickView, lines grouped by format. `counts` are the typed
 *  counts by line id; a line without one counts qty_picked, else qty_ordered.
 *  A SKU missing from `sourceOnHand` has none at the source. */
export function toPickViewProps({ order, lines, locations, backHref, sourceOnHand, sources }: PickSnapshot, counts: Record<string, string> = {}): PickViewModel {
  const source = locations.find((l) => l.id === order.from_location_id)?.name ?? "—";
  const onHand = new Map(sourceOnHand?.map((row) => [row.sku_id, Number(row.qty)]));
  const views = byFormat(lines).map((l): PickLineView => {
    const ordered = Number(l.qty_ordered);
    const value = counts[l.id] ?? String(l.qty_picked ?? ordered);
    const qty = Number(value);
    const error = countError(value, ordered);
    const stock = sourceOnHand === undefined ? undefined : onHand.get(l.sku_id) ?? 0;
    return {
      key: l.id,
      ...formatLabel(l.skus),
      qty,
      ordered,
      tone: !error && qty < ordered ? "w" : "ok",
      error,
      available: stock !== undefined && stock < ordered ? `Only ${stock} available` : undefined,
      sources: sources?.stock.filter((row) => row.stock_id === l.sku_id).map((row) => shipSourceLabel(row, sources.bins)),
    };
  });
  return {
    backTo: docNo("ORD", order.order_no, "Order"),
    backHref,
    title: `Pick · ${source}`,
    subtitle: `${orderParty(order)}${order.requested_ship_date ? ` · ships ${formatDate(order.requested_ship_date)}` : ""}${order.pickup ? " · pickup" : ""}`,
    note: order.note?.trim() || undefined,
    lines: views,
    reason: submitReason(views.some((l) => l.error) ? ["a count from 0 to the ordered quantity (at most two decimals) on every line"] : []),
  };
}

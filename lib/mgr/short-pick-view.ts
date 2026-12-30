// lib/mgr/short-pick-view.ts — view-model for one Short pick line.
import { docNo, orderParty } from "./doc-no";
import { fromTicks, hasAtMostTwoDecimals, toTicks } from "./quantity-input";
import { submitReason } from "./submit-reason";

export type ShortPickViewModel = {
  /** The sheet title. */
  title: string;
  source: string;
  lineName: string;
  orderedLabel: string;
  counted: number;
  ordered: number;
  missing: number;
  resolveTitle: string;
  verb: string;
  /** What to do about a count of zero, which this sheet cannot save. */
  zeroCount: string;
};

export type ShortPickSnapshot = {
  order: {
    id: string;
    order_no: number | null;
    kind?: string;
    from_location_id: string;
    customers?: { name: string } | null;
    to_location?: { name: string } | null;
  };
  line: {
    id: string;
    sku_id: string;
    qty_ordered: number;
    qty_picked: number | null;
    unit?: string | null;
    skus: { name: string } | null;
  };
  locations: { id: string; name: string }[];
};

/** What Adjust order still needs, or null. `counted` is the count as typed. The sheet opens with no
 *  reason, and a count of zero or of everything ordered is not a short pick to adjust. */
export function shortPickNeeds(ordered: number, counted: string, reason: string): string | null {
  const count = counted === "" ? NaN : Number(counted);
  const missing: string[] = [];
  if (!(count > 0)) missing.push("a count above zero");
  else if (!hasAtMostTwoDecimals(count)) missing.push("a count with at most two decimal places");
  else if (count >= ordered) missing.push(`a count below the ${ordered} ordered`);
  if (!reason.trim()) missing.push("a reason");
  return submitReason(missing);
}

/** Map get_order + the short line's count onto ShortPickView. */
export function toShortPickViewProps({ order, line, locations }: ShortPickSnapshot): ShortPickViewModel {
  const name = line.skus?.name ?? "Line";
  const ordered = Number(line.qty_ordered);
  const counted = Number(line.qty_picked ?? 0);
  const missing = Math.max(0, fromTicks(toTicks(ordered) - toTicks(counted)));
  const loc = locations.find((l) => l.id === order.from_location_id)?.name ?? "—";
  const who = orderParty(order);
  return {
    title: `${docNo("ORD", order.order_no, "Order")} · short line`,
    source: `${who} · ${loc}`,
    lineName: name,
    orderedLabel: `ordered ${ordered}`,
    counted,
    ordered,
    missing,
    resolveTitle: `Resolve the missing ${missing}`,
    verb: `Adjust order to ${counted}${line.unit ? ` ${line.unit}` : ""}`,
    zeroCount: order.kind === "taproom_transfer"
      ? "Nothing to pick? Ask Sales or Admin to remove the line, or cancel this taproom transfer yourself on its order page."
      : "Nothing to pick? Ask Sales or Admin to remove the line or cancel the order.",
  };
}

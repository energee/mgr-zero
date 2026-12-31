// lib/mgr/new-order-view.ts — view-model for the New order sheet, with the
// price, availability and items estimate a seller reads out before saving.
// Edit draft and a line added on the Order page word those the same way.
import { isPastDay } from "@/lib/date-format";
import { isCompleteLine, type SkuOption } from "@/lib/order-form-rules";
import { formatSigned } from "./confirm-order-view";
import { money } from "./money";
import { orderLineCents } from "./order-view";

export type OrderOption = string | { id: string; label: string };
export type NewOrderLineView = { name: string; skuId?: string; qty: number | string; whole?: "units" | "kegs"; /** orderLineDetail, muted under the SKU. */ detail?: string; /** Retained selection absent from the current order's SKU options. */ skuError?: string };

export type NewOrderViewModel = {
  customers: OrderOption[];
  customer: string;
  shipTos: OrderOption[];
  shipTo: string;
  sources: OrderOption[];
  source: string;
  requestedShip: string;
  /** The brewery's day (breweryDate), so a past Requested ship warns; the inventory leaves it out. */
  today?: string;
  po: string;
  /** create_order's note, shown on the order page; the inventory leaves it out. */
  note?: string;
  /** Collected at the brewery, so never put on a route. */
  pickup?: boolean;
  lines: NewOrderLineView[];
  /** itemsEstimate, beside the save buttons. */
  itemsEstimate?: string;
  skus?: { id: string; label: string }[];
  kind?: "wholesale" | "taproom_transfer";
  destination?: string;
  backHref?: string;
  /** Where this member may create customers; absent without Admin or Pricing manager. */
  customersHref?: string;
  /** The selected, authorized customer's ship-to editor. */
  shipTosHref?: string;
  catalogHref?: string;
};

/** "$48.00 each · 4 available across all locations". The price is left out when the order has none (a transfer).
 *  `atp` is get_atp, where Confirm order's available count also comes from; the count is left out until it loads.
 *  A SKU without a row has no stock history and reads 0, as on the Order page. Confirm order leaves that SKU's count out. */
export function orderLineDetail(skuId: string, unitPriceCents?: number, atp?: { sku_id: string; qty: number }[]): string {
  return [
    unitPriceCents === undefined ? "" : `${money(unitPriceCents)} each`,
    atp ? `${formatSigned(Number(atp.find(row => row.sku_id === skuId)?.qty ?? 0))} available across all locations` : "",
  ].filter(Boolean).join(" · ");
}

/** The finished lines added up at their unit prices, as the saved draft's Items estimate adds them. Undefined with no
 *  finished line, or when one has no price: a sum that leaves out a beer would be quoted as the whole order. */
export function itemsEstimate(lines: { skuId: string; qty: string; whole?: SkuOption["whole"]; unitPriceCents?: number }[]): string | undefined {
  const finished = lines.filter(isCompleteLine);
  if (!finished.length) return undefined;
  let cents = 0;
  for (const line of finished) {
    if (line.unitPriceCents === undefined) return undefined;
    cents += orderLineCents(Number(line.qty), line.unitPriceCents);
  }
  return money(cents);
}

/** A past Requested ship date still saves; the sheet says so rather than saving it silently (#1489). */
export function pastShipDateWarning(date: string, today?: string): string | undefined {
  return isPastDay(date, today) ? "This date is in the past. You can still save the order." : undefined;
}

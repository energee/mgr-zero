// lib/mgr/new-order-view.ts — view-model for the New order sheet.
import { isPastDay } from "@/lib/date-format";

export type OrderOption = string | { id: string; label: string };
export type NewOrderLineView = { name: string; skuId?: string; qty: number | string; whole?: "units" | "kegs"; /** Retained selection absent from the current order's SKU options. */ skuError?: string };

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

/** A past Requested ship date still saves; the sheet says so rather than saving it silently (#1489). */
export function pastShipDateWarning(date: string, today?: string): string | undefined {
  return isPastDay(date, today) ? "This date is in the past. You can still save the order." : undefined;
}

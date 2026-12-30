import { lineLabel, type BrandedSku } from "@/lib/mgr/brand-lines";
import { nameWithAlias } from "@/lib/mgr/labels";
import { hasAtMostTwoDecimals, isNumber, numberNotationError } from "@/lib/mgr/quantity-input";

// lib/order-form-rules.ts — the pure "is this New order form submittable" rule
// behind app/(app)/orders/order-form.tsx. Mirrors the create_order input schema
// in lib/commands/orders.ts and the orders check constraint; on an empty
// brewery it also yields the hint naming what to create first, and a "Go to"
// sentence linking the pages where the member can add it.
import { andList, submitReason } from "@/lib/mgr/submit-reason";

export type SkuOption = { id: string; label: string; whole?: "units" | "kegs"; /** Its price on the sale channel it was read for; absent without one. */ unitPriceCents?: number };
type OrderLine = { skuId: string; qty: string; whole?: SkuOption["whole"] };

export type OrderFormReadinessInput = {
  kind: "wholesale" | "taproom_transfer";
  customerId: string;
  shipToId: string;
  fromLocationId: string;
  toLocationId: string;
  lines: OrderLine[];
  fractional?: boolean;
  /** Admin or Pricing manager can create the missing customer. */
  canCreateCustomer?: boolean;
  /** When supplied, selected SKUs must belong to the current picker options. */
  availableSkuIds?: string[];
  /** Option counts of the selects the form renders. */
  catalog: { customers: number; locations: number; skus: number };
};

export type OrderFormReadiness = {
  submittable: boolean;
  /** What Save draft still needs (submitReason), or null when submittable. */
  reason: string | null;
  /** Set only when a select the current kind needs has no options at all. */
  hint: string | null;
  /**
   * "Go to Customers or Catalog." as text pieces and page links, in reading
   * order; empty when nothing missing has a page the member can add it on.
   */
  goTo: (string | { label: string; href: string })[];
};

/** Only a wholly empty spare row may be omitted from the order. */
export const isBlankLine = (l: { skuId: string; qty: string }) => !l.skuId && !l.qty.trim();

/** A typed number above zero and at most 9,999,999,999.99. */
const isInOrderRange = (qty: string) => isNumber(qty) && Number(qty) > 0 && Number(qty) <= 9_999_999_999.99;

/** A typed quantity an order line takes: in range, with at most two decimals. */
const isOrderQty = (qty: string) => isInOrderRange(qty) && hasAtMostTwoDecimals(Number(qty));

/** Every entered row needs a SKU and a finite, positive quantity. */
export const isCompleteLine = (l: OrderLine) => Boolean(l.skuId) && isOrderQty(l.qty) && (!l.whole || Number.isInteger(Number(l.qty)));

/** A line's quantity correction, short and naming no line, as it sits under
 *  the field in a narrow column: Confirm order and the Order page's line edit.
 *  Over stock is not an error here; those pages warn of it and leave it to staff. */
export function orderQtyError(qty: string): string | undefined {
  if (isOrderQty(qty)) return undefined;
  if (isInOrderRange(qty)) return "Enter at most two decimal places.";
  if (isNumber(qty) && Number(qty) > 0) return "Enter at most 9,999,999,999.99.";
  return numberNotationError(qty) ?? "Enter a quantity above zero.";
}

/** A line's corrections, one per field that is wrong, so each marks its own
 *  control. `sku` and `qty` are its SKU picker's and quantity's messages. */
export type LineErrors = { sku?: string; qty?: string };

/** The correction for a line's quantity that isOrderQty refused; one in range can only have too many decimals. */
function lineQtyError(qty: string, n: number, otherwise: string): string {
  return numberNotationError(qty) ?? (isInOrderRange(qty) ? `Line ${n}: enter a quantity with at most two decimal places.` : otherwise);
}

/** One row's corrections; empty when the row is blank or complete. `count` is
 *  how many rows the form has: with more than one, removing the row is an option. */
export function orderLineError(line: OrderLine, index: number, count: number): LineErrors {
  if (isBlankLine(line)) return {};
  if (line.whole && isInOrderRange(line.qty) && !Number.isInteger(Number(line.qty))) return { qty: `Line ${index + 1}: Enter whole ${line.whole}.` };
  const remove = count > 1 ? ", or remove the line" : "";
  return {
    ...(line.skuId ? {} : { sku: `Line ${index + 1}: select a SKU${remove}.` }),
    ...(isOrderQty(line.qty) ? {} : { qty: lineQtyError(line.qty, index + 1, `Line ${index + 1}: enter a quantity greater than zero and at most 9,999,999,999.99${remove}.`) }),
  };
}

/** Every row's corrections as one list for New transfer readiness. */
export function orderLineErrors(lines: { skuId: string; qty: string }[]): string[] {
  return lines.flatMap((line, index) => Object.values(orderLineError(line, index, lines.length)));
}

/** The correction for a line whose SKU an earlier line already has: an order
 *  holds each SKU once. A stock transfer may repeat one, so orderLineError
 *  does not check it. Shared by New order and Edit draft. */
export function repeatedSkuError(lines: { skuId: string }[], index: number): string | undefined {
  const { skuId } = lines[index]!;
  if (!skuId || lines.findIndex(line => line.skuId === skuId) === index) return undefined;
  return `Line ${index + 1}: this SKU is already on another line. Combine its quantities or remove this line.`;
}

/** Edit draft's corrections per line: a saved draft's SKU must still be
 *  offered and appear once, and its quantity must be one an order line takes. */
export function draftLineErrors(lines: { skuId: string; qty: string }[], skuIds: string[]): LineErrors[] {
  return lines.map((line, index) => {
    const n = index + 1;
    const sku = skuIds.includes(line.skuId) ? repeatedSkuError(lines, index) : `Line ${n}: choose an available SKU.`;
    return {
      ...(sku ? { sku } : {}),
      ...(isOrderQty(line.qty) ? {} : { qty: lineQtyError(line.qty, n, `Line ${n}: enter a quantity from 0.01 to 9,999,999,999.99.`) }),
    };
  });
}

/** A retained nonblank selection is unavailable when the current options omit it. */
export function isUnavailableSku(skuId: string, availableSkuIds: string[]): boolean {
  return Boolean(skuId) && !availableSkuIds.includes(skuId);
}

/** What the lines still need before an order can be saved, in words for
 *  submitReason. A blank line is ignored. Shared by New order and Edit draft. */
export function orderLineNeeds(lines: OrderLine[], availableSkuIds?: string[], fractional?: boolean): string[] {
  const needs: string[] = [];
  let incomplete = lines.every(isBlankLine);
  lines.forEach((line, index) => {
    if (isBlankLine(line) || isCompleteLine(line)) return;
    if (line.whole) needs.push(`a positive quantity in whole ${line.whole} on line ${index + 1}`);
    else incomplete = true;
  });
  if (incomplete && needs.length) needs.push("a SKU and a valid quantity on every other started line");
  else if (incomplete) needs.push(fractional === false
    ? "a SKU with a positive whole quantity on each line"
    : "a SKU with a quantity above zero (at most two decimals) on each line");
  if (lines.some((_, index) => repeatedSkuError(lines, index))) needs.push("each SKU on only one line");
  if (availableSkuIds !== undefined && lines.some(line => isUnavailableSku(line.skuId, availableSkuIds))) needs.push("an available SKU on each line");
  return needs;
}

export function orderFormReadiness(i: OrderFormReadinessInput): OrderFormReadiness {
  const needs: string[] = [];
  if (i.kind === "wholesale") {
    if (!i.customerId) needs.push("a customer");
    else if (!i.shipToId) needs.push("a ship-to");
  } else if (!i.toLocationId) needs.push("a destination location");
  // create_order refuses a transfer to its own source (transfer_distinct_locations).
  else if (i.toLocationId === i.fromLocationId) needs.push("a destination other than the source");
  if (!i.fromLocationId) needs.push("a source location");
  needs.push(...orderLineNeeds(i.lines, i.availableSkuIds, i.fractional));

  // A transfer names no customer, so it never asks for one or links Customers.
  // Only an admin can add a location (/locations offers Sales no Add), so a
  // missing location is named but not linked.
  const missing: { thing: string; link?: { label: string; href: string } }[] = [];
  const missingCustomer = i.kind === "wholesale" && i.catalog.customers === 0;
  if (missingCustomer) missing.push({ thing: "a customer", link: i.canCreateCustomer ? { label: "Customers", href: "/customers" } : undefined });
  if (i.catalog.locations === 0) missing.push({ thing: "a location" });
  if (i.catalog.skus === 0) missing.push({ thing: "a SKU", link: { label: "Catalog", href: "/catalog" } });
  let hint = null;
  if (missing.length) {
    const items = andList(missing.map(m => m.thing));
    hint = missingCustomer && !i.canCreateCustomer
      ? `Before creating an order, you need ${items}. Ask an Admin or Pricing manager to add the customer.`
      : `Before creating an order, add ${items}.`;
  }

  // At most two links (Customers, Catalog), so " or " between them reads as a list.
  const links = missing.flatMap(m => m.link ? [m.link] : []);
  const goTo = links.length === 0 ? [] : ["Go to ", ...links.flatMap((link, k) => k === 0 ? [link] : [" or ", link]), "."];

  // The setup hint replaces Still needed until the missing setup exists.
  return { submittable: needs.length === 0, reason: hint ? null : submitReason(needs), hint, goTo };
}

/** Initial destination only; a caller's explicit draft selection stays authoritative. */
export function defaultShipToId(shipTos: { id: string; is_default?: boolean }[]): string {
  return shipTos.find((s) => s.is_default)?.id ?? shipTos[0]?.id ?? "";
}

/** New order's opening choices (#1506): the customer a link named, when it is
 *  one of the listed customers, with its default ship-to; and the source: the
 *  only location, or with several the portal fulfillment warehouse
 *  (breweries.portal_fulfillment_location_id) when it is listed. Otherwise
 *  Source starts empty. */
export function initialOrderChoices(
  customers: { id: string; shipTos: { id: string; is_default?: boolean }[] }[],
  locations: { id: string }[],
  linkedCustomerId?: string,
  fulfillmentLocationId?: string | null,
): { customerId: string; shipToId: string; fromLocationId: string } {
  const customer = customers.find((c) => c.id === linkedCustomerId);
  const fulfillment = locations.find((l) => l.id === fulfillmentLocationId);
  return {
    customerId: customer?.id ?? "",
    shipToId: customer ? defaultShipToId(customer.shipTos) : "",
    fromLocationId: locations.length === 1 ? locations[0]!.id : fulfillment?.id ?? "",
  };
}

/** The sale channel a wholesale order's SKU picker narrows to; a transfer, or no customer yet, offers every active SKU. */
export function skuPickerChannel(kind: "wholesale" | "taproom_transfer", customer: { sale_channel_id: string } | undefined): string | undefined {
  return kind === "wholesale" ? customer?.sale_channel_id : undefined;
}

/** list_skus rows as SKU picker options, named as order lines are ("Brand · Format",
 *  lineLabel) with the brand's alias after so a search by series still finds it,
 *  in the order of the names they show, each with the price it was read with. */
export function toSkuOptions(skus: (NonNullable<BrandedSku> & { id: string; formats?: { name: string; package_type?: string } | null; unit_price_cents?: number })[], fractional?: boolean): SkuOption[] {
  return skus.map(sku => {
    const option: SkuOption = { id: sku.id, label: nameWithAlias(lineLabel(sku)) };
    if (sku.formats?.package_type === "keg") option.whole = "kegs";
    else if (fractional === false) option.whole = "units";
    if (sku.unit_price_cents !== undefined) option.unitPriceCents = sku.unit_price_cents;
    return option;
  }).sort((a, b) => a.label.localeCompare(b.label));
}

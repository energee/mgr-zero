// Review order shows the server quote's amounts; tax stays pending until the quote calculates it.
import { money } from "./money";
import { cartLineLabel, requestedDateText, type ShopCatalogItem } from "./shop-view";
import type { PalletFitGroup } from "./pallet-fit";
import { buyerQuoteWorkflow } from "./commerce-workflow";

export type PortalQuote = {
  quoteId: string; taxStatus: "pending" | "calculated"; subtotalCents: number; depositCents: number;
  amountBeforeTaxCents: number; taxCents?: number; totalCents?: number;
  source: { id: string; name: string };
  destination: { id: string; label: string; address1: string; address2?: string | null; city: string; state: string; zip: string };
  lines: { skuId: string; name: string; product: string; qty: number; unitPriceCents: number; amountCents: number }[];
  deposits: { name: string; kegSize: string; qty: number; unitPriceCents: number; amountCents: number }[];
  /** One-way kegs carry a non-refundable fee instead of a deposit; included in amountBeforeTaxCents. */
  oneWayFees?: { name: string; qty: number; unitPriceCents: number; amountCents: number }[];
  oneWayFeeCents?: number;
};

export type ReviewOrderLineView = {
  key: string;
  /** "Brand · Format" (cartLineLabel). */
  name: string;
  /** The brand's alias, muted under the name. */
  alias?: string;
  price: string;
  qty: number;
  qtyLabel: string;
};

export type ReviewOrderViewModel = {
  lines: ReviewOrderLineView[];
  subtotal: string;
  amountBeforeTax: string;
  tax: string;
  shipTo: string;
  requestedDate: string;
  source: string;
  po: string;
  info: string;
  placeVerb: string;
  deposits: { key: string; name: string; detail: string; amount: string }[];
  oneWayFees: { key: string; name: string; detail: string; amount: string }[];
  estimatedTotal?: string;
  note?: string;
  /** The cart's pallet fit; the quote carries no package facts, so it comes from the cart. */
  palletFit?: PalletFitGroup[];
};

/** A line's "Brand · Format" name (cartLineLabel), and its quantity field named after it, so two packages of one brand read apart. */
function lineNames(item: Parameters<typeof cartLineLabel>[0]) {
  const label = cartLineLabel(item);
  return { ...label, qtyLabel: `${label.name} quantity` };
}

/** Quote amounts and identities are server facts, never estimates from SKU names. A line is named from its
 *  catalog item (brand, alias, format) when `catalog` holds it; the quote carries only the SKU and brand names. */
export function toQuotedReviewOrderViewProps(quote: PortalQuote, fields: { poNumber?: string; requestedShipDate?: string | null; note?: string }, catalog: ShopCatalogItem[] = []): ReviewOrderViewModel {
  const workflow = buyerQuoteWorkflow(quote);
  const calculated = workflow.state === "tax_calculated";
  // Match the placed order: deposits with one name and price share a row, even across keg sizes.
  const deposits = new Map<string, { name: string; qty: number; unitPriceCents: number; amountCents: number }>();
  for (const deposit of quote.deposits) {
    const key = `${deposit.name} ${deposit.unitPriceCents}`;
    const held = deposits.get(key);
    if (held) {
      held.qty += deposit.qty;
      held.amountCents += deposit.amountCents;
    } else deposits.set(key, { name: deposit.name, qty: deposit.qty, unitPriceCents: deposit.unitPriceCents, amountCents: deposit.amountCents });
  }
  return {
    lines: quote.lines.map(line => ({
      key: line.skuId, ...lineNames(catalog.find(i => i.skuId === line.skuId) ?? line), price: `${money(line.unitPriceCents)} each · ${money(line.amountCents)}`,
      qty: line.qty,
    })),
    deposits: [...deposits.values()].map((deposit, index) => ({ key: String(index), name: `${deposit.name} deposit`, detail: `Quantity ${deposit.qty} at ${money(deposit.unitPriceCents)}`, amount: money(deposit.amountCents) })),
    oneWayFees: (quote.oneWayFees ?? []).map((fee, index) => ({ key: String(index), name: "One-way keg fee", detail: `${fee.name} · quantity ${fee.qty} at ${money(fee.unitPriceCents)}`, amount: money(fee.amountCents) })),
    subtotal: money(quote.subtotalCents),
    amountBeforeTax: money(quote.amountBeforeTaxCents),
    tax: calculated && quote.taxCents != null ? money(quote.taxCents) : "Tax pending",
    estimatedTotal: calculated && quote.totalCents != null ? money(quote.totalCents) : undefined,
    shipTo: [quote.destination.label, quote.destination.address1, quote.destination.address2, quote.destination.city, quote.destination.state, quote.destination.zip].filter(Boolean).join(" · "),
    requestedDate: requestedDateText(fields.requestedShipDate), source: quote.source.name, po: fields.poNumber || "optional", note: fields.note || undefined,
    info: "Order number is assigned when you place the order." + (workflow.recovery ? ` ${workflow.recovery}` : ""),
    placeVerb: calculated && quote.totalCents != null ? `Place order · ${money(quote.totalCents)}` : `Place order · ${money(quote.amountBeforeTaxCents)} before tax`,
  };
}

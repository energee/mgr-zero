// lib/mgr/shipment-done-view.ts — view-model for Shipment done (post-commit).
import { lineLabel, type BrandedSku } from "./brand-lines";
import { docNo } from "./doc-no";
import { kegShortageText, type KegShortage } from "./keg-fleet-view";
import { saleVolume } from "@/lib/volume";
import { stateOrCountry } from "./ship-to-view";
import { fromTicks, toTicks } from "./quantity-input";

export type ShipmentDoneViewModel = {
  backTo: string;
  backHref?: string;
  title: string;
  invoice: string;
  invoiceHref?: string;
  /** Add to route: /routes/new?add={shipmentId}, for a delivery order on no route yet. */
  routeHref?: string;
  /** The invoice's Return page, where this shipment is corrected; live pages only. */
  returnHref?: string;
  restockHref?: string;
  restockNote?: string;
  tape: [string, string][];
  /** Where the correction starts: Return shipment on the invoice, or, deferred, the invoice delivery raises. */
  info: string;
  warnings: string[];
};

export type ShipmentDoneSnapshot = {
  /** Saved shell shortages from the shipped order event; legacy receipts have none. */
  warnings?: KegShortage[];
  backHref?: string;
  invoiceHref?: string;
  routeHref?: string;
  canReturn?: boolean;
  invoiceTiming?: "now" | "on_delivery";
  order: {
    id: string;
    order_no: number | null;
    ship_tos?: { country: string; state: string | null } | null;
  };
  invoice: { invoice_no: number | null } | null;
  lines: {
    id: string;
    qty_shipped: number | null;
    qty_picked?: number | null;
    bbl_per_unit?: number;
    /** The shortage reason saved on the line (#624), named on its tape row. */
    short_reason?: string | null;
    /** Named as the order page names it ("Brand · Format", lineLabel). */
    skus: BrandedSku;
  }[];
};

/** Map get_order + get_invoice onto ShipmentDoneView. */
export function toShipmentDoneViewProps({ order, invoice, lines, backHref, invoiceHref, routeHref, invoiceTiming, warnings, canReturn = false }: ShipmentDoneSnapshot): ShipmentDoneViewModel {
  const dest = stateOrCountry(order.ship_tos);
  const inv = docNo("INV", invoice?.invoice_no ?? null, "Invoice");
  const tape: [string, string][] = [];
  for (const l of lines) {
    const qty = Number(l.qty_shipped ?? 0);
    if (qty <= 0) continue;
    const name = lineLabel(l.skus).name;
    const short = l.short_reason ? ` · short: ${l.short_reason}` : "";
    tape.push([`−${qty} ${name} · removed for sale${dest ? ` · ships to ${dest}` : ""}${short}`, saleVolume(qty, l.bbl_per_unit)]);
  }
  // An on-delivery invoice exists only once its delivery raised it.
  if (invoice) tape.push([inv, invoiceTiming === "on_delivery" ? "invoiced at delivery" : "invoiced now"]);
  const href = invoice ? invoiceHref : undefined;
  const restock = lines.flatMap(line => {
    const remaining = fromTicks(toTicks(Number(line.qty_picked ?? 0)) - toTicks(Number(line.qty_shipped ?? 0)));
    return remaining > 0 ? [`${remaining} ${lineLabel(line.skus).name}`] : [];
  });
  return {
    backTo: docNo("ORD", order.order_no, "Order"),
    backHref,
    title: "Shipped",
    invoice: invoice ? `${inv} · assigned` : invoiceTiming === "on_delivery" ? "Deferred to delivery" : "No invoice was created",
    invoiceHref: href,
    routeHref,
    returnHref: canReturn && href ? `${href}/return` : undefined,
    restockHref: restock.length ? `/orders/${order.id}/restock` : undefined,
    restockNote: restock.length ? `Put back ${restock.join(", ")}. Picked but not shipped.` : undefined,
    tape,
    info: !canReturn ? "To correct this shipment, ask Admin or Sales to use Return shipment."
      : invoice ? "To correct this shipment, use Return shipment."
      : invoiceTiming === "on_delivery" ? "The invoice is raised at delivery. To correct this shipment, open that invoice and select Return."
      : "Return shipment corrects a shipment through its invoice, and this one has none.",
    warnings: (warnings ?? []).map(kegShortageText),
  };
}

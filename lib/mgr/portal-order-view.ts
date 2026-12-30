// lib/mgr/portal-order-view.ts — view-model for portal Order detail.
// portal_order (order, lines, events, changes after confirm, shipment.invoices) plus buyerStatus.
import { plural } from "@/lib/mgr/plural";
import { formatDate } from "@/lib/date-format";
import { docNo } from "./doc-no";
import { brandLabel, byBrand, type BrandedSku } from "./brand-lines";
import { money } from "./money";
import { orderLineCents } from "./order-view";
import { shipToLine } from "./ship-to-view";
import { buyerStatus } from "./order-status";
import { invoiceCurrentTotalCents } from "./invoice-state";
import { portalInvoiceStatus } from "./portal-invoice-view";
import { changedAfterConfirmText, type OrderLineChange } from "./order-changes-view";
import { canReorder } from "./commerce-workflow";

export type PortalOrderLineView = {
  key: string;
  /** The brand heading lines sit under (brandLabel); absent for a SKU read without brand and format. */
  group?: string;
  /** The brand's alias, muted under the brand heading. */
  alias?: string;
  /** The brand, for the live heading's label and reference sheet. */
  brandId?: string;
  /** The format under the brand heading, or the SKU name. */
  name: string;
  detail: string;
  amount: string;
  warning?: boolean;
};

export type PortalOrderInvoiceView = {
  title: string;
  detail: string;
  amount: string;
  href: string;
  paid: boolean;
};

export type PortalOrderViewModel = {
  backHref?: string;
  changeContact?: { name: string; phone?: string | null };
  title: string;
  /** One buyer word, "Placed"; the day and any pre-order explanation have their own fields. */
  status: string;
  /** "Pre-order: may change until the brewery confirms", on a placed order from a release. */
  preOrder?: string;
  shipTo?: string;
  po?: string;
  /** An order shows one date. The buyer's requested day, on a draft, placed or cancelled order. */
  requested?: string;
  /** That day once the brewery has confirmed the order, until it ships. */
  ships?: string;
  /** The day it shipped, in the brewery's zone. */
  shipped?: string;
  note?: string;
  lines: PortalOrderLineView[];
  /** Order total as [label, value] rows, worded as Review words them; empty on a cancelled order. */
  totals: [string, string][];
  adjusted?: string;
  /** Each change after confirm, oldest first: "Changed after confirm: Damaged, Monarch 1/6 bbl −2". */
  changes: string[];
  shortageExplanation?: string;
  invoice?: PortalOrderInvoiceView;
  reorder: boolean;
};

export type PortalOrderSnapshot = {
  backHref?: string;
  breweryName?: string;
  breweryPhone?: string | null;
  /** breweries.timezone: the day shipment.shipped_at falls on. Needed only when the shipment has shipped_at. */
  timeZone?: string;
  order: {
    id: string;
    order_no: number | null;
    status: string;
    po_number: string | null;
    requested_ship_date: string | null;
    note: string | null;
    ship_tos: { label: string; country: string; city: string | null; state: string | null } | null;
  };
  lines: {
    id: string;
    sku_id: string;
    qty_ordered: number;
    qty_shipped: number | null;
    qty_refused?: number;
    short_reason?: string | null;
    unit_price_cents: number;
    /** The line's frozen one-way keg fee and deposit, each per keg; null when it carries none. */
    one_way_fee_cents?: number | null;
    deposit_name?: string | null;
    deposit_cents?: number | null;
    /** The release this line orders from; absent or null for stock. */
    release_id?: string | null;
    /** portal_order_rows embeds the brand (id, name, alias) and format names. */
    skus: (NonNullable<BrandedSku> & { brands?: { id?: string; name: string; alias?: string | null } | null }) | null;
  }[];
  events: {
    id: string;
    event: string;
    created_at: string;
  }[];
  /** portal_order_change_rows: changes made after confirm, each with its reason code. */
  changes?: PortalOrderChange[];
  shipment: {
    id: string;
    invoice_timing?: "now" | "on_delivery";
    /** shipments.shipped_at: when this shipment left. */
    shipped_at?: string;
    invoices: {
      id: string;
      invoice_no: number | null;
      kind: "invoice" | "credit_memo";
      paid_at: string | null;
      settled_without_payment?: boolean;
      no_payment_due?: boolean;
      qbo_remote_state?: "live" | "voided" | "deleted";
      qbo_balance_cents?: number | null;
      qbo_total_cents?: number | null;
      qbo_accountant_drift?: boolean;
      written_off_at?: string | null;
      invoice_lines: { amount_cents: number }[];
    }[];
  } | null;
};

/** One change the brewery made after confirm: when, why, and each SKU's change. */
export type PortalOrderChange = { id: string; created_at: string; reason_code: string; changes: OrderLineChange[] };

type ChargedLine = PortalOrderSnapshot["lines"][number] & { qty: number };

/** Items, keg deposits, one-way fees and the before-tax total, each at the line's charged quantity.
 *  A draft shows its items only: deposits are set when the order is placed. */
function orderTotals(status: string, lines: ChargedLine[]): [string, string][] {
  if (status === "cancelled") return [];
  const itemsCents = lines.reduce((sum, l) => sum + orderLineCents(l.qty, l.unit_price_cents), 0);
  const items: [string, string] = ["Items subtotal", money(itemsCents)];
  if (status === "draft") return [items];
  // Deposits of one name and price share a row. Fees keep a row per line, which names the keg, as on Review.
  const deposits = new Map<string, { name: string; cents: number; qty: number }>();
  for (const l of lines.filter((line) => line.deposit_cents && line.qty)) {
    const name = l.deposit_name ?? "Keg deposit";
    const key = `${name} ${l.deposit_cents}`;
    deposits.set(key, { name, cents: l.deposit_cents!, qty: l.qty + (deposits.get(key)?.qty ?? 0) });
  }
  const charges = [
    ...[...deposits.values()].map((d) => ({ ...d, detail: `Quantity ${d.qty}` })),
    ...lines.filter((l) => l.one_way_fee_cents && l.qty)
      .map((l) => ({ name: "One-way keg fee", cents: l.one_way_fee_cents!, qty: l.qty, detail: `${l.skus?.name ?? "Item"} · quantity ${l.qty}` })),
  ];
  const totalCents = charges.reduce((sum, c) => sum + orderLineCents(c.qty, c.cents), itemsCents);
  return [
    items,
    ...charges.map((c): [string, string] => [c.name, `${c.detail} at ${money(c.cents)} · ${money(orderLineCents(c.qty, c.cents))}`]),
    ["Before tax", money(totalCents)],
  ];
}

/** Only an invoice issued on delivery excludes beer the buyer refused. */
export function portalChargedQuantity(
  line: Pick<ChargedLine, "qty_ordered" | "qty_shipped" | "qty_refused">,
  timing: "now" | "on_delivery" | null | undefined,
): number {
  if (line.qty_shipped === null) return Number(line.qty_ordered);
  return Number(line.qty_shipped) - (timing === "on_delivery" ? Number(line.qty_refused ?? 0) : 0);
}

/** Map a portal_order payload onto PortalOrderView. */
export function toPortalOrderViewProps({ order, lines, events, changes = [], shipment, backHref, timeZone, breweryName, breweryPhone }: PortalOrderSnapshot): PortalOrderViewModel {
  const chargedLines = lines.map(l => ({ ...l, qty: portalChargedQuantity(l, shipment?.invoice_timing) }));
  const invoice = shipment?.invoices.find((v) => v.kind === "invoice");
  const invoiceStatus = invoice ? portalInvoiceStatus(invoice) : null;
  const ship = order.ship_tos;
  const shortLines = lines.filter((line) => line.qty_shipped !== null && Number(line.qty_shipped) < Number(line.qty_ordered));
  const unshipped = shortLines.reduce((sum, line) => sum + Number(line.qty_ordered) - Number(line.qty_shipped), 0);
  const shortReasons = [...new Set(shortLines.map((line) => line.short_reason?.trim()).filter(Boolean))] as string[];
  const status = buyerStatus(order.status);
  // Asked for no dates, buyerStatus differs from the word only for a pre-order.
  const opening = buyerStatus(order.status, null, undefined, lines.some((line) => line.release_id));
  const date = order.requested_ship_date ? formatDate(order.requested_ship_date) : undefined;
  const confirmed = order.status === "confirmed" || order.status === "picked";
  const adjustment = order.status === "cancelled"
    ? "The brewery adjusted this order before cancellation. Nothing will ship."
    : "The brewery adjusted this order. Quantities above are what ships.";
  return {
    backHref,
    title: docNo("ORD", order.order_no, "Order"),
    status,
    changeContact: breweryName && (order.status === "submitted" || confirmed) ? { name: breweryName, phone: breweryPhone } : undefined,
    preOrder: opening === status ? undefined : opening,
    shipTo: ship ? shipToLine(ship) : undefined,
    po: order.po_number ?? undefined,
    requested: confirmed || order.status === "shipped" ? undefined : date,
    ships: confirmed ? date : undefined,
    shipped: shipment?.shipped_at ? formatDate(shipment.shipped_at, timeZone) : undefined,
    note: order.note ?? undefined,
    // Lines group under their brand, as Shop and Confirm order draw them.
    lines: byBrand(chargedLines).map((l) => {
      const ordered = Number(l.qty_ordered);
      const shipped = l.qty_shipped === null ? null : Number(l.qty_shipped);
      return {
        key: l.id,
        ...brandLabel(l.skus ?? { name: "Item" }),
        ...(l.skus?.brands?.id ? { brandId: l.skus.brands.id } : {}),
        detail: shipped !== null ? `ordered ${ordered} · shipped ${shipped}${l.qty_refused ? ` · refused ${l.qty_refused} · accepted ${shipped - l.qty_refused}` : ""}` : `ordered ${ordered}`,
        amount: money(orderLineCents(l.qty, Number(l.unit_price_cents))),
        warning: Boolean(l.qty_refused) || (shipped !== null && shipped < ordered),
      };
    }),
    totals: orderTotals(order.status, chargedLines),
    adjusted: events.some((e) => e.event === "lines_adjusted") || changes.some((c) => c.reason_code === "short_pick") ? adjustment : undefined,
    changes: changes.map((c) => changedAfterConfirmText(c.reason_code, c.changes)),
    shortageExplanation: shortLines.length
      ? `The brewery shipped less than ordered.${shortReasons.length ? ` Reason: ${shortReasons.join("; ")}.` : " A shortage reason was not recorded."} The other ${plural(unshipped, "unit was", "units were")} cancelled.`
      : undefined,
    invoice: invoice && invoiceStatus
      ? {
        title: docNo("INV", invoice.invoice_no, "Invoice"),
        detail: invoiceStatus,
        amount: money(invoiceCurrentTotalCents(invoice, invoice.invoice_lines.reduce((n, x) => n + x.amount_cents, 0))),
        href: `/portal/invoices/${invoice.id}`,
        paid: invoiceStatus === "Paid",
      }
      : undefined,
    reorder: canReorder(order),
  };
}

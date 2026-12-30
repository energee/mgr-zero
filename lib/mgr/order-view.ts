import { sentenceCase } from "./labels";
import { emailDeliveryWorkflow } from "@/lib/mgr/connections-workflow";
// lib/mgr/order-view.ts — the Order screen's view-model: one shape for the
// inventory mock and for get_order. Mapping lives here so the page does not
// compose a second E.* tree. It also owns the order's price summary: line
// amounts and the before-tax order amount, from the order's own frozen facts.
import { lineLabel, type BrandedSku } from "./brand-lines";
import { docNo, orderParty } from "./doc-no";
import { money } from "./money";
import { fromTicks, toTicks } from "./quantity-input";
import { shipToLine } from "./ship-to-view";
import { cancelledAsDraft, orderAllows, shownState, type DeliveryOutcome, type OrderStatus } from "./order-status";
import { canReorderRefused, orderNeedsRepick } from "./fulfillment-workflow";
import { formatDate, formatDateTime } from "@/lib/date-format";
import { stagedQty } from "./put-back-view";
import type { OrderCogs } from "@/lib/commands/orders";
import type { PriceSummaryModel } from "@/components/mgr/views/price-summary";
import { plural } from "./plural";
import { palletFit, type PalletFitGroup } from "./pallet-fit";

export type OrderLineView = {
  key: string;
  /** "Brand · Format" (lineLabel), or the SKU name when the read has no brand and format. */
  name: string;
  /** The brand's alias, drawn muted under the name. */
  alias?: string;
  /** Display quantities: a decimal stays a decimal, null reads "Not recorded" (never 0). */
  ordered: string;
  picked: string;
  shipped: string;
  /** Brewery-wide ATP. get_order asks the atp view for every line's SKU, so a SKU with no row has 0 available. */
  atp: string;
  unitPrice: string;
  unitCents: number;
  /** Ordered quantity × captured price, rounded to the cent. */
  amount: string;
  shortReason?: string;
  /** The line's problem in words, so the tone dot is never the only signal. */
  warning?: string;
};

/** The line table's number columns, in order; Line amount always follows. */
const LINE_COLUMNS = [["Ordered", "ordered"], ["Picked", "picked"], ["Shipped", "shipped"], ["Available (all locations)", "atp"], ["Unit price", "unitPrice"]] as const;
export type OrderLineColumn = (typeof LINE_COLUMNS)[number];

export type OrderViewModel = {
  backHref?: string;
  title: string;
  /** The customer's name, or the taproom a transfer goes to. */
  customer: string;
  /** A wholesale order's sale channel name ("Wholesale" without one), or "Taproom transfer". */
  kind: string;
  currentState: string;
  stateTone: "ok" | "w" | "";
  next: string;
  /** breweries.timezone, named under the history. */
  timeZone: string;
  /** Order details, in order; a fixed fact with no value reads "Not specified" ("Not scheduled" for the ship date, as the orders list says). The note is `wide`.
   *  A shipped order's Invoice links on the live page. */
  facts: { label: string; value: string; wide?: boolean; href?: string }[];
  summary: PriceSummaryModel;
  /** "$X · margin Y%" for a shipped wholesale order, when the caller may run get_order_cogs (#810). */
  costLine?: string;
  restockNote?: string;
  /** Set while a picked order awaits the re-pick of lines changed after it was picked (#811). */
  repickNote?: string;
  /** A confirmation email MGR gave up on, on an order still open. */
  emailNote?: string;
  putBackHref?: string;
  confirmHref?: string;
  editHref?: string;
  /** A shipped wholesale order with refused quantities offers Reorder once: a reorder_created event retires it (#1662). */
  canReorderRefused?: boolean;
  lines: OrderLineView[];
  /** The columns with something to say (#1506): Picked and Shipped once a line
   *  records them, Available while the order still waits on stock. */
  columns: OrderLineColumn[];
  /** Keg deposits and one-way keg fees captured on the order, each named with its line. */
  kegCharges: { key: string; name: string; detail: string; amount: string }[];
  /** `by` names the actor when the page passed actorNames. */
  events: { key: string; at: string; event: string; by?: string; detail: string }[];
  /** Advisory pallet units of the ordered lines, for loading. Empty once shipped
   *  or cancelled (nothing is left to load), or when no format has a fit. */
  palletFit: PalletFitGroup[];
};

/** get_order's SKU on a line: BrandedSku, whose format also carries its package facts and pallet fit (absent reads as no fit). */
type OrderLineSku = (NonNullable<BrandedSku> & { formats?: { name: string; package_type?: string | null; keg_size?: string | null; units_per_case?: number | null; pallet_fit?: number | null } | null }) | null;

export type OrderSnapshot = {
  backHref?: string;
  /** breweries.timezone: event times print in it (#442). */
  timeZone: string;
  order: {
    id: string;
    order_no: number | null;
    kind: "wholesale" | "taproom_transfer";
    status: OrderStatus;
    po_number: string | null;
    requested_ship_date: string | null;
    /** When the order shipped; null until it does. */
    shipped_at?: string | null;
    note: string | null;
    needs_restock: boolean;
    pickup?: boolean;
    /** orders.repick_since: when an adjustment sent a picked order back to confirmed (#811). */
    repick_since?: string | null;
    from_location_id?: string;
    customers: { name: string } | null;
    /** A taproom transfer's destination. */
    to_location?: { name: string } | null;
    /** The order's sale channel; it sets prices and the one-way keg fee. */
    sale_channels?: { name: string } | null;
    ship_tos: { label: string; country: string; city: string | null; state: string | null } | null;
  };
  locations?: { id: string; name: string }[];
  /** The order's delivery stop outcome; null while the stop is open or there is none. */
  deliveryOutcome?: DeliveryOutcome | null;
  /** The invoice billing the order's shipment; null until one is issued. */
  invoice?: { id: string; invoice_no: number | null } | null;
  lines: {
    id: string;
    sku_id: string;
    qty_ordered: number;
    qty_picked: number | null;
    qty_shipped: number | null;
    qty_refused?: number;
    /** How much of qty_refused an Admin corrected to delivered. */
    qty_refusal_corrected?: number;
    unit_price_cents: number;
    short_reason?: string | null;
    /** A one-way keg line's channel fee, set when the line is saved and fixed once the order is submitted (order_lines.one_way_fee_cents). */
    one_way_fee_cents?: number | null;
    /** A brand and format read name the line (lineLabel); formats also carries the package facts and pallet fit get_order embeds. */
    skus: OrderLineSku;
  }[];
  /** order_deposit_lines, one per returnable keg line. */
  deposits?: { order_line_id: string; description: string; qty_ordered: number; unit_price_cents: number; amount_cents: number }[];
  events: {
    id: string;
    event: string;
    actor: string;
    payload: Record<string, unknown>;
    created_at: string;
  }[];
  /** SKUs an adjustment mentions that are on no line now, for the history's names. */
  eventSkus?: (NonNullable<BrandedSku> & { id: string })[];
  atp: { sku_id: string; qty: number }[];
  /** get_order_cogs, passed only for roles that may run it. */
  cogs?: OrderCogs;
  /** Admin/Sales-only confirmation diagnostics; undefined means the caller may not read them. */
  emailStatuses?: { state: "pending" | "sending" | "accepted" | "blocked" | "suppressed"; last_error: string | null }[];
  /** Display name by user id: staff names (list_team_members) and the
   *  customer's portal emails (list_customer_users). An actor in neither, such
   *  as revoked staff, reads "a user not on the team". */
  actorNames?: Record<string, string>;
};


/** One side of a lines_adjusted event as [SKU ID, quantity] pairs: `lines` is a list, `before` an object keyed by SKU. */
function skuQuantities(entries: unknown): (readonly [string, number])[] {
  if (!entries) return [];
  return Array.isArray(entries)
    ? (entries as { sku_id: string; qty: number }[]).map((l) => [l.sku_id, l.qty] as const)
    : Object.entries(entries as Record<string, number>);
}

/** ship_to is the ship-to's name when the change was made; changes recorded before ship-tos could change have none. */
type OrderDetails = Pick<OrderSnapshot["order"], "requested_ship_date" | "po_number"> & { ship_to?: string | null; note?: string | null };
const shipDateText = (date: string | null) => (date ? formatDate(date) : "Not scheduled");
const poText = (po: string | null) => po?.trim() || "Not specified";

/** What set_order_date_and_po moved: "Requested ship date Nov 2, 2026 to Nov 9, 2026", naming only the fact that changed. */
function orderDetailsChange({ before, ...after }: OrderDetails & { before: OrderDetails }): string {
  return [
    before.ship_to === after.ship_to ? "" : `Ship-to ${before.ship_to} to ${after.ship_to}`,
    before.requested_ship_date === after.requested_ship_date ? "" : `Requested ship date ${shipDateText(before.requested_ship_date)} to ${shipDateText(after.requested_ship_date)}`,
    before.po_number === after.po_number ? "" : `Customer PO ${poText(before.po_number)} to ${poText(after.po_number)}`,
    before.note === after.note ? "" : `Note ${before.note || "Not specified"} to ${after.note || "Not specified"}`,
  ].filter(Boolean).join("; ");
}

/** Send only changed fields: a stale sheet must not undo someone else's edit. */
export function changedOrderDetails(sheet: {
  date: string; po: string; shipTo: string; note: string;
  openedDate: string; openedPo: string; openedShipTo: string; openedNote: string;
}) {
  return {
    requestedShipDate: sheet.date === sheet.openedDate ? undefined : sheet.date || null,
    poNumber: sheet.po === sheet.openedPo ? undefined : sheet.po,
    shipToId: sheet.shipTo === sheet.openedShipTo ? undefined : sheet.shipTo,
    note: sheet.note === sheet.openedNote ? undefined : sheet.note,
  };
}

/** Every SKU the order's line adjustments mention, on the order now or not. */
export function adjustedSkuIds(events: { event: string; payload: unknown }[]): string[] {
  const mentioned = events.filter((e) => e.event === "lines_adjusted").flatMap((e) => {
    const { before, lines } = e.payload as { before?: unknown; lines?: unknown };
    return [...skuQuantities(before), ...skuQuantities(lines)];
  });
  return [...new Set(mentioned.map(([skuId]) => skuId))];
}

function lineChange(entries: unknown, skuNames: Map<string, string>): string {
  if (!entries) return "—";
  return skuQuantities(entries).map(([skuId, qty]) => `${skuNames.get(skuId) ?? "line"} ${qty}`).join(", ");
}

function lineWarning(picked: number | null, ordered: number, atp?: number): string | undefined {
  if (picked !== null && picked > ordered) return `Picked ${picked}, more than ordered`;
  if (atp !== undefined && atp < 0) return "Available is below zero";
  return undefined;
}

/** The saved allocation is already included in ATP. Only the change consumes more or releases stock. */
export function previewOrderLines(model: OrderViewModel, edits: {
  qtys: Record<string, string>; qtyErrors: Record<string, string>; removed: string[];
}): OrderViewModel {
  const showAvailable = model.columns.some(([, field]) => field === "atp");
  const lines: OrderLineView[] = [];
  for (const line of model.lines) {
    if (edits.removed.includes(line.key)) continue;
    const typed = edits.qtys[line.key];
    if (typed === line.ordered || edits.qtyErrors[line.key]) {
      lines.push(line);
      continue;
    }
    const qty = Number(typed);
    const available = fromTicks(toTicks(Number(line.atp)) + toTicks(Number(line.ordered)) - toTicks(qty));
    const picked = line.picked === "Not recorded" ? null : Number(line.picked);
    lines.push({ ...line, amount: money(orderLineCents(qty, line.unitCents)), atp: String(available),
      warning: lineWarning(picked, qty, showAvailable ? available : undefined) });
  }
  return { ...model, lines, summary: { ...model.summary, note: `From the last save. ${model.summary.note}` } };
}

/** Availability matters until the order is picked: before submit nothing is
 *  promised, and once picked or shipped the stock is already counted out. */
const awaitsStock = (status: OrderStatus) => status === "submitted" || status === "confirmed";

/** A picked quantity can outlive the picked state (re-opened to confirmed by
 *  an adjustment, or cancelled), so Picked and Shipped follow the lines. */
function lineColumns(status: OrderStatus, lines: OrderSnapshot["lines"]): OrderLineColumn[] {
  const shows = { picked: lines.some((l) => l.qty_picked !== null), shipped: lines.some((l) => l.qty_shipped !== null), atp: awaitsStock(status) };
  return LINE_COLUMNS.filter(([, field]) => field === "ordered" || field === "unitPrice" || shows[field]);
}

const qtyText = (qty: number | null) => (qty === null ? "Not recorded" : String(qty));

/** qty × cents rounded to the nearest cent, half up, the way the database
 *  rounds a numeric line amount. qty is numeric(12,2), so it is scaled to
 *  whole hundredths first: the product stays an exact integer, where a float
 *  product (1.15 × 50 = 57.4999…) would round the wrong way.
 *  ponytail: exact only while hundredths × cents stays under 2^53 (about
 *  9×10^15, e.g. 1,000,000 units at $900,000 each); no order comes near it. */
export function orderLineCents(qty: number, unitCents: number): number {
  const hundredths = Math.round(Number(qty) * 100) * Number(unitCents);
  return Math.floor((hundredths + 50) / 100);
}

/** The delivery destination shown on staff order and confirmation screens. */
export function orderShipTo(order: Pick<OrderSnapshot["order"], "pickup" | "ship_tos">): string | undefined {
  return order.pickup ? "Pickup" : order.ship_tos ? shipToLine(order.ship_tos) : undefined;
}

/** The order's money summary: the before-tax order amount for a submitted
 *  wholesale order, an items estimate for a draft (or a draft cancelled before
 *  it was ever submitted, since keg charges freeze at submit), nothing payable
 *  for a transfer. A total needs every charge collection; an undefined
 *  deposits list or line fee means it was not supplied, which is not the same
 *  as none. */
export function orderSummary(
  order: Pick<OrderSnapshot["order"], "kind" | "status">,
  lines: Pick<OrderSnapshot["lines"][number], "qty_ordered" | "unit_price_cents" | "one_way_fee_cents">[],
  deposits: OrderSnapshot["deposits"],
  events: OrderSnapshot["events"],
): PriceSummaryModel {
  if (order.kind === "taproom_transfer") return { rows: [], note: "Taproom transfer · not a customer charge. No invoice or balance due." };
  const itemsCents = lines.reduce((sum, l) => sum + orderLineCents(l.qty_ordered, l.unit_price_cents), 0);
  const items = money(itemsCents);
  if (order.status === "draft" || cancelledAsDraft(order.status, events)) {
    return {
      rows: [{ label: "Keg deposits and fees", value: "Not finalized until submission" }],
      total: { label: "Items estimate", value: items },
      note: "Prices and one-way keg fees are from the last save.",
    };
  }
  if (!deposits || lines.some((l) => l.one_way_fee_cents === undefined)) {
    return { rows: [{ label: "Ordered items", value: items }], note: "Order amount unavailable: complete charge and line data required." };
  }
  const depositCents = deposits.reduce((sum, d) => sum + Number(d.amount_cents), 0);
  const feeCents = lines.reduce((sum, l) => sum + (l.one_way_fee_cents ? orderLineCents(l.qty_ordered, l.one_way_fee_cents) : 0), 0);
  const total = money(itemsCents + depositCents + feeCents);
  // A keg charge row shows only when it adds something; $0 rows are noise.
  const rows = [
    { label: "Ordered items", value: items },
    ...(depositCents ? [{ label: "Returnable keg deposits", value: money(depositCents) }] : []),
    ...(feeCents ? [{ label: "One-way keg fees", value: money(feeCents) }] : []),
  ];
  if (order.status === "cancelled") {
    return { rows, total: { label: "Cancelled order amount · before tax", value: total }, note: "Not an amount to collect." };
  }
  if (order.status === "shipped") {
    return { rows, total: { label: "Order amount · before tax", value: total }, note: "What was ordered. The invoiced amount can differ." };
  }
  return { rows, total: { label: "Order amount · before tax", value: total }, note: "Not an invoice. The invoiced amount can differ." };
}

function restockNoteFor(order: OrderSnapshot["order"], lines: OrderSnapshot["lines"]): string | undefined {
  if (!order.needs_restock) return undefined;
  const bits = lines.flatMap((l) => {
    const extra = stagedQty(order.status, l);
    return extra > 0 ? [`${extra} ${lineLabel(l.skus).name}`] : [];
  });
  if (!bits.length) return "Staged beer stayed on the floor after this order changed.";
  return `Put back ${bits.join(", ")}. They stayed staged after the order changed.`;
}

/** Cost, then margin; with uncosted units the margin is withheld and the gap named, so a partial cost never reads as a full one.
 *  Only absent sale movements mean no shipped stock was recorded; zero money can also mean a full return or free beer. */
function costLineFor(order: OrderSnapshot["order"], cogs?: OrderCogs): string | undefined {
  if (!cogs || order.kind !== "wholesale" || order.status !== "shipped") return undefined;
  if (!cogs.has_sale_movements) return "No shipped stock recorded";
  if (cogs.uncosted_qty > 0) return `${money(cogs.cost_cents)} · ${plural(cogs.uncosted_qty, "unit")} without cost, margin withheld`;
  return cogs.margin_pct === null ? money(cogs.cost_cents) : `${money(cogs.cost_cents)} · margin ${cogs.margin_pct}%`;
}

/** Warns while an open order's buyer may not know it is confirmed. A customer with no portal buyer never gets the email, so that is no warning. */
function emailNoteFor(order: OrderSnapshot["order"], emailStatuses: OrderSnapshot["emailStatuses"]): string | undefined {
  const open = order.status === "confirmed" || order.status === "picked";
  const stopped = emailStatuses?.some((email) => email.state === "blocked" && email.last_error !== "no_recipient");
  return open && stopped
    ? "MGR stopped sending a buyer’s confirmation email, so it may not have arrived. Read the reason in Confirmation email under Order details, then tell the buyer the order is confirmed."
    : undefined;
}

/** Map a get_order payload onto OrderView's model. Inventory frames pass a
 *  fixture snapshot through this same function. */
export function toOrderViewProps({ order, lines, events, eventSkus = [], atp, locations, deliveryOutcome, invoice, backHref, timeZone, cogs, deposits, actorNames, emailStatuses }: OrderSnapshot): OrderViewModel {
  const atpMap = new Map(atp.map((a) => [a.sku_id, Number(a.qty)]));
  const skuNames = new Map([...eventSkus.map((sku) => [sku.id, lineLabel(sku).name] as const), ...lines.map((l) => [l.sku_id, lineLabel(l.skus).name] as const)]);
  const lineNames = new Map(lines.map((l) => [l.id, lineLabel(l.skus).name]));
  const source = order.from_location_id ? locations?.find((l) => l.id === order.from_location_id)?.name : undefined;
  const state = shownState(order.status, order.needs_restock, deliveryOutcome ?? null, Boolean(order.pickup), order.kind);
  const shipTo = orderShipTo(order);
  return {
    backHref,
    title: docNo("ORD", order.order_no, "Order"),
    customer: orderParty(order),
    kind: order.kind === "taproom_transfer" ? "Taproom transfer" : order.sale_channels?.name ?? "Wholesale",
    currentState: `${state.label}${order.needs_restock ? " · restock pending" : ""}`,
    stateTone: order.needs_restock ? "w" : order.status === "cancelled" ? "" : "ok",
    next: `Next: ${sentenceCase(state.next)}`,
    timeZone,
    facts: [
      { label: "Fulfillment source", value: source ?? "Not specified" },
      // A transfer has no ship-to; the heading names its taproom.
      ...(order.kind === "wholesale" || order.pickup ? [{ label: "Ship-to", value: shipTo ?? "Not specified" }] : []),
      { label: "Requested ship date", value: shipDateText(order.requested_ship_date) },
      ...(order.shipped_at ? [{ label: "Shipped", value: formatDate(order.shipped_at, timeZone) }] : []),
      ...(order.kind === "wholesale" ? [{ label: "Customer PO", value: poText(order.po_number) }] : []),
      ...(invoice ? [{ label: "Invoice", value: docNo("INV", invoice.invoice_no, "Invoice"), ...(backHref ? { href: `/invoices/${invoice.id}` } : {}) }] : []),
      ...(order.kind === "wholesale" && emailStatuses !== undefined ? [{ label: "Confirmation email", value: emailDeliveryWorkflow(emailStatuses).recovery, wide: true }] : []),
      ...(order.note ? [{ label: "Note", value: order.note, wide: true }] : []),
    ],
    summary: orderSummary(order, lines, deposits, events),
    costLine: costLineFor(order, cogs),
    restockNote: restockNoteFor(order, lines),
    repickNote: orderNeedsRepick(order) ? "Changed after pick: count the added or raised lines; the rest is already staged." : undefined,
    emailNote: emailNoteFor(order, emailStatuses),
    putBackHref: order.needs_restock ? (backHref ? `/orders/${order.id}/restock` : "#") : undefined,
    editHref: orderAllows("update_draft_order", order.status) ? (backHref ? `/orders/${order.id}/edit` : "#") : undefined,
    confirmHref: orderAllows("confirm_order", order.status) ? (backHref ? `/orders/${order.id}/confirm` : "#") : undefined,
    canReorderRefused: canReorderRefused(order, lines, events),
    columns: lineColumns(order.status, lines),
    lines: lines.map((l) => {
      const ordered = Number(l.qty_ordered);
      const picked = l.qty_picked === null ? null : Number(l.qty_picked);
      const shipped = l.qty_shipped === null ? null : Number(l.qty_shipped);
      const qtyAtp = atpMap.get(l.sku_id);
      return {
        key: l.id,
        ...lineLabel(l.skus),
        ordered: qtyText(ordered),
        picked: qtyText(picked),
        shipped: qtyText(shipped),
        atp: String(qtyAtp ?? 0),
        unitPrice: money(Number(l.unit_price_cents)),
        unitCents: l.unit_price_cents,
        amount: money(orderLineCents(ordered, l.unit_price_cents)),
        shortReason: l.short_reason ?? undefined,
        warning: lineWarning(picked, ordered, awaitsStock(order.status) ? qtyAtp : undefined),
      };
    }),
    kegCharges: [
      ...(deposits ?? []).map((d) => ({ key: `deposit-${d.order_line_id}`, name: `${d.description} · ${lineNames.get(d.order_line_id) ?? "Line"}`,
        detail: `${Number(d.qty_ordered)} × ${money(d.unit_price_cents)} · captured on the order`, amount: money(Number(d.amount_cents)) })),
      ...lines.filter((l) => l.one_way_fee_cents).map((l) => ({ key: `fee-${l.id}`, name: `One-way keg fee · ${lineLabel(l.skus).name}`,
        detail: `${Number(l.qty_ordered)} × ${money(l.one_way_fee_cents!)} · captured on the order`, amount: money(orderLineCents(l.qty_ordered, l.one_way_fee_cents!)) })),
    ],
    events: events.map((e) => {
      const reason = typeof e.payload.reason === "string" ? e.payload.reason.trim() : "";
      let detail = reason;
      if (e.event === "lines_adjusted") {
        // A change after confirm names its reason code first; the reason is then its note.
        const why = [typeof e.payload.reason_code === "string" ? sentenceCase(e.payload.reason_code) : "", reason].filter(Boolean).join(": ");
        detail = `${lineChange(e.payload.before, skuNames)} to ${lineChange(e.payload.lines, skuNames)}${why ? ` (${why})` : ""}`;
      } else if (e.event === "pickup_changed") {
        detail = e.payload.pickup ? "Delivery to pickup" : "Pickup to delivery";
      } else if (e.event === "details_changed") {
        detail = orderDetailsChange(e.payload as Parameters<typeof orderDetailsChange>[0]);
      } else if (e.event === "reorder_created") {
        detail = docNo("ORD", typeof e.payload.order_no === "number" ? e.payload.order_no : null, "Draft");
      }
      return {
        key: e.id,
        at: formatDateTime(e.created_at, timeZone),
        event: sentenceCase(e.event),
        ...(actorNames ? { by: actorNames[e.actor] ?? "a user not on the team" } : {}),
        detail,
      };
    }),
    palletFit: order.status === "shipped" || order.status === "cancelled" ? [] : palletFit(lines.map((l) => {
      const f = l.skus?.formats;
      return { qty: Number(l.qty_ordered), packageType: f?.package_type ?? null, kegSize: f?.keg_size ?? null, unitsPerCase: f?.units_per_case ?? null, palletFit: f?.pallet_fit ?? null };
    })),
  };
}

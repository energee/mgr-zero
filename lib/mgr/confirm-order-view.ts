// lib/mgr/confirm-order-view.ts — view-model for the Confirm order review.
import { formatDate } from "@/lib/date-format";
import { brandLabel, byBrand, type BrandedSku } from "./brand-lines";
import { docNo, orderParty } from "./doc-no";
import { bbl, roundBbl, type ReleaseRow } from "./release-view";
import { money } from "./money";
import { orderLineCents, orderShipTo, orderSummary, type OrderSnapshot, type OrderViewModel } from "./order-view";
import { orderQtyError } from "@/lib/order-form-rules";
import { plural } from "./plural";
import { fromTicks, toTicks } from "./quantity-input";

export type ConfirmOrderLineView = {
  key: string;
  /** Brand heading; lines arrive grouped by it (brand-lines.ts). */
  group?: string;
  /** The brand's alias, muted under the brand heading. */
  alias?: string;
  /** Format under the brand, or the SKU name when it has no brand and format. */
  name: string;
  /** qty_ordered; Confirm order edits it in place. */
  qty: number;
  /** Source stock, brewery-wide ATP, unit price and current line amount. */
  detail: string;
  tone?: "" | "w" | "ok";
  /** "Short at {source}" when physical stock less outgoing commitments cannot
   *  cover the line, else "More than available" when it oversells ATP.
   *  These are warnings: confirming stays staff's call. */
  warning?: string;
  /** Portal release problems to settle before confirming: "Release withdrawn",
   *  "Release closed: batch cancelled", "Slipped: …" when the batch is now
   *  ready after the requested date, "Over release: …" when the release was
   *  lowered below what is confirmed and pre-ordered on it. */
  flags: string[];
};

export type ConfirmOrderViewModel = {
  backHref?: string;
  title: string;
  orderHref: string;
  where: string;
  facts: OrderViewModel["facts"];
  summary?: OrderViewModel["summary"];
  emailNotice?: string;
  inventoryHref?: string;
  fulfillmentSource?: string;
  lines: ConfirmOrderLineView[];
  /** One message naming every short line, or null when all are covered. */
  shortageNote: string | null;
};

export type ConfirmOrderSnapshot = {
  backHref?: string;
  order: {
    id: string;
    order_no: number | null;
    kind: OrderSnapshot["order"]["kind"];
    status: OrderSnapshot["order"]["status"];
    po_number: string | null;
    note: string | null;
    ship_tos: OrderSnapshot["order"]["ship_tos"];
    pickup?: boolean;
    requested_ship_date: string | null;
    from_location_id: string;
    customers: { name: string } | null;
    to_location?: { name: string } | null;
  };
  lines: { id: string; sku_id: string; qty_ordered: number; unit_price_cents: number; one_way_fee_cents: number | null; release_id?: string | null; skus: BrandedSku }[];
  deposits: NonNullable<OrderSnapshot["deposits"]>;
  buyerCount?: number;
  atp: { sku_id: string; qty: number }[];
  sourceOnHand?: { sku_id: string; qty: number }[];
  /** Receivable beer on open outgoing stock transfers, not yet removed from on-hand. */
  sourceTransferCommitted?: { sku_id: string; qty: number }[];
  locations: { id: string; name: string }[];
  /** list_releases for the releases the lines order from. */
  releases?: ReleaseRow[];
};

/** Why a release line needs a look before confirming (see ConfirmOrderLineView.flags). */
function releaseFlags(release: ReleaseRow | undefined, requested: string | null): string[] {
  if (!release) return [];
  const ordered = release.confirmed + release.preordered;
  return [
    release.withdrawn_at ? "Release withdrawn" : "",
    release.cancelled ? "Release closed: batch cancelled" : "",
    release.ready_on && requested && release.ready_on > requested ? `Slipped: batch ready ${formatDate(release.ready_on)}` : "",
    release.qty != null && ordered > release.qty ? `Over release: ${ordered} ordered of ${release.qty}` : "",
    // The batch's pool was lowered under what is ordered across its packages.
    release.pool_bbl != null && roundBbl(release.pool_left_bbl ?? 0) < 0 ? `Over pool: batch is ${bbl(-(release.pool_left_bbl ?? 0))} bbl over its ${bbl(release.pool_bbl)} bbl` : "",
  ].filter(Boolean);
}

/** The two ways a line can ask for too much: more than its source holds, or more than the brewery can still
 *  promise (`available`, before this line). A figure left undefined was not read, so it is not judged. */
export function lineShortage(qty: number, atSource: number | undefined, available: number | undefined) {
  return { short: atSource !== undefined && atSource < qty, oversold: available !== undefined && available - qty < 0 };
}

/**
 * `atp` is brewery ATP before this order: a submitted order is not allocated
 * until confirm_order, so its own quantity is not yet subtracted. A line
 * oversells when `atp - qty_ordered < 0` (#415). A SKU missing from `atp`
 * stays unjudged rather than read as 0. A line short at the source is named
 * once, under the source shortage; the per-line `w` tone marks every short line.
 * Lines come grouped by brand, each named by its format (brand-lines.ts).
 */
export function toConfirmOrderViewProps({ order, lines, deposits, buyerCount = 0, atp, sourceOnHand, sourceTransferCommitted = [], locations, releases = [], backHref }: ConfirmOrderSnapshot): ConfirmOrderViewModel {
  const atpMap = new Map(atp.map((a) => [a.sku_id, Number(a.qty)]));
  const sourceMap = new Map(sourceOnHand?.map((row) => [row.sku_id, Number(row.qty)]));
  const committedMap = new Map(sourceTransferCommitted.map(row => [row.sku_id, Number(row.qty)]));
  const sourceName = locations.find((l) => l.id === order.from_location_id)?.name ?? "source";
  const ships = order.requested_ship_date ? ` · ships ${formatDate(order.requested_ship_date)}` : "";
  const judged = byBrand(lines).map((l): JudgedLine => {
    const onHandQty = sourceOnHand === undefined ? undefined : sourceMap.get(l.sku_id) ?? 0;
    const committedQty = committedMap.get(l.sku_id) ?? 0;
    const sourceQty = onHandQty === undefined ? undefined : fromTicks(toTicks(onHandQty) - toTicks(committedQty));
    const qtyAtp = atpMap.get(l.sku_id);
    return { l, onHandQty, committedQty, sourceQty, qtyAtp, ...lineShortage(l.qty_ordered, sourceQty, qtyAtp) };
  });
  const submitted = order.status === "submitted";
  const wholesale = order.kind === "wholesale";
  const state = `${submitted ? "Submitted" : "Confirmed"}${ships}`;
  const shipTo = orderShipTo(order);
  const quantitiesValid = lines.every(l => !orderQtyError(String(l.qty_ordered)));
  let summary: OrderViewModel["summary"] | undefined;
  if (wholesale) {
    summary = { rows: [], note: "Enter valid quantities to see the order amount." };
    if (quantitiesValid) {
      // Deposits follow edited quantities along with items and one-way fees.
      const quantities = new Map(lines.map(l => [l.id, l.qty_ordered]));
      const currentDeposits = deposits.map(d => {
        const qty = quantities.get(d.order_line_id)!;
        return { ...d, qty_ordered: qty, amount_cents: orderLineCents(qty, d.unit_price_cents) };
      });
      summary = orderSummary(order, lines, currentDeposits, []);
    }
  }
  return {
    backHref,
    title: docNo("ORD", order.order_no, "Order"),
    orderHref: `/orders/${order.id}`,
    where: orderParty(order),
    facts: [
      { label: "State", value: state },
      { label: "Fulfillment source", value: sourceName },
      ...(wholesale && shipTo ? [{ label: "Ship-to", value: shipTo }] : []),
      ...(wholesale && order.po_number ? [{ label: "Customer PO", value: order.po_number }] : []),
      ...(order.note ? [{ label: "Note", value: order.note, wide: true }] : []),
    ],
    summary,
    emailNotice: submitted && wholesale && buyerCount > 0 ? `Confirming emails ${plural(buyerCount, "buyer")}.` : undefined,
    inventoryHref: submitted && judged.some(j => j.short) ? "/inventory" : undefined,
    fulfillmentSource: sourceName,
    lines: judged.map(({ l, onHandQty, committedQty, sourceQty, qtyAtp, short, oversold }) => {
      const flags = releaseFlags(releases.find((r) => r.id === l.release_id), order.requested_ship_date);
      return {
        key: l.id,
        ...brandLabel(l.skus),
        qty: Number(l.qty_ordered),
        detail: [
          onHandQty === undefined ? "" : `${onHandQty} on hand at ${sourceName}`,
          onHandQty !== undefined && committedQty > 0 ? `${committedQty} on outgoing transfers · ${formatSigned(sourceQty!)} uncommitted at ${sourceName}` : "",
          qtyAtp === undefined ? "" : `${qtyAtp} available, all locations`,
          oversold ? `leaves ${formatSigned(qtyAtp! - l.qty_ordered)}` : "",
          ...(wholesale ? [`${money(l.unit_price_cents)} each`] : []),
          ...(wholesale && quantitiesValid ? [`${money(orderLineCents(l.qty_ordered, l.unit_price_cents))} amount`] : []),
          ...flags,
        ].filter(Boolean).join(" · "),
        tone: short || oversold || flags.length ? "w" : "",
        ...(short ? { warning: `Short at ${sourceName}` } : oversold ? { warning: "More than available" } : {}),
        flags,
      };
    }),
    shortageNote: submitted ? shortageNote(judged, sourceName) : null,
  };
}

type JudgedLine = { l: ConfirmOrderSnapshot["lines"][number]; onHandQty?: number; committedQty: number; sourceQty?: number; qtyAtp?: number; short: boolean; oversold: boolean };

/** One message for the whole order. Name each line once, under its physical
 *  shortage, transfer priority decision or ATP oversell. */
function shortageNote(judged: JudgedLine[], sourceName: string): string | null {
  const short: string[] = [];
  const promised: string[] = [];
  const oversold: string[] = [];
  for (const j of judged) {
    const name = j.l.skus?.name ?? "Line";
    if (j.short) {
      if (j.onHandQty! < j.l.qty_ordered) short.push(name);
      else promised.push(name);
    } else if (j.oversold) oversold.push(name);
  }
  const parts = [
    short.length ? `Short at ${sourceName}: ${short.join(", ")}. Add stock at ${sourceName} before picking, or confirm knowing the full quantity cannot be picked there.` : "",
    promised.length ? `Beer promised to outgoing transfers at ${sourceName}: ${promised.join(", ")}. Decide which goes first, or change or cancel the transfer; you can still confirm this order.` : "",
    oversold.length ? `Confirming promises more than is available for ${oversold.join(", ")}; that stays your call.` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

/** A negative count with a true minus sign, as an operator reads it. */
export function formatSigned(n: number): string {
  return n < 0 ? `−${Math.abs(n)}` : String(n);
}

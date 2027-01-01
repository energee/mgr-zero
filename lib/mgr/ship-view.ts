// lib/mgr/ship-view.ts — view-model for Ship (invoice now and on delivery).
import { docNo, orderParty } from "./doc-no";
import { formatDate } from "@/lib/date-format";
import { lineLabel, type BrandedSku } from "./brand-lines";
import { saleVolume } from "@/lib/volume";
import type { ShipSources } from "@/lib/commands/orders";
import { stateOrCountry } from "./ship-to-view";
import { fromTicks, toTicks } from "./quantity-input";

export type ShipLineView = {
  key: string;
  /** "Brand · Format" (lineLabel), or the SKU name. */
  name: string;
  /** The brand's alias, muted under the name. */
  alias?: string;
  detail: string;
  qty: number;
  picked: number;
  tone?: "" | "w" | "ok";
  /** The line's stored short reason, which prefills the Reason field. */
  shortReason?: string;
};

export type ShipViewModel = {
  backTo: string;
  backHref?: string;
  title: string;
  subtitle: string;
  fulfillmentSource: string;
  lines: ShipLineView[];
  /** Every short line with the amount this shipment cancels, or absent when all of the order ships. */
  shortNote?: string;
  /** A pickup order is invoiced when it ships: ship_order refuses on_delivery for it. */
  pickup: boolean;
  invoiceTiming: "now" | "on_delivery";
  tape: [string, string][];
};

export type ShipSnapshot = {
  backHref?: string;
  order: {
    id: string;
    order_no: number | null;
    from_location_id: string;
    pickup?: boolean;
    customers?: { name: string } | null;
    to_location?: { name: string } | null;
    requested_ship_date?: string | null;
    ship_tos?: { country: string; city?: string | null; state: string | null } | null;
  };
  lines: {
    id: string;
    sku_id: string;
    qty_ordered: number;
    qty_picked: number | null;
    qty_shipped: number | null;
    bbl_per_unit?: number;
    short_reason?: string | null;
    skus: BrandedSku;
  }[];
  locations: { id: string; name: string }[];
  invoiceTiming?: "now" | "on_delivery";
};

/** Customer, destination and requested day, shared by Pick and Ship. */
export function orderFulfillmentSubtitle(order: ShipSnapshot["order"]): string {
  const destination = order.pickup ? "pickup" : [order.ship_tos?.city, order.ship_tos?.state].filter(Boolean).join(", ");
  return [orderParty(order), destination, order.requested_ship_date ? `ships ${formatDate(order.requested_ship_date)}` : ""].filter(Boolean).join(" · ");
}

/** "Cooler A · L-0901 · 12 available": one bin and lot holding a line's beer, on Pick and on Ship. */
export function shipSourceLabel(stock: ShipSources["stock"][number], bins: { id: string; name: string }[]): string {
  return `${bins.find((bin) => bin.id === stock.bin_id)?.name ?? stock.bin_id} · ${stock.lot_code ?? "Untracked / legacy stock"} · ${stock.qty} available`;
}

const pickedOf = (l: ShipSnapshot["lines"][number]) => Number(l.qty_picked ?? 0);
const shipOf = (l: ShipSnapshot["lines"][number]) => Number(l.qty_shipped ?? pickedOf(l));

/** The quantity a line should ship: what was ordered, or the pick when an older line was picked above its order. */
const dueOf = (l: ShipSnapshot["lines"][number]) => Math.max(Number(l.qty_ordered), pickedOf(l));

/** a − b without a binary fraction such as 0.19999999999999996. */
const minus = (a: number, b: number) => fromTicks(toTicks(a) - toTicks(b));

/** A line shipping less than was ordered needs a reason, however it was picked; ship_order refuses it without one (#2528). */
export const shipsShort = (l: ShipSnapshot["lines"][number], qty: number) => qty < dueOf(l);

/** Map get_order plus proposed ship qtys (qty_shipped, else qty_picked). */
export function toShipViewProps({ order, lines, locations, invoiceTiming: asked = "now", backHref }: ShipSnapshot): ShipViewModel {
  const pickup = Boolean(order.pickup);
  const invoiceTiming = pickup ? "now" : asked;
  const source = locations.find((l) => l.id === order.from_location_id)?.name ?? "—";
  const dest = stateOrCountry(order.ship_tos);
  const short = lines.filter((l) => shipsShort(l, shipOf(l)));
  const tape: [string, string][] = [];
  for (const l of lines) {
    const qty = shipOf(l);
    if (qty <= 0) continue;
    const { name } = lineLabel(l.skus);
    tape.push([`−${qty} ${name} · removed for sale${dest ? ` · ships to ${dest}` : ""}`, saleVolume(qty, l.bbl_per_unit)]);
  }
  for (const line of lines) {
    const released = minus(pickedOf(line), shipOf(line));
    if (released > 0) tape.push([`${released} ${lineLabel(line.skus).name} released · restock`, ""]);
  }
  tape.push(invoiceTiming === "on_delivery"
    ? ["invoice number", "deferred to delivery"]
    : ["invoice number", "assigned on commit"]);
  const cancelled = short.map((l) => `${minus(dueOf(l), shipOf(l))} ${lineLabel(l.skus).name}`);
  return {
    backTo: docNo("ORD", order.order_no, "Order"),
    backHref,
    title: "Ship",
    subtitle: orderFulfillmentSubtitle(order),
    fulfillmentSource: source,
    lines: lines.map((l) => {
      const ordered = Number(l.qty_ordered);
      const picked = pickedOf(l);
      const qty = shipOf(l);
      return {
        key: l.id,
        ...lineLabel(l.skus),
        detail: short.length ? `ordered ${ordered} · picked ${picked}` : `picked ${picked}`,
        qty,
        picked,
        tone: shipsShort(l, qty) ? "w" : "ok",
        shortReason: l.short_reason ?? undefined,
      };
    }),
    shortNote: cancelled.length ? `Ships short. Cancelled, with no backorder: ${cancelled.join(", ")}.` : undefined,
    pickup,
    invoiceTiming,
    tape,
  };
}

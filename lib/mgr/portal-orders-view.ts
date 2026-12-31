// lib/mgr/portal-orders-view.ts — view-model for portal Order history.
// portal_orders rows plus buyerStatus; drafts continue and shipped rows reorder.
// A submitted order with a release line reads as a pre-order.
import { plural } from "@/lib/mgr/plural";
import type { EmptyState } from "./empty-state";
import { docNo } from "./doc-no";
import { money } from "./money";
import { orderLineCents } from "./order-view";
import type { BrandedSku } from "./brand-lines";
import { portalChargedQuantity } from "./portal-order-view";
import { buyerStatus } from "./order-status";
import { formatDate } from "@/lib/date-format";
import { buyerOrderAction } from "./commerce-workflow";

export type PortalOrdersRowView = {
  key: string;
  title: string;
  detail: string;
  beers: string;
  href: string;
  actionHref?: string;
  verb?: "Reorder" | "Continue / edit";
  warning?: boolean;
};

export type PortalOrdersViewModel = {
  rows: PortalOrdersRowView[];
  info: string;
  /** The brewery's phone for the buyer, drawn as a call link after info; null or absent when the brewery set none. */
  breweryPhone?: string | null;
  empty?: EmptyState;
};

export type PortalOrdersLineSnapshot = {
  id: string;
  qty_ordered: number;
  qty_shipped: number | null;
  qty_refused?: number;
  unit_price_cents?: number | null;
  /** The line's frozen one-way keg fee and deposit, each per keg; null when it carries none. */
  one_way_fee_cents?: number | null;
  deposit_cents?: number | null;
  /** The release this line orders from (portal releases); null or absent for stock. */
  release_id?: string | null;
  skus?: BrandedSku;
};

export type PortalOrdersSnapshot = {
  breweryName: string;
  /** breweries.customer_phone; null or absent when the brewery set none. */
  breweryPhone?: string | null;
  /** breweries.timezone: the day a shipped_at falls on. Needed only when a row has shipped_at. */
  timeZone?: string;
  orders: {
    id: string;
    order_no: number | null;
    status: string;
    requested_ship_date: string | null;
    /** orders.shipped_at; null until the order ships. */
    shipped_at?: string | null;
    invoice_timing?: "now" | "on_delivery" | null;
    order_lines: PortalOrdersLineSnapshot[];
  }[];
};

/** What the lines come to before tax, keg deposits and fees included. A draft counts items only: its deposits are
 *  not set yet. A cancelled order has no total, as on its page. */
function lineTotal({ status, order_lines: lines, invoice_timing }: PortalOrdersSnapshot["orders"][number]): number | undefined {
  if (!lines.length || status === "cancelled") return undefined;
  let total = 0;
  for (const line of lines) {
    if (typeof line.unit_price_cents !== "number") return undefined;
    const qty = portalChargedQuantity(line, invoice_timing);
    total += orderLineCents(qty, line.unit_price_cents);
    if (status !== "draft") total += orderLineCents(qty, line.deposit_cents ?? 0) + orderLineCents(qty, line.one_way_fee_cents ?? 0);
  }
  return total;
}

function beerSummary(lines: PortalOrdersLineSnapshot[]): string {
  const names = new Set<string>();
  for (const { skus } of lines) {
    if (skus) names.add(skus.brands?.name ?? skus.name);
  }
  const first = [...names].slice(0, 2).join(", ");
  return names.size > 2 ? `${first} + ${names.size - 2} more` : first;
}

function shortCopy(lines: PortalOrdersLineSnapshot[]): string | undefined {
  const shorts = lines.filter((l) => l.qty_shipped !== null && Number(l.qty_shipped) < Number(l.qty_ordered));
  if (shorts.length === 0) return undefined;
  const n = shorts.reduce((sum, l) => sum + (Number(l.qty_ordered) - Number(l.qty_shipped)), 0);
  const cases = shorts.every((l) => /case/i.test(l.skus?.name ?? ""));
  return cases ? `adjusted · ${plural(n, "case")} short` : `adjusted · ${n} short`;
}

/** Map a portal_orders payload onto PortalOrdersView. */
export function toPortalOrdersViewProps({ breweryName, breweryPhone, timeZone, orders }: PortalOrdersSnapshot): PortalOrdersViewModel {
  return {
    empty: orders.length === 0 ? { title: "No orders yet" } : undefined,
    info: `To change a placed order, contact ${breweryName}.`,
    breweryPhone,
    rows: orders.map((o) => {
      const adjusted = shortCopy(o.order_lines);
      const shippedOn = o.shipped_at ? formatDate(o.shipped_at, timeZone) : undefined;
      // A short line has shipped, so its adjusted copy follows the shipped day.
      const status = adjusted ? (shippedOn ? `${buyerStatus("shipped", null, shippedOn)} · ${adjusted}` : adjusted)
        : buyerStatus(o.status, o.requested_ship_date, shippedOn, o.order_lines.some((l) => l.release_id));
      const total = lineTotal(o);
      const action = buyerOrderAction(o);
      const reorder = action === "reorder";
      const editable = action === "edit";
      return {
        key: o.id,
        title: docNo("ORD", o.order_no, "Order"),
        detail: total === undefined ? status : `${status} · ${o.status === "draft" ? "items " : ""}${money(total)}`,
        beers: beerSummary(o.order_lines),
        href: `/portal/orders/${o.id}`,
        actionHref: reorder ? `/portal?reorder=${o.id}` : editable ? `/portal?draft=${o.id}` : undefined,
        verb: reorder ? "Reorder" : editable ? "Continue / edit" : undefined,
        warning: Boolean(adjusted),
      };
    }),
  };
}

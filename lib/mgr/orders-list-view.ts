// lib/mgr/orders-list-view.ts — view-model for the Work → Orders register:
// each row keeps the order's facts separate (number, customer, requested
// date, status, staged restock) for the shared RecordTable, plus the Status
// pick and the customer scope line. Live links come only with `linked`.
import type { ScopeOption } from "@/components/mgr/scope-pick";
import { formatDate } from "@/lib/date-format";
import type { EmptyState } from "./empty-state";
import { docNo, orderParty } from "./doc-no";
import { lineLabel, type BrandedSku } from "./brand-lines";
import { sentenceCase } from "./labels";
import { nextAction, ORDER_FILTERS, shownState, type ActionTone, type DeliveryOutcome, type OrderFilter, type OrderStatus } from "./order-status";

export type OrdersListRowView = {
  key: string;
  /** docNo: "ORD-0231", or "Order" before a number exists. */
  orderNo: string;
  /** The customer, or the taproom a transfer goes to (orderParty). */
  customer: string;
  /** Largest beer line and the number of others, only in the customer register. */
  beer?: string;
  /** The requested calendar day, formatted; null when none was requested. */
  shipDate: string | null;
  status: OrderStatus;
  /** shownState's label: a shipped order reads its delivery stop's outcome (#1483). */
  statusLabel: string;
  /** Staged stock waits for Put back; shown as its own badge beside the status. */
  restock: boolean;
  /** The order page; live only. */
  href?: string;
  /** nextAction's verb when it is more than Open, which the number link already does. */
  action?: { verb: string; tone: ActionTone; href?: string };
};

export type OrdersListViewModel = {
  rows: OrdersListRowView[];
  empty?: EmptyState;
  /** The Status pick: "all" or one OrderFilter. */
  status: OrderFilter | "all";
  statusOptions: ScopeOption[];
  /** The customer scope line; clearHref drops the customer and keeps the status. */
  customer?: { name: string; clearHref?: string };
};

export type OrdersListSnapshot = {
  roles: readonly string[];
  status?: OrderFilter;
  /** The filtered customer's name; an empty list then names it instead of saying "No orders yet". */
  customer?: string;
  customerId?: string;
  /** The live page: rows, actions, Status options and Clear carry hrefs. The inventory leaves them inert. */
  linked?: boolean;
  /** list_orders' count across every page; with orders there but none on this page, the page is past the last. */
  total?: number;
  orders: {
    id: string;
    order_no: number | null;
    status: OrderStatus;
    requested_ship_date: string | null;
    needs_restock: boolean;
    kind?: string;
    pickup?: boolean;
    customers: { name: string } | null;
    to_location?: { name: string } | null;
    /** One shipment per order and one stop per shipment, but the composite keys make PostgREST return arrays. */
    shipments?: { deliveries: { outcome: DeliveryOutcome | null }[] }[];
    order_lines?: { qty_ordered: number; skus: BrandedSku }[];
  }[];
};

/** /orders with this customer and status; a filter change starts at the newest page, so no cursor. */
function ordersHref(customerId: string | undefined, status: OrderFilter | undefined) {
  const query = new URLSearchParams();
  if (customerId) query.set("customerId", customerId);
  if (status) query.set("status", status);
  return `/orders${query.size ? `?${query}` : ""}`;
}

export function toOrdersListViewProps({ roles, status, customer, customerId, linked, total, orders }: OrdersListSnapshot): OrdersListViewModel {
  const what = status ? `${status} orders` : "orders";
  const title = total ? "No orders on this page" : customer ? `No ${what} for ${customer}` : status ? `No ${what}` : "No orders yet";
  const link = (href: string) => (linked ? href : undefined);
  return {
    empty: orders.length === 0 ? { title } : undefined,
    status: status ?? "all",
    statusOptions: [
      { value: "all", label: "All states", href: link(ordersHref(customerId, undefined)) },
      ...ORDER_FILTERS.map((s) => ({ value: s, label: sentenceCase(s), href: link(ordersHref(customerId, s)) })),
    ],
    customer: customer ? { name: customer, clearHref: link(ordersHref(undefined, status)) } : undefined,
    rows: orders.map((o) => {
      const { verb, tone, href } = nextAction(o.status, o.needs_restock, o.id, roles, o.kind === "taproom_transfer");
      let beer: string | undefined;
      if (customer) {
        const lines = o.order_lines ?? [];
        const largest = lines.reduce<(typeof lines)[number] | undefined>((best, line) => {
          if (!best || line.qty_ordered > best.qty_ordered) return line;
          if (line.qty_ordered === best.qty_ordered && lineLabel(line.skus).name.localeCompare(lineLabel(best.skus).name) < 0) return line;
          return best;
        }, undefined);
        beer = largest ? `${largest.qty_ordered} × ${lineLabel(largest.skus).name}` : "No beer lines";
        if (lines.length > 1) beer += `, +${lines.length - 1} more`;
      }
      return {
        key: o.id,
        orderNo: docNo("ORD", o.order_no, "Order"),
        customer: orderParty(o),
        beer,
        shipDate: o.requested_ship_date ? formatDate(o.requested_ship_date) : null,
        status: o.status,
        statusLabel: shownState(o.status, o.needs_restock, o.shipments?.[0]?.deliveries[0]?.outcome ?? null, Boolean(o.pickup), o.kind).label,
        restock: o.needs_restock,
        href: link(`/orders/${o.id}`),
        // Open is nextAction's documented fallback (no permitted next step, or nothing left to do) and the only verb that repeats the order link.
        action: verb === "Open" ? undefined : { verb, tone, href: link(href) },
      };
    }),
  };
}

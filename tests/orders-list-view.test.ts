// Orders list and New order render list_orders and form snapshots.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
// The live Status pick navigates with the app router; outside Next it needs a stand-in.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/orders", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", roles: ["sales"], timeZone: "America/Los_Angeles" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ roles: ["sales"] }) }));
vi.mock("@/lib/commands/all", () => ({}));
vi.mock("@/lib/mgr/page-query", () => ({ requirePagePermission: vi.fn(), optionalPageQuery: async () => ({ customer: { name: "Ridgeline Tap Room" } }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: vi.fn(() => ({ data: { rows: ordersWorkList.orders, nextCursor: null, total: ordersWorkList.orders.length }, error: null, dataUpdatedAt: 1, refetch: vi.fn() })) }));
import OrdersPage from "@/app/(app)/orders/page";
import { OrdersClient } from "@/app/(app)/orders/orders-client";
import { QueryFeedback } from "@/components/mgr/query-feedback";
import { useCommandQuery } from "@/components/mgr/query-provider";
import { NewOrderView } from "../components/mgr/views/new-order";
import { OrdersView } from "../components/mgr/views/orders-list";
import { newOrderDraft, ordersWorkList } from "./fixtures/orders";
import { toOrdersListViewProps } from "../lib/mgr/orders-list-view";
import { ORDER_FILTERS, parseOrderStatus } from "../lib/mgr/order-status";


describe("Orders list view loop", () => {
  const verb = (row: { action?: { verb: string } }) => row.action?.verb ?? "Open";

  it.each([
    ["sales", ["Finish", "Confirm", "Open", "Open", "Open", "Open", "Open"]],
    ["warehouse", ["Open", "Open", "Pick", "Ship", "Put back", "Open", "Open"]],
    ["admin", ["Finish", "Confirm", "Pick", "Ship", "Put back", "Open", "Open"]],
  ])("offers only authorized actions for %s", (role, verbs) => {
    const states = ["draft", "submitted", "confirmed", "picked", "picked", "shipped", "cancelled"] as const;
    const rows = toOrdersListViewProps({ roles: [role], linked: true, orders: states.map((status, i) => ({ ...ordersWorkList.orders[0], id: String(i), status, needs_restock: i === 4 })) }).rows;
    expect(rows.map(verb)).toEqual(verbs);
    for (const [i, row] of rows.entries()) {
      // The order number always opens the order; Open would repeat it, so no action is drawn.
      expect(row.href).toBe(`/orders/${i}`);
      // Each verb opens the page that does the work (#1503); Finish edits the draft on the order page.
      const path: Record<string, string> = { Finish: "", Confirm: "/confirm", Pick: "/pick", Ship: "/ship", "Put back": "/restock" };
      if (row.action) expect(row.action.href).toBe(`/orders/${i}${path[row.action.verb]}`);
      // Lifecycle status stays its own fact whatever the action.
      expect(row.status).toBe(states[i]);
    }
  });

  it("keeps order facts separate: number, customer, requested date, status, restock", () => {
    const [submitted, , , , transfer] = toOrdersListViewProps({ ...ordersWorkList, roles: ["admin"] }).rows;
    expect(submitted).toMatchObject({ orderNo: "ORD-0231", customer: "Ridgeline Tap Room", shipDate: "Sep 10, 2026", status: "submitted", restock: false });
    expect(transfer).toMatchObject({ orderNo: "Order", customer: "Taproom transfer to Main Taproom", shipDate: null });
    const staged = toOrdersListViewProps({ ...ordersWorkList, roles: ["admin"] }).rows.find((r) => r.restock)!;
    expect(staged.action?.verb).toBe("Put back");
  });

  it("prints a requested date as its calendar day and a missing one as null, never today", () => {
    const at = (requested_ship_date: string | null, order_no: number | null = 1) =>
      toOrdersListViewProps({ roles: ["sales"], orders: [{ ...ordersWorkList.orders[0], requested_ship_date, order_no }] }).rows[0]!;
    expect(at("2026-10-19").shipDate).toBe("Oct 19, 2026");
    expect(at(null).shipDate).toBeNull();
    // Before a number exists the row says "Order" (docNo's fallback).
    expect(at(null, null).orderNo).toBe("Order");
  });

  it("leaves inventory rows, actions, status options and Clear inert", () => {
    const model = toOrdersListViewProps({ ...ordersWorkList, roles: ["admin"], customer: "Ridgeline Tap Room", customerId: "c1" });
    expect(model.rows.every((r) => r.href === undefined && (r.action?.href === undefined))).toBe(true);
    expect(model.statusOptions.every((o) => o.href === undefined)).toBe(true);
    expect(model.customer).toEqual({ name: "Ridgeline Tap Room" });
  });

  it("offers every status in one Status pick; each keeps the customer and resets pagination", () => {
    const model = toOrdersListViewProps({ roles: ["sales"], linked: true, status: "picked", customer: "Ridgeline Tap Room", customerId: "c1", orders: [] });
    expect(model.status).toBe("picked");
    expect(model.statusOptions.map((o) => o.label)).toEqual(["All states", "Draft", "Submitted", "Confirmed", "Picked", "Shipped", "Delivered", "Cancelled"]);
    expect(model.statusOptions[0]).toEqual({ value: "all", label: "All states", href: "/orders?customerId=c1" });
    expect(model.statusOptions[2]?.href).toBe("/orders?customerId=c1&status=submitted");
    // Clear removes only the customer scope.
    expect(model.customer).toEqual({ name: "Ridgeline Tap Room", clearHref: "/orders?status=picked" });
    expect(toOrdersListViewProps({ roles: ["sales"], linked: true, orders: [] })).toMatchObject({ status: "all", customer: undefined });
  });

  it("labels a shipped row by its delivery stop (#1483)", () => {
    const row = (outcome: "delivered" | "partial" | null, pickup = false) => ({ id: "o1", order_no: 1, status: "shipped" as const, requested_ship_date: null,
      needs_restock: false, pickup, customers: null, shipments: [{ deliveries: outcome ? [{ outcome }] : [] }] });
    const labels = toOrdersListViewProps({ roles: ["admin"], orders: [row("delivered"), row("partial"), row(null), row(null, true)] }).rows.map((r) => r.statusLabel);
    expect(labels).toEqual(["Delivered", "Partly delivered", "Shipped", "Shipped"]);
  });

  it("builds routable status choices from the live page while preserving and encoding its customer", async () => {
    const page = await OrdersPage({ searchParams: Promise.resolve({ status: "picked", customerId: "customer & partner", page: "3" }) });
    const list = OrdersClient(page.props);
    expect(list.props.model.statusOptions).toEqual([
      { value: "all", label: "All states", href: "/orders?customerId=customer+%26+partner" },
      ...ORDER_FILTERS.map((status) => ({
        value: status,
        label: status[0].toUpperCase() + status.slice(1),
        href: `/orders?customerId=customer+%26+partner&status=${status}`,
      })),
    ]);
    const unscopedPage = await OrdersPage({ searchParams: Promise.resolve({ status: "picked" }) });
    expect(OrdersClient(unscopedPage.props).props.model.statusOptions).toEqual([
      { value: "all", label: "All states", href: "/orders" },
      ...ORDER_FILTERS.map((status) => ({
        value: status,
        label: status[0].toUpperCase() + status.slice(1),
        href: `/orders?status=${status}`,
      })),
    ]);
  });

  it.each(ORDER_FILTERS)("takes the %s deep-link status through to list_orders and the controlled pick", async (status) => {
    const page = await OrdersPage({ searchParams: Promise.resolve({ status }) });
    expect(page.props.status).toBe(status);
    const list = OrdersClient(page.props);
    expect(useCommandQuery).toHaveBeenLastCalledWith("list_orders", { status, customerId: undefined, page: 1, limit: 50 });
    expect(list.props.model.status).toBe(status);
    expect(parseOrderStatus(status)).toBe(status);
  });

  it.each([
    undefined,
    "",
    "all",
    "bogus",
    "PICKED",
    ["picked"],
    ["picked", "shipped"],
    ["bogus", "picked"],
  ].map((status) => ({ status })))("ignores an invalid or repeated query status: $status", async ({ status }) => {
    expect(parseOrderStatus(status)).toBeUndefined();
    const page = await OrdersPage({ searchParams: Promise.resolve({ status, customerId: "c1" }) });
    expect(page.props.status).toBeUndefined();
    const list = OrdersClient(page.props);
    expect(useCommandQuery).toHaveBeenLastCalledWith("list_orders", { status: undefined, customerId: "c1", page: 1, limit: 50 });
    expect(list.props.model.status).toBe("all");
    expect(list.props.model.customer?.clearHref).toBe("/orders");
    expect(list.props.model.statusOptions[0]?.href).toBe("/orders?customerId=c1");
  });

  it("prints the ship date in the one date format, never ISO (#991)", () => {
    const model = toOrdersListViewProps({ roles: ["sales"], orders: [{ ...ordersWorkList.orders[0], requested_ship_date: "2026-09-14" }] });
    expect(model.rows[0]?.shipDate).toBe("Sep 14, 2026");
  });

  it("names an empty filtered list without inventing rows", () => {
    const model = toOrdersListViewProps({ roles: ["sales"], status: "shipped", orders: [] });
    expect(model.empty?.title).toBe("No shipped orders");
    expect(model.rows).toEqual([]);
  });

  it("says a page past the last is empty, not that there are no orders", () => {
    expect(toOrdersListViewProps({ roles: ["sales"], orders: [], total: 240 }).empty?.title).toBe("No orders on this page");
    expect(toOrdersListViewProps({ roles: ["sales"], status: "shipped", orders: [], total: 12 }).empty?.title).toBe("No orders on this page");
    expect(toOrdersListViewProps({ roles: ["sales"], orders: [], total: 0 }).empty?.title).toBe("No orders yet");
  });

  it("names the customer filter in the empty state (#768)", () => {
    expect(toOrdersListViewProps({ roles: ["sales"], customer: "Ridgeline Tap Room", orders: [] }).empty?.title).toBe("No orders for Ridgeline Tap Room");
    expect(toOrdersListViewProps({ roles: ["sales"], status: "shipped", customer: "Ridgeline Tap Room", orders: [] }).empty?.title).toBe("No shipped orders for Ridgeline Tap Room");
  });

  it("offers New order inside the true empty state only for a role allowed to create (#1129)", () => {
    for (const role of ["admin", "sales", "warehouse"] as const) {
      const list = OrdersClient({ roles: [role], timeZone: "UTC" });
      const model = toOrdersListViewProps({ roles: [role], orders: [] });
      const markup = renderToStaticMarkup(createElement(OrdersView, { ...list.props, model }));
      const content = markup.match(/data-slot="empty-content"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
      if (role === "warehouse") expect(content).not.toContain("New order");
      else expect(content).toContain('href="/orders/new"');
    }
  });

  it("does not treat filtered, later, loading, or failed order lists as a true empty state (#1129)", () => {
    const createAction = createElement("a", { href: "/orders/new" }, "New order");
    const model = toOrdersListViewProps({ roles: ["sales"], orders: [] });
    const cases = [
      { model: { ...model, status: "shipped" as const } },
      { model: { ...model, customer: { name: "Ridgeline" } } },
      { model, pagination: { currentPage: 2 } },
      { model, listStatus: createElement("p", null, "Loading orders") },
      { model, listStatus: createElement("p", null, "Could not load orders") },
    ];
    for (const props of cases) {
      const markup = renderToStaticMarkup(createElement(OrdersView, { ...props, createAction }));
      expect(markup).not.toContain('data-slot="empty-content"');
    }
  });

  it("labels the customer filter with the customer's name even when no order matches (#768)", async () => {
    const page = await OrdersPage({ searchParams: Promise.resolve({ customerId: "c1" }) });
    expect(page.props.customerName).toBe("Ridgeline Tap Room");
    const html = renderToStaticMarkup(createElement(OrdersClient, { ...page.props }));
    expect(html).toMatch(/Customer: <strong[^>]*>Ridgeline Tap Room<\/strong>/);
    expect(html).toContain('href="/orders"');
  });

  it("draws a register: headed columns on the desk, the same facts labeled on the phone", () => {
    const html = renderToStaticMarkup(createElement(OrdersView, { model: toOrdersListViewProps({ ...ordersWorkList, roles: ["admin"], linked: true }) }));
    // A header is its text, whether plain or inside its sort button.
    const headers = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(match => match[1].replace(/<[^>]*>/g, ""));
    expect(headers).toEqual(expect.arrayContaining(["Order", "Customer", "Requested ship date", "Status"]));
    expect(html).toContain(">Not scheduled<");
    expect(html).toContain(">Restock staged<");
    // A live order number opens the order sheet over this list (lib/mgr/order-sheet.ts), not the order page.
    expect(html).toContain('href="/orders?order=00000000-0000-4000-8000-000000000231"');
    expect(html).not.toMatch(/>Open</);
  });

  it("summarizes the largest line and remaining lines only for a customer-scoped register", () => {
    const order = {
      ...ordersWorkList.orders[0],
      order_lines: [
        { qty_ordered: 2, skus: { name: "Small" } },
        { qty_ordered: 4, skus: { name: "Alias SKU", brands: { name: "Night Ferry Stout" }, formats: { name: "Sixtel keg" } } },
        { qty_ordered: 1, skus: { name: "Other" } },
      ],
    };
    const scoped = toOrdersListViewProps({ roles: ["sales"], customer: "Ridgeline", customerId: "c1", orders: [order] });
    expect(scoped.rows[0].beer).toBe("4 × Night Ferry Stout · Sixtel keg, +2 more");
    const tied = order.order_lines.map(line => ({ ...line, qty_ordered: 4 }));
    for (const lines of [tied, tied.toReversed()]) {
      expect(toOrdersListViewProps({ roles: ["sales"], customer: "Ridgeline", orders: [{ ...order, order_lines: lines }] }).rows[0].beer).toBe("4 × Night Ferry Stout · Sixtel keg, +2 more");
    }
    const html = renderToStaticMarkup(createElement(OrdersView, { model: scoped }));
    expect(html).toContain(">Beer<");
    expect(html).toContain("4 × Night Ferry Stout");
    const plain = toOrdersListViewProps({ roles: ["sales"], orders: [order] });
    expect(plain.rows[0].beer).toBeUndefined();
    expect(renderToStaticMarkup(createElement(OrdersView, { model: plain }))).not.toContain(">Beer<");
    expect(toOrdersListViewProps({ roles: ["sales"], customer: "Ridgeline", orders: [{ ...order, order_lines: [] }] }).rows[0].beer).toBe("No beer lines");
  });

  it("drops the Customer column when the scope line already names the customer (#1506)", () => {
    const orders = ordersWorkList.orders.filter((o) => o.customers?.name === "Ridgeline Tap Room");
    const html = renderToStaticMarkup(createElement(OrdersView, { model: toOrdersListViewProps({ roles: ["admin"], linked: true, customer: "Ridgeline Tap Room", customerId: "c1", orders }) }));
    const headers = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(match => match[1].replace(/<[^>]*>/g, ""));
    expect(headers).toEqual(expect.arrayContaining(["Order", "Requested ship date", "Status"]));
    expect(headers).not.toContain("Customer");
    // Only the scope line names the customer.
    expect(html.match(/Ridgeline Tap Room/g)).toHaveLength(1);
  });


  it("offers New order, the Status pick and the sales verbs only", () => {
    const html = renderToStaticMarkup(createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) }));
    expect(html).toMatch(/>Orders</);
    expect(html).toMatch(/>New order</);
    expect(html).toMatch(/>Status</);
    expect(html).toMatch(/>Confirm</);
    expect(html).not.toMatch(/>Put back</);
    expect(html).toMatch(/>Finish</);
  });

  it("the live Orders page delegates to the shared view and freshness component", async () => {
    const page = await OrdersPage({ searchParams: Promise.resolve({}) });
    expect(page.type).toBe(OrdersClient);
    const list = OrdersClient(page.props);
    expect(list.type).toBe(OrdersView);
    expect(list.props.model).toEqual(toOrdersListViewProps({ ...ordersWorkList, linked: true }));
    expect(renderToStaticMarkup(list.props.createAction)).toContain('href="/orders/new"');
    expect(list.props.feedback.type).toBe(QueryFeedback);
    expect(list.props.feedback.props.timeZone).toBe("America/Los_Angeles");
  });
});

describe("New order view loop", () => {
  it("uses the date picker and Save draft", () => {
    const html = renderToStaticMarkup(createElement(NewOrderView, { model: newOrderDraft }));
    expect(html).toContain('data-slot="popover-trigger"');
    expect(html).toMatch(/>Save draft</);
    expect(html).toMatch(/>Add line</);
    expect(html).not.toContain("Last checked");
  });
});

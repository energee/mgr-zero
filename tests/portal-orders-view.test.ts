// tests/portal-orders-view.test.ts — portal Order history and Order detail
// adapters plus view HTML. Fixtures are portal_orders / portal_order
// snapshots.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PortalOrderView } from "../components/mgr/views/portal-order";
import { PortalOrdersView } from "../components/mgr/views/portal-orders";
import { SKU_HAZY, SKU_PILS } from "./fixtures/demo";
import { portalOrderShipped, portalOrdersList } from "./fixtures/portal-orders";
import { toPortalOrderViewProps } from "../lib/mgr/portal-order-view";
import { toPortalOrdersViewProps } from "../lib/mgr/portal-orders-view";
import { money } from "../lib/mgr/money";

const htmlOf = (node: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(createElement("div", null, node));

it.each(["submitted", "confirmed", "picked", "cancelled", "draft", "shipped"])("offers help changing a %s order only while it can be changed", status => {
  const model = toPortalOrderViewProps({
    ...portalOrderShipped, order: { ...portalOrderShipped.order, status }, shipment: null,
    breweryName: "Demo Brewing", breweryPhone: "6105550142",
  });
  const html = htmlOf(createElement(PortalOrderView, { model }));
  if (["submitted", "confirmed", "picked"].includes(status)) {
    expect(html).toContain("To change this order, contact Demo Brewing.");
    expect(html).toContain('href="tel:6105550142"');
  } else {
    expect(html).not.toContain("To change this order");
    expect(html).not.toContain("tel:");
  }
});

describe("Order history view", () => {
  it("maps portal_orders rows through buyerStatus, Reorder on shipped, nav elsewhere", () => {
    const model = toPortalOrdersViewProps(portalOrdersList);
    expect(model.rows.map((r) => r.title)).toEqual(["ORD-0231", "ORD-0225", "ORD-0221"]);
    expect(model.rows[0]?.detail).toMatch(/Confirmed · ships Sep 10, 2026/);
    expect(model.rows[0]?.verb).toBeUndefined();
    expect(model.rows[0]?.href).toMatch(/\/portal\/orders\//);
    expect(model.rows[1]?.title).toBe("ORD-0225");
    expect(model.rows[1]?.verb).toBe("Reorder");
    expect(model.rows[1]?.actionHref).toBe(`/portal?reorder=${portalOrdersList.orders[1].id}`);
    expect(model.rows[1]?.detail).toMatch(/Shipped/);
    expect(model.rows[2]?.warning).toBe(true);
    expect(model.rows[2]?.detail).toMatch(/adjusted · 2 cases short/);
    expect(model.rows[2]?.verb).toBe("Reorder");
    expect(model.info).toMatch(/Demo Brewing/);
  });

  it("names two distinct beers, not two formats of one beer, and counts the rest", () => {
    const order = { ...portalOrdersList.orders[1], order_lines: ["Orchard Row", "Orchard Row", "Slow Comet", "Ruby", "Pale"].map((name, i) => ({
      id: String(i), qty_ordered: 1, qty_shipped: 1, skus: { name: `Package ${i}`, brands: { name } },
    })) };
    const model = toPortalOrdersViewProps({ ...portalOrdersList, orders: [order, { ...order, id: "second", status: "confirmed", order_lines: order.order_lines.slice(0, 2) }] });
    const html = htmlOf(createElement(PortalOrdersView, { model, linkRows: true }));
    expect(html).toContain("Orchard Row, Slow Comet + 2 more");
    expect(html).toContain(">Orchard Row<");
    expect(html).not.toContain("Package 0");
  });

  it("sums line money when unit_price_cents is present and omits it otherwise", () => {
    const withPrices = toPortalOrdersViewProps(portalOrdersList);
    expect(withPrices.rows[0]?.detail).toContain(money(4 * SKU_HAZY.unit_price_cents + 6 * SKU_PILS.unit_price_cents + 4 * 3000));
    const bare = toPortalOrdersViewProps({
      breweryName: "Demo Brewing",
      orders: [{
        id: portalOrdersList.orders[0]!.id,
        order_no: 231,
        status: "confirmed",
        requested_ship_date: "2026-09-10",
        order_lines: [{ id: "l1", qty_ordered: 4, qty_shipped: null }],
      }],
    });
    expect(bare.rows[0]?.detail).toBe("Confirmed · ships Sep 10, 2026");
    expect(bare.rows[0]?.detail).not.toMatch(/\$/);
  });

  it("adds rounded merchandise lines using the quantities shipped, even when zero", () => {
    const order = { ...portalOrdersList.orders[1], order_lines: [
      { id: "a", qty_ordered: 2, qty_shipped: 1.15, unit_price_cents: 50 },
      { id: "b", qty_ordered: 0.5, qty_shipped: 0.5, unit_price_cents: 1 },
      { id: "c", qty_ordered: 1, qty_shipped: 0, unit_price_cents: 500 },
    ] };
    const { rows } = toPortalOrdersViewProps({ ...portalOrdersList, orders: [order] });
    expect(rows[0].detail).toMatch(/\$0\.59$/);
  });

  it("names an empty list without inventing rows", () => {
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", orders: [] });
    expect(model.empty?.title).toBe("No orders yet");
    expect(model.rows).toEqual([]);
  });

  it("gives the brewery's number as a phone link when it has one, so Call is something the buyer can do", () => {
    const withPhone = htmlOf(createElement(PortalOrdersView, { model: toPortalOrdersViewProps({ ...portalOrdersList, breweryPhone: "(610) 555-0142" }) }));
    expect(withPhone).toContain("To change a placed order, contact Demo Brewing.");
    expect(withPhone).toMatch(/Call <a href="tel:\(610\) 555-0142"[^>]*>\(610\) 555-0142<\/a>\./);
    const without = htmlOf(createElement(PortalOrdersView, { model: toPortalOrdersViewProps(portalOrdersList) }));
    expect(without).toContain("To change a placed order, contact Demo Brewing.");
    expect(without).not.toContain("tel:");
    // The page passes the phone it already loaded with the buyer's account.
    expect(readFileSync("app/(portal)/portal/orders/page.tsx", "utf8")).toContain("breweryPhone: customer.breweryPhone");
  });

  it("renders Reorder, ORD-0225, and buyer status from the view", () => {
    const html = htmlOf(createElement(PortalOrdersView, { model: toPortalOrdersViewProps(portalOrdersList) }));
    expect(html).toMatch(/>Reorder</);
    expect(html).toMatch(/ORD-0225/);
    expect(html).toMatch(/Confirmed · ships Sep 10, 2026/);
    expect(html).toMatch(/Shipped/);
    expect(html).not.toMatch(/→/);
    expect(html).not.toMatch(/href="\/portal/);
  });

  it("links rows when asked", () => {
    const html = htmlOf(createElement(PortalOrdersView, {
      model: toPortalOrdersViewProps(portalOrdersList),
      linkRows: true,
    }));
    expect(html).toMatch(/href="\/portal(?:\?reorder=[^"]*)?"/);
    // Each order opens once from its row, and a row's action is never inside that link.
    expect(html.match(/href="\/portal\/orders\//g)).toHaveLength(portalOrdersList.orders.length);
    expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>)[\s\S])*<a /);
  });
});

describe("Order detail view", () => {
  it("maps portal_order onto buyer status, ship-to, lines, invoice, and Reorder", () => {
    const model = toPortalOrderViewProps(portalOrderShipped);
    expect(model.title).toBe("ORD-0225");
    expect(model.backHref).toBeUndefined();
    expect(model.status).toBe("Shipped");
    expect(model.shipTo).toBe("Main · Phoenixville, PA");
    expect(model.reorder).toBe(true);
    expect(model.lines).toHaveLength(2);
    expect(model.lines[0]?.name).toBe(SKU_HAZY.name);
    expect(model.lines[0]?.detail).toBe("ordered 2 · shipped 2");
    expect(model.lines[0]?.amount).toBe(money(2 * SKU_HAZY.unit_price_cents));
    expect(model.lines[1]?.name).toBe(SKU_PILS.name);
    expect(model.invoice?.title).toBe("INV-1037");
    expect(model.invoice?.detail).toBe("Paid");
    expect(model.po).toBeUndefined();
    expect(model.note).toBeUndefined();
    expect(model.adjusted).toBeUndefined();
  });

  it("rounds fractional line cents half up rather than exposing binary float rounding", () => {
    const model = toPortalOrderViewProps({
      ...portalOrderShipped,
      lines: [{ ...portalOrderShipped.lines[0], qty_ordered: 1.15, qty_shipped: 1.15, unit_price_cents: 50 }],
    });
    expect(model.lines[0].amount).toBe("$0.58");
  });

  it("names a foreign ship-to's country and never prints a missing part as null", () => {
    const model = toPortalOrderViewProps({ ...portalOrderShipped, order: { ...portalOrderShipped.order, ship_tos: { label: "Main", country: "JP", city: null, state: null } } });
    expect(model.shipTo).toBe("Main · Japan");
  });

  it("puts PO, note, and adjusted copy on the model when present, and hides the invoice otherwise", () => {
    const model = toPortalOrderViewProps({
      order: {
        ...portalOrderShipped.order,
        status: "confirmed",
        po_number: "4471",
        note: "dock closed Mondays",
        requested_ship_date: "2026-09-10",
      },
      lines: portalOrderShipped.lines,
      events: [{ id: "e-adj", event: "lines_adjusted", created_at: "2026-08-26T12:00:00.000Z" }],
      shipment: null,
    });
    expect(model).toMatchObject({ status: "Confirmed", ships: "Sep 10, 2026", requested: undefined });
    expect(model.po).toBe("4471");
    expect(model.note).toBe("dock closed Mondays");
    expect(model.adjusted).toMatch(/adjusted this order.*what ships/);
    expect(model.invoice).toBeUndefined();
  });

  it("keeps an adjustment in the history without promising shipment after cancellation", () => {
    const model = toPortalOrderViewProps({
      ...portalOrderShipped,
      order: { ...portalOrderShipped.order, status: "cancelled" },
      lines: portalOrderShipped.lines.map(line => ({ ...line, qty_shipped: null })),
      events: [{ id: "edit", event: "lines_adjusted", created_at: "2026-08-26T12:00:00Z" }],
      shipment: null,
    });
    const html = htmlOf(createElement(PortalOrderView, { model }));
    expect(html).toContain("Cancelled");
    expect(html).toMatch(/adjusted this order.*Nothing will ship/);
    expect(html).not.toContain("what ships");
  });

  it("separates cancelled fulfillment from the unpaid invoice balance", () => {
    const model = toPortalOrderViewProps({
      ...portalOrderShipped,
      lines: [{ ...portalOrderShipped.lines[0], qty_ordered: 10, qty_shipped: 4, short_reason: "Two cases damaged during picking" }],
      shipment: {
        ...portalOrderShipped.shipment!,
        invoices: portalOrderShipped.shipment!.invoices.map((invoice) => ({
          ...invoice,
          paid_at: null,
          qbo_balance_cents: 4 * SKU_HAZY.unit_price_cents,
          qbo_total_cents: null,
          invoice_lines: [{ amount_cents: 4 * SKU_HAZY.unit_price_cents }],
        })),
      },
    });
    expect(model.lines[0]).toMatchObject({ detail: "ordered 10 · shipped 4", warning: true });
    expect(model.shortageExplanation).toMatch(/Two cases damaged during picking.*other 6 units were cancelled/i);
    expect(model.shortageExplanation).not.toMatch(/nothing remains due/i);
    expect(model.invoice?.detail).toBe("Unpaid");
    expect(model.invoice?.amount).toBe(money(4 * SKU_HAZY.unit_price_cents));
  });

  it("says Review for an invoice edited in QuickBooks, as the invoice page does", () => {
    const model = toPortalOrderViewProps({
      ...portalOrderShipped,
      shipment: {
        ...portalOrderShipped.shipment!,
        invoices: portalOrderShipped.shipment!.invoices.map((invoice) => ({ ...invoice, paid_at: null, qbo_balance_cents: 100, qbo_accountant_drift: true })),
      },
    });
    expect(model.invoice?.detail).toBe("Review");
  });

  it("renders Reorder, ORD-0225, and buyer status from the view", () => {
    const html = htmlOf(createElement(PortalOrderView, { model: toPortalOrderViewProps(portalOrderShipped) }));
    expect(html).toMatch(/>Reorder</);
    expect(html).toMatch(/ORD-0225/);
    expect(html).toMatch(/Shipped/);
    expect(html).toMatch(/INV-1037/);
    expect(html).toContain(SKU_HAZY.name);
    expect(html).not.toMatch(/→/);
  });

  it("puts the status word beside the title, as the staff order does", () => {
    const html = htmlOf(createElement(PortalOrderView, { model: toPortalOrderViewProps(portalOrderShipped) }));
    expect(html).toMatch(/<h1[^>]*>(?:(?!<\/h1>)[\s\S])*ORD-0225(?:(?!<\/h1>)[\s\S])*Shipped/);
    expect(html).not.toContain(">Status<");
  });

  it.each([
    ["draft", "Requested"], ["submitted", "Requested"], ["cancelled", "Requested"], ["confirmed", "Ships"], ["picked", "Ships"], ["shipped", "Shipped"],
  ])("draws one date on a %s order, named %s", (status, label) => {
    const html = htmlOf(createElement(PortalOrderView, { model: toPortalOrderViewProps({
      ...portalOrderShipped, timeZone: "America/New_York",
      order: { ...portalOrderShipped.order, status, requested_ship_date: "2026-09-10" },
      shipment: status === "shipped" ? { ...portalOrderShipped.shipment!, shipped_at: "2026-09-11T16:00:00Z" } : null,
    }) }));
    const dates = [...html.matchAll(/<dt[^>]*>(Requested|Ships|Shipped)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map(([, name, day]) => [name, day]);
    expect(dates).toEqual([[label, status === "shipped" ? "Sep 11, 2026" : "Sep 10, 2026"]]);
  });

  it("the footer slot replaces the unlabeled Reorder button", () => {
    const footer: ReactNode = createElement("a", { href: "/portal" }, "Reorder");
    const html = htmlOf(createElement(PortalOrderView, {
      model: toPortalOrderViewProps(portalOrderShipped),
      footer,
    }));
    expect(html).toMatch(/href="\/portal(?:\?reorder=[^"]*)?"/);
    expect(html.match(/>Reorder</g)).toHaveLength(1);
  });
});

describe("live portal orders", () => {


  it("the live portal order pages mount the views with no second E.* tree", () => {
    const list = readFileSync("app/(portal)/portal/orders/page.tsx", "utf8");
    const detail = readFileSync("app/(portal)/portal/orders/[id]/page.tsx", "utf8");
    expect(list).toMatch(/<PortalOrdersView\b/);
    expect(list).not.toMatch(/from "@\/components\/mgr\/e"/);
    expect(detail).toMatch(/<PortalOrderView\b/);
    expect(detail).not.toMatch(/from "@\/components\/mgr\/e"/);
  });
});


it("shows refused and accepted quantities on portal order lines", () => {
  const model = toPortalOrderViewProps({ ...portalOrderShipped, lines: portalOrderShipped.lines.map((l) => ({ ...l, qty_shipped: 4, qty_refused: 2 })) });
  expect(model.lines[0].detail).toContain("refused 2 · accepted 2");
  expect(model.lines[0].warning).toBe(true);
});

it("prices on-delivery refusal lines at accepted quantities while invoice-now keeps shipped charges", () => {
  const lines = portalOrderShipped.lines.map(l => ({ ...l, qty_shipped: 4, qty_refused: 2, unit_price_cents: 1000 }));
  const onDelivery = { ...portalOrderShipped, lines, shipment: { ...portalOrderShipped.shipment!, invoice_timing: "on_delivery" as const } };
  expect(toPortalOrderViewProps(onDelivery).lines[0].amount).toBe("$20.00");
  expect(toPortalOrderViewProps({ ...onDelivery, lines: lines.map(l => ({ ...l, qty_refused: 4 })) }).lines[0].amount).toBe("$0.00");
  expect(toPortalOrderViewProps({ ...onDelivery, shipment: { ...onDelivery.shipment, invoice_timing: "now" } }).lines[0].amount).toBe("$40.00");
});

describe("shipped date (portal-L317, portal-L318)", () => {
  const timeZone = "America/New_York";
  const row = (status: string, shipped_at: string | null) => ({
    id: `o-${status}`, order_no: 236, status, requested_ship_date: "2026-10-30", shipped_at,
    order_lines: [{ id: "l1", qty_ordered: 2, qty_shipped: shipped_at ? 2 : null }],
  });

  it("a shipped list row reads its shipped day in the brewery's zone", () => {
    // 02:00 UTC on Oct 31 is still Oct 30 in New York.
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", timeZone, orders: [row("shipped", "2026-10-31T02:00:00Z")] });
    expect(model.rows[0]?.detail).toBe("Shipped Oct 30, 2026");
  });

  it("a short-shipped list row keeps its adjusted copy after its shipped day", () => {
    const short = { ...row("shipped", "2026-10-31T02:00:00Z"), order_lines: [{ id: "l1", qty_ordered: 4, qty_shipped: 2 }] };
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", timeZone, orders: [short] });
    expect(model.rows[0]?.detail).toBe("Shipped Oct 30, 2026 · adjusted · 2 short");
  });

  it("a cancelled list row does not say ships", () => {
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", timeZone, orders: [row("cancelled", null)] });
    expect(model.rows[0]?.detail).toBe("Cancelled");
  });

  it("an order not yet shipped shows its requested day and no shipped date", () => {
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", timeZone, orders: [row("confirmed", null)] });
    expect(model.rows[0]?.detail).toBe("Confirmed · ships Oct 30, 2026");
  });

  it("the detail reads the shipment's own shipped day", () => {
    const model = toPortalOrderViewProps({
      ...portalOrderShipped, timeZone,
      shipment: { ...portalOrderShipped.shipment!, shipped_at: "2026-10-31T02:00:00Z" },
    });
    expect(model).toMatchObject({ status: "Shipped", shipped: "Oct 30, 2026" });
  });

  it("the detail of an order not yet shipped shows no shipped date", () => {
    const model = toPortalOrderViewProps({
      ...portalOrderShipped, timeZone,
      order: { ...portalOrderShipped.order, status: "confirmed", requested_ship_date: "2026-10-30" },
      shipment: null,
    });
    expect(model).toMatchObject({ status: "Confirmed", ships: "Oct 30, 2026", shipped: undefined });
  });
});

describe("Order date wording before and after the brewery confirms", () => {
  const listed = (status: string) => toPortalOrdersViewProps({
    breweryName: "Demo Brewing",
    orders: [{ id: "o1", order_no: 231, status, requested_ship_date: "2026-09-10", order_lines: [{ id: "l1", qty_ordered: 4, qty_shipped: null }] }],
  }).rows[0]?.detail;
  it("calls the date requested on a draft and a placed order", () => {
    expect(listed("draft")).toBe("Draft · requested Sep 10, 2026");
    expect(listed("submitted")).toBe("Placed · requested Sep 10, 2026");
  });
  it("says when the order ships once the brewery has confirmed it", () => {
    expect(listed("confirmed")).toBe("Confirmed · ships Sep 10, 2026");
    expect(listed("picked")).toBe("Being picked · ships Sep 10, 2026");
  });
  it("names the date the same way on the order page, beside a one-word status", () => {
    const page = (status: string) => toPortalOrderViewProps({
      order: { ...portalOrderShipped.order, status, requested_ship_date: "2026-09-10" },
      lines: portalOrderShipped.lines, events: [], shipment: null,
    });
    expect(page("submitted")).toMatchObject({ status: "Placed", requested: "Sep 10, 2026", ships: undefined });
    expect(page("confirmed")).toMatchObject({ status: "Confirmed", ships: "Sep 10, 2026", requested: undefined });
  });
});

describe("Keg deposits and fees on a placed order", () => {
  // 2 cases at $10, 2 deposit kegs at $100 and 3 one-way kegs at $90: Review quoted $565 before tax.
  const line = (id: string, qty: number, cents: number, charge: object = {}) => ({
    id, sku_id: id, qty_ordered: qty, qty_shipped: null as number | null, unit_price_cents: cents, skus: { name: id },
    one_way_fee_cents: null, deposit_name: null, deposit_cents: null, ...charge,
  });
  const lines = [
    line("case", 2, 1000), line("keg", 1, 10000, { deposit_name: "Fleet deposit", deposit_cents: 3000 }),
    line("other keg", 1, 10000, { deposit_name: "Fleet deposit", deposit_cents: 3000 }), line("one-way", 3, 9000, { one_way_fee_cents: 500 }),
  ];
  const page = (status: string, over: Partial<Parameters<typeof toPortalOrderViewProps>[0]> = {}) =>
    toPortalOrderViewProps({ order: { ...portalOrderShipped.order, status }, lines, events: [], shipment: null, ...over });
  const listed = (status: string, rows = lines) => toPortalOrdersViewProps({
    breweryName: "Demo Brewing", orders: [{ id: "o1", order_no: 1, status, requested_ship_date: null, order_lines: rows }],
  }).rows[0]!.detail;

  it("shows the same charges and before-tax total as Review", () => {
    expect(page("submitted").totals).toEqual([
      ["Items subtotal", "$490.00"],
      ["Fleet deposit", "Quantity 2 at $30.00 · $60.00"],
      ["One-way keg fee", "one-way · quantity 3 at $5.00 · $15.00"],
      ["Before tax", "$565.00"],
    ]);
    const html = htmlOf(createElement(PortalOrderView, { model: page("submitted") }));
    expect(html).toMatch(/Before tax[\s\S]*\$565\.00/);
  });
  it("puts the same total on the Order history row", () => {
    expect(listed("submitted")).toBe("Placed · $565.00");
  });
  it("charges the quantity shipped, and the quantity accepted when the brewery invoices on delivery", () => {
    const shipped = lines.map(l => ({ ...l, qty_shipped: l.id === "one-way" ? 2 : 0 }));
    expect(listed("shipped", shipped)).toBe("adjusted · 5 short · $190.00");
    const refused = shipped.map(l => ({ ...l, qty_refused: l.id === "one-way" ? 1 : 0 }));
    const history = (invoice_timing: "now" | "on_delivery") => toPortalOrdersViewProps({
      breweryName: "Demo Brewing", orders: [{ ...portalOrderShipped.order, invoice_timing, order_lines: refused }],
    }).rows[0].detail;
    expect(history("on_delivery")).toContain("$95.00");
    expect(history("now")).toContain("$190.00");
    expect(page("shipped", { lines: refused, shipment: { id: "s", invoice_timing: "on_delivery", invoices: [] } }).totals).toEqual([
      ["Items subtotal", "$90.00"], ["One-way keg fee", "one-way · quantity 1 at $5.00 · $5.00"], ["Before tax", "$95.00"],
    ]);
  });
  it("gives a draft its items only, since deposits are set when it is placed", () => {
    expect(page("draft").totals).toEqual([["Items subtotal", "$490.00"]]);
    expect(listed("draft")).toBe("Draft · items $490.00");
  });
  it("shows no total on a cancelled order", () => {
    expect(page("cancelled").totals).toEqual([]);
    expect(listed("cancelled")).toBe("Cancelled");
  });
});

describe("Order history pre-orders (portal releases)", () => {
  const order = (status: string, releaseId: string | null) => ({
    id: `o-${status}-${releaseId ?? "stock"}`, order_no: 300, status, requested_ship_date: "2026-12-04",
    order_lines: [{ id: "l1", qty_ordered: 2, qty_shipped: null, unit_price_cents: 1000, release_id: releaseId, skus: { name: "Stout · ⅙ bbl keg" } }],
  });
  it("labels a submitted order with a release line a pre-order, and nothing else", () => {
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", orders: [order("submitted", "r1"), order("submitted", null), order("confirmed", "r1")] });
    expect(model.rows[0]?.detail).toMatch(/^Pre-order: may change until the brewery confirms · requested Dec 4, 2026/);
    expect(model.rows[1]?.detail).not.toMatch(/Pre-order/);
    expect(model.rows[2]?.detail).not.toMatch(/Pre-order/);
  });
  it("keeps the pre-order explanation on the order page, for the same orders as Order history", () => {
    const page = (status: string, releaseId: string | null) => toPortalOrderViewProps({
      order: { ...portalOrderShipped.order, status, requested_ship_date: "2026-12-04" },
      lines: portalOrderShipped.lines.map((line) => ({ ...line, release_id: releaseId })), events: [], shipment: null,
    });
    expect(page("submitted", "r1")).toMatchObject({ status: "Placed", preOrder: "Pre-order: may change until the brewery confirms" });
    expect(page("submitted", null).preOrder).toBeUndefined();
    expect(page("confirmed", "r1").preOrder).toBeUndefined();
    expect(htmlOf(createElement(PortalOrderView, { model: page("submitted", "r1") }))).toContain("Pre-order: may change until the brewery confirms");
  });
});

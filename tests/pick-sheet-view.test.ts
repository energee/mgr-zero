// Pick sheet adapter and drawing.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PickSheetView } from "../components/mgr/views/pick-sheet";
import { pickSheet } from "./fixtures/pick-sheet";
import { toPickSheetViewProps } from "../lib/mgr/pick-sheet-view";
import { toPickViewProps } from "../lib/mgr/pick-view";
import { toConfirmOrderViewProps } from "../lib/mgr/confirm-order-view";
import { toShortPickViewProps } from "../lib/mgr/short-pick-view";
import { orderPick, orderShortPick } from "./fixtures/order-sheets";
import { orderSubmittedRidgeline } from "./fixtures/orders";

const html = (model = toPickSheetViewProps(pickSheet, ["warehouse"]), extra?: { filters?: ReactNode; linkRows?: boolean; ordersHref?: string }) =>
  renderToStaticMarkup(createElement(PickSheetView, { model, ...extra }));

it("tells the picker and the person confirming which taproom a transfer goes to", () => {
  const transfer = { customers: null, to_location: { name: "Main Taproom" } };
  expect(toPickViewProps({ ...orderPick, order: { ...orderPick.order, ...transfer } }).subtitle).toMatch(/^Taproom transfer to Main Taproom/);
  expect(toShortPickViewProps({ ...orderShortPick, order: { ...orderShortPick.order, ...transfer } }).source).toMatch(/^Taproom transfer to Main Taproom · /);
  expect(toConfirmOrderViewProps({ ...orderSubmittedRidgeline, order: { ...orderSubmittedRidgeline.order, ...transfer } }).where).toBe("Taproom transfer to Main Taproom");
});

describe("Pick sheet view loop", () => {
  it("marks past and current ship dates using the brewery day, leaving future and unscheduled dates plain", () => {
    const model = toPickSheetViewProps({ orders: ["2026-12-28", "2026-12-29", "2026-12-30", null].map((requested_ship_date, i) => ({
      ...pickSheet.orders[0]!, id: String(i), requested_ship_date,
    })) }, ["warehouse"], "2026-12-29");
    expect(model.groups.map(group => group.status)).toEqual(["Overdue", "Today", undefined, undefined]);
    const markup = html(model);
    expect(markup).toContain(">Overdue<");
    expect(markup).toContain(">Today<");
  });

  it("maps daily_pick_sheet rows onto one ISO date with nav labels and totals", () => {
    const model = toPickSheetViewProps(pickSheet, ["warehouse"]);
    expect(model.empty).toBeUndefined();
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]?.title).toBe("Sep 3, 2026");
    expect(model.groups[0]?.key).toBe("2026-09-03");
    expect(model.groups[0]?.rows.map((r) => r.title)).toEqual([
      "Ridgeline Tap Room · ORD-0231",
      "Al’s Bar · ORD-0232",
      "Teresa’s · ORD-0234",
    ]);
    expect(model.groups[0]?.rows.map((r) => r.detail)).toEqual(["confirmed · 3 lines", "confirmed · 1 line", "confirmed · 5 lines"]);
    expect(model.groups[0]?.rows.map((r) => r.href)).toEqual([
      "/orders/00000000-0000-4000-8000-000000000231",
      "/orders/00000000-0000-4000-8000-000000000232",
      "/orders/00000000-0000-4000-8000-000000000234",
    ]);
    expect(Object.fromEntries(model.groups[0]!.totals.map(t => [t.key, t.qty]))).toEqual({
      [pickSheet.orders[0]!.order_lines[0]!.sku_id]: 9,
      [pickSheet.orders[0]!.order_lines[1]!.sku_id]: 22,
    });
  });

  it("totals each SKU across orders within its format, keeping brands together only inside that format", () => {
    const line = (id: string, brand: string, format: string, qty: number) => ({
      id, sku_id: id, qty_ordered: qty, qty_picked: null,
      skus: { name: `${brand} · ${format}`, brands: { name: brand }, formats: { name: format } },
    });
    const model = toPickSheetViewProps({ orders: [
      { ...pickSheet.orders[0]!, order_lines: [line("hazy-half", "Hazy", "Half", 4), line("pils-case", "Pils", "Case", 10), line("hazy-case", "Hazy", "Case", 2)] },
      { ...pickSheet.orders[1]!, order_lines: [line("pils-case", "Pils", "Case", 3)] },
    ] }, ["warehouse"]);
    expect(model.groups[0]!.totals.map(t => [t.key, t.group, t.name, t.qty])).toEqual([
      ["hazy-case", "Case", "Hazy", 2],
      ["pils-case", "Case", "Pils", 13],
      ["hazy-half", "Half", "Hazy", 4],
    ]);
    // Each format heads its beers once, and a beer's quantity shares its row: a table hid it off the side (#2458).
    const markup = html(model);
    expect(markup).not.toContain("<table");
    const totals = markup.slice(markup.lastIndexOf("</p>")).split(/<[^>]+>/).filter(Boolean);
    expect(totals).toEqual(["Case", "Hazy", "2", "Pils", "13", "Half", "Hazy", "4"]);
  });

  it("totals two-decimal quantities of one SKU exactly", () => {
    const [a, b] = pickSheet.orders;
    const line = a!.order_lines[0]!;
    const model = toPickSheetViewProps({ orders: [
      { ...a!, order_lines: [{ ...line, qty_ordered: 1.1 }] },
      { ...b!, order_lines: [{ ...line, qty_ordered: 2.2 }] },
    ] }, ["warehouse"]);
    expect(model.groups[0]!.totals.map(t => t.qty)).toEqual([3.3]);
  });

  it("marks a row whose order was changed after pick (#811)", () => {
    const orders = pickSheet.orders.map((o, i) => i === 1 ? { ...o, repick_since: "2026-09-02T14:00:00.000Z" } : o);
    const rows = toPickSheetViewProps({ orders }, ["warehouse"]).groups[0]!.rows;
    expect(rows.map((r) => r.changedAfterPick)).toEqual([undefined, true, undefined]);
    for (const role of ["warehouse", "sales"]) {
      const markup = html(toPickSheetViewProps({ orders }, [role]), { linkRows: true });
      expect(markup).toContain("changed after pick");
      expect(markup).toContain("Count only the added or raised lines.");
    }
    expect(html()).not.toContain("changed after pick");
  });

  it("keeps sales-only readers' orders and totals without warehouse action links", () => {
    const orders = [
      pickSheet.orders[0]!,
      { ...pickSheet.orders[1]!, status: "picked" },
      { ...pickSheet.orders[2]!, status: "picked", needs_restock: true },
      { ...pickSheet.orders[0]!, id: "transfer", status: "picked", kind: "taproom_transfer" },
    ];
    const model = toPickSheetViewProps({ orders }, ["sales"]);
    const warehouse = toPickSheetViewProps({ orders }, ["warehouse"]);
    expect(model.groups[0]!.rows.every((row) => row.action === undefined)).toBe(true);
    expect(model.groups[0]!.rows.map((row) => [row.title, row.detail, row.href])).toEqual(
      warehouse.groups[0]!.rows.map((row) => [row.title, row.detail, row.href]),
    );
    expect(model.groups[0]!.totals).toEqual(warehouse.groups[0]!.totals);
    const markup = html(model, { linkRows: true });
    for (const order of orders) expect(markup).toContain(`href="/orders/${order.id}"`);
    expect(markup).not.toMatch(/href="\/orders\/[^"]+\/(?:pick|ship|complete|restock)"/);
  });

  it.each([["warehouse"], ["admin"], ["sales", "warehouse"]])("offers fulfillment actions to roles %j", (...roles) => {
    const orders = pickSheet.orders.map((o, i) => i === 1 ? { ...o, status: "picked" } : i === 2 ? { ...o, status: "picked", needs_restock: true } : o);
    const model = toPickSheetViewProps({ orders }, roles);
    const id = (n: number) => `/orders/00000000-0000-4000-8000-00000000023${n}`;
    // Each verb keeps the tone Today, Work and Orders draw it in.
    expect(model.groups[0]!.rows.map((r) => r.action)).toEqual([
      { verb: "Pick", tone: "info", href: `${id(1)}/pick` },
      { verb: "Ship", tone: "info", href: `${id(2)}/ship` },
      { verb: "Put back", tone: "attention", href: `${id(4)}/restock` },
    ]);
    const transfer = toPickSheetViewProps({ orders: [{ ...pickSheet.orders[0]!, status: "picked", kind: "taproom_transfer", customers: null, to_location: { name: "Main Taproom" } }] }, roles);
    expect(transfer.groups[0]!.rows[0]!.title).toMatch(/^Taproom transfer to Main Taproom · /);
    expect(transfer.groups[0]!.rows.map((r) => r.action)).toEqual([{ verb: "Complete transfer", tone: "info", href: `${id(1)}/complete` }]);
    const markup = html(model, { linkRows: true });
    expect(markup).toMatch(/<a[^>]*href="\/orders\/00000000-0000-4000-8000-000000000232\/ship"/);
    expect(markup).not.toMatch(/>Open</);
  });

  it("names an empty sheet without inventing rows", () => {
    const model = toPickSheetViewProps({ orders: [] }, ["warehouse"]);
    expect(model.empty?.title).toBe("Nothing confirmed to pick");
    expect(model.groups).toEqual([]);
  });

  it("points an empty sheet to the submitted orders waiting to be confirmed", () => {
    const empty = toPickSheetViewProps({ orders: [] }, ["warehouse"]);
    expect(html(empty, { ordersHref: "/orders?status=submitted" })).toMatch(/<a[^>]*href="\/orders\?status=submitted"[^>]*>Orders to confirm<\/a>/);
    const inventory = html(empty);
    expect(inventory).toContain("Orders to confirm");
    expect(inventory).not.toContain('href="/orders');
  });

  it("groups by requested_ship_date and keeps undated orders under Unscheduled", () => {
    const model = toPickSheetViewProps({
      orders: [
        { ...pickSheet.orders[0]!, requested_ship_date: "2026-09-02" },
        { ...pickSheet.orders[1]!, requested_ship_date: null },
      ],
    }, ["warehouse"]);
    expect(model.groups.map((g) => g.title)).toEqual(["Sep 2, 2026", "Unscheduled"]);
    expect(model.groups[0]?.rows).toHaveLength(1);
    expect(model.groups[1]?.rows[0]?.title).toMatch(/^Al’s Bar ·/);
  });

  it("hides the weekday chips when filters is null and links rows when asked", () => {
    const markup = html(toPickSheetViewProps(pickSheet, ["warehouse"]), { filters: null, linkRows: true });
    expect(markup).not.toMatch(/Thu 9\/3/);
    expect(markup).toMatch(/href="\/orders\/00000000-0000-4000-8000-000000000231\/pick"/);
  });

});

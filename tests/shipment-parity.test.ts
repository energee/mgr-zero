import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const { query, permission, actor } = vi.hoisted(() => ({ query: vi.fn(), permission: vi.fn(), actor: { roles: ["admin"] } }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "Pacific/Kiritimati", roles: actor.roles }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery", userId: "actor", roles: actor.roles }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query, requirePagePermission: permission }));
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw new Error(href); } }));
import ShipPage from "@/app/(app)/orders/[id]/ship/page";
import CompleteTransferPage from "@/app/(app)/orders/[id]/complete/page";
import PickSheetPage from "@/app/(app)/pick/page";
import { ShipForm, buildShipLines, shipmentSourceNeeds, shippedLines, shortReasonNeeds, type ShippingSnapshot } from "@/app/(app)/orders/[id]/ship-form";
import { toShipmentDoneViewProps } from "@/lib/mgr/shipment-done-view";
import { ShipmentDoneView } from "@/components/mgr/views/shipment-done";
import type { ShipSources } from "@/lib/commands/orders";
import { defaultShipmentDestination, newShipmentSource, setShipmentDestination, ShipmentSourcesView } from "@/components/mgr/views/shipment-sources";
import { toShipViewProps } from "@/lib/mgr/ship-view";
import { toCompleteTransferViewProps } from "@/lib/mgr/complete-transfer-view";
import { submitReason } from "@/lib/mgr/submit-reason";

const params = Promise.resolve({ id: "order" });
const order = { id: "order", order_no: 23, kind: "wholesale", status: "picked", from_location_id: "warehouse", to_location_id: null };
const lines: ShippingSnapshot["lines"] = [
  { id: "a", sku_id: "sku-a", qty_ordered: 3, qty_picked: 3, qty_shipped: null, skus: { name: "Exact can SKU" } },
  { id: "b", sku_id: "sku-b", qty_ordered: 2, qty_picked: 2, qty_shipped: null, skus: { name: "Other SKU" } },
];
const available: ShipSources = { bins: [{ id: "bin", name: "Cooler", location_id: "warehouse" }], destinationBins: [],
  stock: [
    { stock_id: "sku-b", bin_id: "wrong", lot_id: null, kind: "sku", keg_size: null, name: "Other SKU", unit: "can", lot_code: null, qty: 2 },
    { stock_id: "sku-a", bin_id: "bin", lot_id: null, kind: "sku", keg_size: null, name: "Exact can SKU", unit: "can", lot_code: null, qty: 3 },
  ] };
beforeEach(() => {
  query.mockReset(); permission.mockReset();
  actor.roles = ["admin"];
  query.mockImplementation(async name => {
    if (name === "get_order") return { order, lines, events: [], shipment: null };
    if (name === "list_locations") return [{ id: "warehouse", name: "Actual warehouse" }];
    if (name === "get_order_ship_sources") return available;
    throw new Error(name);
  });
});

it("names the customer, destination and optional requested day on Ship", () => {
  const snapshot = { order: { ...order, customers: { name: "Table Beer buyer" }, ship_tos: { country: "US", city: "Pittsburgh", state: "PA" }, requested_ship_date: "2026-12-29" }, lines, locations: [] };
  expect(toShipViewProps(snapshot).subtitle).toBe("Table Beer buyer · Pittsburgh, PA · ships Dec 29, 2026");
  expect(toShipViewProps({ ...snapshot, order: { ...snapshot.order, pickup: true } }).subtitle).toBe("Table Beer buyer · pickup · ships Dec 29, 2026");
  expect(toShipViewProps({ ...snapshot, order: { ...snapshot.order, requested_ship_date: null } }).subtitle).toBe("Table Beer buyer · Pittsburgh, PA");
});

it("closes a complete single source and opens incomplete or split source lines", () => {
  const line = { key: "a", name: "Exact can SKU", qty: 3, options: [{ key: "bin:", label: "Cooler · 3 available" }] };
  const draw = (rows: { key: string; qty: string; toBinId: string }[], requiresDestination = false) =>
    renderToStaticMarkup(createElement(ShipmentSourcesView, { lines: [line], allocations: { a: rows }, requiresDestination }));
  expect(draw([{ key: "bin:", qty: "3", toBinId: "" }])).toMatch(/<details[^>]*><summary/);
  expect(draw([{ key: "bin:", qty: "3", toBinId: "" }])).toContain("Cooler · 3 available");
  for (const rows of [[], [{ key: "bin:", qty: "2", toBinId: "" }], [{ key: "", qty: "3", toBinId: "" }], [{ key: "bin:", qty: "1", toBinId: "" }, { key: "bin:", qty: "2", toBinId: "" }]]) {
    expect(draw(rows)).toMatch(/<details[^>]* open=""/);
  }
  expect(draw([{ key: "bin:", qty: "3", toBinId: "" }], true)).toMatch(/<details[^>]* open=""/);
  expect(draw([{ key: "bin:", qty: "3", toBinId: "dest" }], true)).not.toMatch(/<details[^>]* open=""/);
});

it("names held-back beer on the immediate and reopened confirmation, but not a full shipment", () => {
  const shipped = [{ ...lines[0], qty_shipped: 2 }];
  for (const current of [shippedLines([lines[0]], [{ lineId: "a", qty: 2, ordered: lines[0].qty_ordered, picked: 3, shortReason: undefined, sources: [] }]), shipped]) {
    const model = toShipmentDoneViewProps({ order, lines: current, invoice: null, backHref: "/orders/order" });
    expect(model.restockNote).toBe("Put back 1 Exact can SKU. Picked but not shipped.");
    expect(model.restockHref).toBe("/orders/order/restock");
    const markup = renderToStaticMarkup(createElement(ShipmentDoneView, { model }));
    expect(markup.indexOf(">Put back<")).toBeLessThan(markup.indexOf(">Open order<"));
  }
  const full = toShipmentDoneViewProps({ order, lines: [{ ...lines[0], qty_shipped: 3 }], invoice: null });
  expect(full.restockNote).toBeUndefined();
  expect(full.restockHref).toBeUndefined();
  const transfer = toCompleteTransferViewProps({ order, lines: shipped, locations: [] }).lines[0];
  expect(transfer.detail).toBe("2 / 3 · 1 to put back");
  expect(transfer.tone).toBe("w");
});

it("keeps fractional staged quantities exact on Shipped and Complete transfer", () => {
  const fractional = [{ ...lines[0], qty_ordered: 1, qty_picked: 0.3, qty_shipped: 0.1 }];
  expect(toShipmentDoneViewProps({ order, lines: fractional, invoice: null }).restockNote).toBe("Put back 0.2 Exact can SKU. Picked but not shipped.");
  expect(toCompleteTransferViewProps({ order, lines: fractional, locations: [] }).lines[0].detail).toBe("0.1 / 0.3 · 0.2 to put back");
});

it.each([
  [["warehouse"], false],
  [["admin"], true],
  [["warehouse", "sales"], true],
] as const)("keeps return permissions for %j both before shipping and after a reload", async (roles, allowed) => {
  actor.roles = [...roles];
  const { children: form } = (await ShipPage({ params })).props;
  expect(form.props.canReturn).toBe(allowed);
  query.mockImplementation(async name => {
    if (name === "get_order") return {
      order: { ...order, status: "shipped" }, lines: [{ ...lines[0], qty_shipped: 3 }],
      shipment: { id: "shipment", invoice_timing: "now", deliveries: [], invoices: [{ id: "invoice", invoice_no: 83 }] }, events: [],
    };
    if (name === "list_locations") return [];
    throw new Error(name);
  });
  const page = await ShipPage({ params });
  expect(page.props.model.returnHref).toBe(allowed ? "/invoices/invoice/return" : undefined);
  const markup = renderToStaticMarkup(page);
  expect(markup.includes('href="/invoices/invoice/return"')).toBe(allowed);
  expect(markup.includes("ask Admin or Sales")).toBe(!allowed);
});

it("compares Pick headings with the brewery day rather than UTC", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-29T10:30:00Z"));
  query.mockResolvedValue(["2026-12-29", "2026-12-30", "2026-12-31", null].map((requested_ship_date, index) => ({
    ...order, id: String(index), requested_ship_date, customers: { name: "Buyer" }, order_lines: lines,
  })));
  try {
    const page = await PickSheetPage({ searchParams: Promise.resolve({}) });
    expect(page.props.model.groups.map((group: { status?: string }) => group.status)).toEqual(["Overdue", "Today", undefined, undefined]);
  } finally {
    vi.useRealTimers();
  }
});

it("preserves explicit bin/lot identities, decimals, transfer destinations and held-back zero lines", () => {
  expect(buildShipLines(lines, { a: "1.5", b: "0" }, {
    a: [{ key: "bin:", qty: "1.5", toBinId: "destination" }],
    b: [{ key: "wrong:", qty: "2", toBinId: "" }],
  }, available)).toEqual([
    { lineId: "a", qty: 1.5, ordered: 3, picked: 3, sources: [{ binId: "bin", lotId: null, qty: 1.5, toBinId: "destination" }] },
    { lineId: "b", qty: 0, ordered: 2, picked: 2, sources: [] },
  ]);
  expect(buildShipLines(lines, { a: "1", b: "0" }, { a: [{ key: "wrong:", qty: "1", toBinId: "" }] }, available)[0].sources[0].binId).toBeUndefined();
});

it("explains missing and invalid shipment sources before submitting (#1385)", () => {
  const shipLines = [lines[0]];
  const quantities = { a: "2" };
  const needs = (rows: { key: string; qty: string; toBinId: string }[], transfer = false) =>
    shipmentSourceNeeds(shipLines, quantities, { a: rows }, available, transfer);
  expect(needs([])).toHaveLength(1);
  expect(needs([{ key: "", qty: "2", toBinId: "" }])).toHaveLength(1);
  expect(needs([{ key: "wrong:", qty: "2", toBinId: "" }])).toHaveLength(1);
  expect(needs([{ key: "bin:", qty: "", toBinId: "" }])).toHaveLength(1);
  const wrongTotal = needs([{ key: "bin:", qty: "3", toBinId: "" }]);
  expect(wrongTotal).toHaveLength(1);
  expect(wrongTotal[0]).toEqual(expect.stringContaining("2"));
  expect(wrongTotal[0]).toEqual(expect.stringContaining("3"));
  expect(needs([{ key: "bin:", qty: "0.1", toBinId: "" }, { key: "bin:", qty: "0.2", toBinId: "" }])[0]).toContain("(currently 0.3)");
  expect(needs([{ key: "bin:", qty: "1", toBinId: "" }, { key: "bin:", qty: "1", toBinId: "" }])).toHaveLength(1);
  expect(needs([{ key: "bin:", qty: "2", toBinId: "" }], true)).toHaveLength(1);
  expect(submitReason(needs([{ key: "bin:", qty: "2", toBinId: "destination" }], true))).toBeNull();
  expect(shipmentSourceNeeds(shipLines, { a: "0" }, {}, available, true)).toEqual([]);
  expect(shipmentSourceNeeds(shipLines, { a: "0.3" }, { a: [
    { key: "bin:", qty: "0.1", toBinId: "" }, { key: "second:", qty: "0.2", toBinId: "" },
  ] }, { ...available, stock: [...available.stock, { ...available.stock[1], bin_id: "second" }] }, false)).toEqual([]);
});

it("prefills each added source with the edited line's remaining quantity (#1385)", () => {
  expect(newShipmentSource(2, [])).toEqual({ key: "", qty: "2", toBinId: "" });
  expect(newShipmentSource(3, [{ key: "bin:", qty: "1.25", toBinId: "" }])).toEqual({ key: "", qty: "1.75", toBinId: "" });
  expect(newShipmentSource(0.3, [{ key: "bin:", qty: "0.1", toBinId: "" }]).qty).toBe("0.2");
  expect(newShipmentSource(2, [{ key: "bin:", qty: "3", toBinId: "" }]).qty).toBe("0");
});

it("copies a chosen destination to empty sources without replacing another beer's choice (#2482)", () => {
  const allocations = {
    a: [{ key: "bin:", qty: "3", toBinId: "" }],
    b: [{ key: "wrong:", qty: "1", toBinId: "other" }, { key: "second:", qty: "1", toBinId: "" }],
    later: [],
  };
  const filled = setShipmentDestination(allocations, "a", 0, "cooler");
  expect(filled).toEqual({
    a: [{ key: "bin:", qty: "3", toBinId: "cooler" }],
    b: [{ key: "wrong:", qty: "1", toBinId: "other" }, { key: "second:", qty: "1", toBinId: "cooler" }],
    later: [],
  });
  expect(allocations.a[0].toBinId).toBe("");
  expect(setShipmentDestination(filled, "b", 1, "dry")).toEqual({
    ...filled, b: [filled.b[0], { ...filled.b[1], toBinId: "dry" }],
  });
  expect(setShipmentDestination(filled, "a", 0, "")).toEqual({
    ...filled, a: [{ ...filled.a[0], toBinId: "" }],
  });
});

it("adds a source with the destination already shown, or the transfer's only bin (#2482)", () => {
  const bins = [{ id: "cooler" }, { id: "dry" }];
  const allocations = setShipmentDestination({
    a: [{ key: "bin:", qty: "3", toBinId: "" }],
    b: [],
  }, "a", 0, "dry");
  const visible = [{ key: "a", qty: 3 }, { key: "b", qty: 2 }];
  expect(newShipmentSource(2, allocations.b, defaultShipmentDestination(allocations, bins, visible)))
    .toEqual({ key: "", qty: "2", toBinId: "dry" });
  expect(newShipmentSource(4, allocations.a, defaultShipmentDestination(allocations, bins, visible)))
    .toEqual({ key: "", qty: "1", toBinId: "dry" });
  expect(newShipmentSource(2, [], defaultShipmentDestination({}, [bins[0]], visible)).toBinId).toBe("cooler");
  expect(newShipmentSource(2, [], defaultShipmentDestination({}, bins, visible)).toBinId).toBe("");
  expect(newShipmentSource(2, [], defaultShipmentDestination({}, [], visible)).toBinId).toBe("");
});

it("adds sources using only positive-quantity lines in page order, retaining hidden choices (#2482)", () => {
  const bins = [{ id: "cooler" }, { id: "dry" }];
  const allocations = {
    a: [{ key: "bin:", qty: "2", toBinId: "dry" }],
    b: [{ key: "wrong:", qty: "1", toBinId: "cooler" }],
  };
  const visible = [{ key: "a", qty: 0 }, { key: "b", qty: 3 }];
  expect(newShipmentSource(3, allocations.b, defaultShipmentDestination(allocations, bins, visible)))
    .toEqual({ key: "", qty: "2", toBinId: "cooler" });
  expect(defaultShipmentDestination(allocations, bins, [{ key: "b", qty: 3 }, { key: "a", qty: 2 }])).toBe("cooler");
  expect(defaultShipmentDestination(allocations, bins, [{ key: "a", qty: 2 }, { key: "b", qty: 3 }])).toBe("dry");
  const hiddenOnly = { ...allocations, b: [] };
  expect(defaultShipmentDestination(hiddenOnly, bins, visible)).toBe("");
  expect(defaultShipmentDestination(hiddenOnly, [bins[0]], visible)).toBe("cooler");
});

it("sends a trimmed reason only for a line that ships short (#624)", () => {
  const built = buildShipLines(lines, { a: "1", b: "2" }, { a: [{ key: "bin:", qty: "1", toBinId: "" }], b: [{ key: "wrong:", qty: "2", toBinId: "" }] }, available, { a: " one can dented ", b: "ignored" });
  expect(built.map(line => line.shortReason)).toEqual(["one can dented", undefined]);
  expect(buildShipLines(lines, { a: "1", b: "2" }, {}, available, { a: "  " })[0].shortReason).toBeUndefined();
});

it("needs and sends a reason for a line shipped below ordered, although the whole pick ships (#2528)", () => {
  const shortPicked = [{ ...lines[0], qty_ordered: 5 }, lines[1]];
  const needs = (a: string, reason = "") => shortReasonNeeds(shortPicked, { a, b: "2" }, { a: reason });
  expect(needs("3")).toEqual(["a reason for shipping Exact can SKU short"]);
  expect(needs("3", "  ")).toHaveLength(1);
  expect(needs("3", "two cans dented")).toEqual([]);
  expect(shortReasonNeeds(lines, { a: "3", b: "2" }, {})).toEqual([]);
  expect(buildShipLines(shortPicked, { a: "3", b: "2" }, {}, available, { a: "two cans dented" }).map(line => line.shortReason)).toEqual(["two cans dented", undefined]);
});

it("confirms only the reason ship_order was sent, not a leftover one on a full line", () => {
  const ship = buildShipLines(lines, { a: "1", b: "2" }, {}, available, { a: " one can dented ", b: "typed, then raised back to full" });
  const tape = toShipmentDoneViewProps({ order, invoice: null, lines: shippedLines(lines, ship) }).tape.map(row => row[0]);
  expect(tape[0]).toMatch(/· short: one can dented$/);
  expect(tape[1]).not.toMatch(/short:/);
});

it("keeps the saved short-pick reason when shipping the full picked amount", () => {
  const pickedLines = [{ ...lines[0], short_reason: "two cans unavailable" }]; // Short lowered the order to the count.
  const ship = buildShipLines(pickedLines, { a: "3" }, {}, available, { a: "typed, then raised back to full" });
  const immediate = toShipmentDoneViewProps({ order, invoice: null, lines: shippedLines(pickedLines, ship) });
  const reloaded = toShipmentDoneViewProps({ order, invoice: null, lines: [{ ...pickedLines[0], qty_shipped: 3 }] });
  expect(immediate.tape).toEqual(reloaded.tape);
  expect(immediate.tape[0][0]).toMatch(/· short: two cans unavailable$/);
});

it("guards both shipment pages before reading data", async () => {
  permission.mockImplementation(() => { throw new Error("denied"); });
  await expect(ShipPage({ params })).rejects.toThrow("denied");
  await expect(CompleteTransferPage({ params })).rejects.toThrow("denied");
  expect(query).not.toHaveBeenCalled();
});

it("supplies actual source options and redirects a transfer to its own flow", async () => {
  const { children: page } = (await ShipPage({ params })).props;
  expect(page.type).toBe(ShipForm);
  expect(page.props.available).toBe(available);
  expect(page.props.snapshot.lines).toBe(lines);
  expect(page.props.timeZone).toBe("Pacific/Kiritimati");
  await expect(CompleteTransferPage({ params })).rejects.toThrow("/orders/order");
});

it.each(["now", "on_delivery"] as const)("shows durable confirmation after route refresh (%s)", async invoiceTiming => {
  query.mockImplementation(async name => {
    if (name === "get_order") return {
      order: { ...order, status: "shipped" }, lines: lines.map(line => ({ ...line, qty_shipped: 1 })),
      shipment: { id: "shipment", invoice_timing: invoiceTiming, deliveries: [], invoices: invoiceTiming === "now" ? [{ id: "invoice", invoice_no: 83 }] : [] },
      events: [{ event: "shipped", payload: { invoice_id: invoiceTiming === "now" ? "invoice" : null, warnings: [{ pool: "Owned", keg_size: "half_bbl", location: "Warehouse", short: 2 }] } }],
    };
    if (name === "list_locations") return [];
    throw new Error(name);
  });
  const page = await ShipPage({ params });
  expect(page.type).toBe(ShipmentDoneView);
  expect(page.props.model.invoice).toBe(invoiceTiming === "now" ? "INV-0083 · assigned" : "Deferred to delivery");
  expect(page.props.model.invoiceHref).toBe(invoiceTiming === "now" ? "/invoices/invoice" : undefined);
  expect(page.props.model.returnHref).toBe(invoiceTiming === "now" ? "/invoices/invoice/return" : undefined);
  expect(page.props.model.warnings).toEqual(["Owned ½ bbl · Warehouse: 2 kegs short · check your other locations, then record Acquired kegs"]);
  expect(page.props.model.routeHref).toBe("/routes/new?add=shipment");
  expect(query.mock.calls.some(call => call[0] === "get_order_ship_sources")).toBe(false);
});

it("finds the invoice of a shipment recorded without a shipped event, as an imported historical order is", async () => {
  query.mockImplementation(async name => {
    if (name === "get_order") return {
      order: { ...order, status: "shipped" }, lines: lines.map(line => ({ ...line, qty_shipped: 1 })),
      shipment: { id: "shipment", invoice_timing: "now", deliveries: [], invoices: [{ id: "invoice", invoice_no: 207 }] },
      events: [{ event: "recorded_historical", payload: { invoice_id: "invoice" } }],
    };
    if (name === "list_locations") return [];
    throw new Error(name);
  });
  const page = await ShipPage({ params });
  expect(page.props.model.invoice).toBe("INV-0207 · assigned");
  expect(page.props.model.returnHref).toBe("/invoices/invoice/return");
});

it("links the invoice delivery raised on an on-delivery shipment, and says it was raised at delivery", async () => {
  query.mockImplementation(async name => {
    if (name === "get_order") return {
      order: { ...order, status: "shipped" }, lines: lines.map(line => ({ ...line, qty_shipped: 1 })),
      shipment: { id: "shipment", invoice_timing: "on_delivery", deliveries: [{ outcome: "delivered" }], invoices: [{ id: "invoice", invoice_no: 91 }] },
      events: [{ event: "shipped", payload: { invoice_id: null } }],
    };
    if (name === "list_locations") return [];
    throw new Error(name);
  });
  const page = await ShipPage({ params });
  expect(page.props.model.invoice).toBe("INV-0091 · assigned");
  expect(page.props.model.returnHref).toBe("/invoices/invoice/return");
  expect(page.props.model.tape.at(-1)).toEqual(["INV-0091", "invoiced at delivery"]);
});

it.each([
  ["already on a route", { pickup: false }, [{ outcome: null }]],
  ["a pickup", { pickup: true }, []],
])("offers no Add to route for a shipment %s, and still names its destination (#1505)", async (_, flags, deliveries) => {
  query.mockImplementation(async name => {
    if (name === "get_order") return {
      order: { ...order, ...flags, ship_tos: { country: "US", state: "PA" }, status: "shipped" }, lines: lines.map(line => ({ ...line, qty_shipped: 1 })),
      shipment: { id: "shipment", invoice_timing: "now", deliveries, invoices: [] }, events: [{ event: "shipped", payload: { invoice_id: null } }],
    };
    if (name === "list_locations") return [];
    throw new Error(name);
  });
  const page = await ShipPage({ params });
  expect(page.props.model.routeHref).toBeUndefined();
  expect(page.props.model.tape[0][0]).toContain("ships to PA");
});

it("links Return shipment to the invoice's return page, and says where a deferred one starts (#1489)", () => {
  const invoiced = toShipmentDoneViewProps({ order, invoice: { invoice_no: 83 }, lines, invoiceHref: "/invoices/invoice", canReturn: true });
  expect(renderToStaticMarkup(createElement(ShipmentDoneView, { model: invoiced }))).toMatch(/<a[^>]*href="\/invoices\/invoice\/return"[^>]*>Return shipment<\/a>/);
  const deferred = toShipmentDoneViewProps({ order, invoice: null, lines, invoiceTiming: "on_delivery", canReturn: true });
  expect(deferred.returnHref).toBeUndefined();
  expect(deferred.info).toBe("The invoice is raised at delivery. To correct this shipment, open that invoice and select Return.");
});

import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReturnCreditView } from "@/components/mgr/views/return-credit";
const { query, permission } = vi.hoisted(() => ({ query: vi.fn(), permission: vi.fn() }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery", roles: ["admin"] }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query, requirePagePermission: permission }));
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw new Error(href); }, notFound: () => { throw new Error("not found"); } }));
import ReturnPage from "@/app/(app)/invoices/[id]/return/page";
import RefusedReturnPage from "@/app/(app)/work/deliveries/[id]/return/page";
import { defaultRefusedEntries, RefusedReturnFormView, refusedReturnOverage } from "@/components/mgr/views/refused-return";
import { CreditMemoForm, buildReturnLines } from "@/app/(app)/invoices/[id]/credit-memo-form";
import { returnQuantities, toReturnCreditViewProps } from "@/lib/mgr/return-credit-view";

const params = Promise.resolve({ id: "invoice" });
const invoice = { id: "invoice", invoice_no: 35, kind: "invoice", shipment_id: "shipment", shipments: { deliveries: [{ id: "actual-stop" }] } };
const line = { id: "line", kind: "sku", sku_id: "sku", keg_size: null, qty: 2, qty_returnable: 0.5, qty_creditable: 1.5, unit_price_cents: 101, description: "Actual line", skus: null };
const deposit = { ...line, id: "deposit", kind: "keg_deposit", sku_id: null, keg_size: "half_bbl", qty_returnable: 1, qty_creditable: 1, unit_price_cents: 3000, description: "Keg deposit" };
beforeEach(() => {
  query.mockReset(); permission.mockReset();
  query.mockImplementation(async name => name === "get_invoice" ? { invoice, lines: [line, deposit, { ...line, id: "adjustment", kind: "adjustment", sku_id: null }] } : []);
});

it.each([
  ["fleet", "half_bbl", true],
  ["other", "half_bbl", false],
  ["fleet", "sixth_bbl", false],
] as const)("matches the shipped shell to its own deposit by pool and size (%s, %s)", async (pool, size, expected) => {
  const shell = { pool_id: "fleet", keg_size: "half_bbl", order_line_id: "order-line" };
  const charge = { ...deposit, keg_pool_id: pool, keg_size: size, order_line_id: "order-line" };
  query.mockImplementation(async name => {
    if (name === "get_invoice") return { invoice, lines: [line, { ...charge, id: "other", order_line_id: "other" }, charge] };
    if (name === "get_invoice_return_sources") return [{ sku_id: "sku", shell }];
    return [];
  });
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  const result = returnQuantities(page.props.lines, { line: "1" });
  if (expected) {
    expect(result.quantities).toEqual({ line: "1", deposit: "1" });
    expect(result.warning).toBeUndefined();
  } else {
    expect(result.quantities).toEqual({ line: "1" });
    expect(result.warning).toBe("1 keg comes back but its deposit is not refunded");
    expect(returnQuantities(page.props.lines, { line: "1", other: "1" }).warning).toBe(result.warning);
    expect(returnQuantities(page.props.lines, { line: "1", deposit: "1" }).warning).toBeUndefined();
    expect(returnQuantities(page.props.lines, { line: "2", deposit: "1" }).warning).toBe(result.warning);
  }
});

it("does not warn for a zero-deposit shell or borrow another line's deposit", async () => {
  const shell = { pool_id: "fleet", keg_size: "half_bbl", order_line_id: "free" };
  query.mockImplementation(async name => {
    if (name === "get_invoice") return { invoice, lines: [line, { ...deposit, order_line_id: "paid", keg_pool_id: "fleet" }] };
    if (name === "get_invoice_return_sources") return [{ sku_id: "sku", shell }];
    return [];
  });
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(returnQuantities(page.props.lines, { line: "1" })).toEqual({ quantities: { line: "1" } });
});

it("leaves legacy deposit refunds to staff without warning", async () => {
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(returnQuantities(page.props.lines, { line: "1" })).toEqual({ quantities: { line: "1" } });
  expect(returnQuantities(page.props.lines, { line: "1", deposit: "1" }).quantities.deposit).toBe("1");
});

it("caps only suggested refunds and preserves staff entries including zero", () => {
  const lines = [{ id: "beer", deposit: { id: "d", matches: true, qtyReturnable: 2 } }, { id: "d" }];
  expect(returnQuantities(lines, { beer: "3" }).quantities.d).toBe("2");
  expect(returnQuantities(lines, { beer: "1" }).quantities.d).toBe("1");
  for (const d of ["0", "1", ""]) expect(returnQuantities(lines, { beer: "3", d }).quantities.d).toBe(d);
  expect(returnQuantities(lines, { beer: "" }).quantities.d).toBeUndefined();
});

it("guards deep links before loading invoice, sources and bins", async () => {
  permission.mockImplementation(() => { throw new Error("denied"); });
  await expect(ReturnPage({ params, searchParams: Promise.resolve({}) })).rejects.toThrow("denied");
  expect(permission).toHaveBeenCalledWith(expect.objectContaining({ breweryId: "brewery" }), "return_shipment");
  expect(query).not.toHaveBeenCalled();
});

it("binds invoice identities and captured prices without fabricated order data", async () => {
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.type).toBe(CreditMemoForm);
  expect(page.props.lines).toEqual([
    { id: "line", kind: "sku", skuId: "sku", label: "Actual line", qty: 2, qtyReturnable: 0.5, qtyRefused: 1, unitPriceCents: 101 },
    { id: "deposit", kind: "keg_deposit", skuId: null, label: "Keg deposit · ½ bbl", qty: 2, qtyReturnable: 1, unitPriceCents: 3000 },
  ]);
  expect(page.props.invoiceNo).toBe(35);
  expect(page.props.shipmentId).toBe("shipment");
});

it("names the refused beer separately and links to the invoice shipment's actual stop", async () => {
  query.mockImplementation(async name => name === "get_invoice"
    ? { invoice, lines: [{ ...line, qty_creditable: 2, qty_returnable: 1 }, deposit] }
    : []);
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.props.refusedHref).toBe("/invoices/invoice/return?refusedDeliveryId=actual-stop");
  expect(page.props.lines).toMatchObject([{ qtyReturnable: 1, qtyRefused: 1 }, { qtyReturnable: 1 }]);
  expect(page.props.lines[1].qtyRefused).toBeUndefined();
});

it.each([0, 1])("keeps ordinary return limits and no refusal link when %s accepted units remain", async remaining => {
  query.mockImplementation(async name => name === "get_invoice"
    ? { invoice, lines: [{ ...line, qty_creditable: remaining, qty_returnable: remaining }, deposit] }
    : []);
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.props.refusedHref).toBeUndefined();
  expect(page.props.lines[0]).toMatchObject({ qtyReturnable: remaining, qtyRefused: 0 });
});

it("does not invent a delivery link for an invoice without a stop", async () => {
  query.mockImplementation(async name => name === "get_invoice"
    ? { invoice: { ...invoice, shipments: { deliveries: [] } }, lines: [line] }
    : []);
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.props.refusedHref).toBeUndefined();
  expect(page.props.lines[0].qtyRefused).toBe(1);
});

it.each([0, 1])("shows outstanding refusals even with %s accepted units left to return", remaining => {
  const model = toReturnCreditViewProps({
    invoice: { invoice_no: 35 }, locations: [], refusedHref: "/invoices/invoice/return?refusedDeliveryId=actual-stop",
    lines: [{ id: "line", qty_shipped: 2, qty_returnable: remaining, qty_refused: 1, qty_returning: 0, unit_price_cents: 101, skus: null }],
  });
  expect(model.title).toBe("Beer return");
  expect(model.lines[0].detail).toBe(`shipped 2 · 1 refused at delivery · ${remaining} remaining to return`);
  expect(model.lines[0].maxReturning).toBe(remaining);
  const markup = renderToStaticMarkup(createElement(ReturnCreditView, { model }));
  expect(markup).toContain("Refused beer to return and credit");
  expect(markup).toContain("1 unit");
  expect(markup).not.toContain("1 units");
  expect(markup).toContain('href="/invoices/invoice/return?refusedDeliveryId=actual-stop"');
  expect(markup).not.toContain("No quantities remaining to return or refund");
});

it("displays fractional refusals without subtraction or summing artifacts", async () => {
  query.mockImplementation(async name => name === "get_invoice"
    ? { invoice, lines: [{ ...line, qty_creditable: 0.3, qty_returnable: 0.1 }] }
    : []);
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.props.lines[0].qtyRefused).toBe(0.2);
  const model = toReturnCreditViewProps({
    invoice: { invoice_no: 35 }, locations: [],
    lines: [0.1, 0.2].map((qty, index) => ({ id: String(index), qty_shipped: 1, qty_refused: qty, qty_returning: 0, unit_price_cents: 101, skus: null })),
  });
  expect(model.qtyRefused).toBe(0.3);
});

it("keeps the ordinary empty state only when no beer is refused", () => {
  const model = toReturnCreditViewProps({
    invoice: { invoice_no: 35 }, locations: [],
    lines: [{ id: "line", qty_shipped: 2, qty_returnable: 0, qty_returning: 0, unit_price_cents: 101, skus: null }],
  });
  const markup = renderToStaticMarkup(createElement(ReturnCreditView, { model }));
  expect(model.lines[0].detail).toBe("shipped 2 · 0 remaining to return");
  expect(markup).toContain("No quantities remaining to return or refund");
  expect(markup).not.toContain("Refused beer to return and credit");
});

it.each([
  { outstanding: 1, creditable: 1.5, maximum: 1 },
  { outstanding: 2, creditable: 1.5, maximum: 1.5 },
  { outstanding: 1, creditable: 0, maximum: 0 },
  { outstanding: 0, creditable: 1.5, maximum: 0 },
])("caps an explicit refusal by both outstanding and uncredited beer: $outstanding / $creditable", async ({ outstanding, creditable, maximum }) => {
  query.mockImplementation(async name => {
    if (name === "get_invoice") return { invoice, lines: [{ ...line, qty_returnable: 0, qty_creditable: creditable }, deposit] };
    if (name === "get_delivery_stop") return { invoice: { id: invoice.id }, delivery: { needs_credit: true } };
    if (name === "list_refused_returns") return outstanding ? [{ sku_id: "sku", outstanding_qty: outstanding }] : [];
    return [];
  });
  const page = await ReturnPage({ params, searchParams: Promise.resolve({ refusedDeliveryId: "stop" }) });
  expect(page.props.lines).toMatchObject([
    { id: "line", qty: 2, qtyReturnable: maximum },
    { id: "deposit", qty: 2, qtyReturnable: 1 },
  ]);
  expect(page.props.refusedHref).toBeUndefined();
  expect(page.props.lines[0].qtyRefused).toBeUndefined();
  const model = toReturnCreditViewProps({ invoice: { invoice_no: 35 }, locations: [], lines: [], refusedDeliveryId: page.props.refusedDeliveryId });
  expect(model.title).toBe("Refused beer return");
  expect(renderToStaticMarkup(createElement(ReturnCreditView, { model }))).not.toContain("Refused beer to return and credit");
});

it("redirects an old refusal-credit link to stock-only recovery when no credit is needed", async () => {
  query.mockImplementation(async name => {
    if (name === "get_invoice") return { invoice, lines: [line] };
    if (name === "get_delivery_stop") return { invoice: { id: invoice.id }, delivery: { needs_credit: false } };
    return [];
  });
  await expect(ReturnPage({ params, searchParams: Promise.resolve({ refusedDeliveryId: "stop" }) }))
    .rejects.toThrow("/work/deliveries/stop/return");
});

it("does not apply another invoice's refusal to this invoice", async () => {
  query.mockImplementation(async name => {
    if (name === "get_invoice") return { invoice, lines: [line] };
    if (name === "get_delivery_stop") return { invoice: { id: "other-invoice" } };
    return [];
  });
  await expect(ReturnPage({ params, searchParams: Promise.resolve({ refusedDeliveryId: "stop" }) })).rejects.toThrow("not found");
});

it("retains exhausted invoice lines with a zero maximum", async () => {
  query.mockImplementation(async name => name === "get_invoice"
    ? { invoice, lines: [{ ...line, qty_returnable: 0, qty_creditable: 0 }, { ...deposit, qty_returnable: 0, qty_creditable: 0 }] }
    : []);
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.props.lines).toMatchObject([
    { id: "line", qty: 2, qtyReturnable: 0 },
    { id: "deposit", qty: 2, qtyReturnable: 0 },
  ]);
});

it.each([2, 1.7])("caps refused check-in at the source's %s remaining, not its original shipment (#2811)", async returnable => {
  query.mockImplementation(async name => {
    if (name === "get_delivery_stop") return { delivery: { routes: { id: "route" } }, invoice: null };
    if (name === "list_refused_returns") return [{ order_line_id: "line", sku_id: "sku", sku_name: "Pils", outstanding_qty: 4, customer_name: "Test buyer", needs_credit: false }];
    if (name === "get_invoice_return_sources") return [{ id: "remaining", sku_id: "sku", qty: -2, returnable, package_type: "can", location_id: "wh", lots: { code: "B" }, bins: { name: "Cold" } }];
    if (name === "list_locations") return [{ id: "wh", name: "Warehouse" }];
    if (name === "list_bins") return [{ id: "bin", name: "Cold", location_id: "wh" }];
    return [];
  });
  const page = await RefusedReturnPage({ params: Promise.resolve({ id: "stop" }) });
  const model = page.props.model;
  const initial = defaultRefusedEntries(model, model.locationId);
  expect(initial).toEqual({ remaining: { qty: returnable, binId: "bin", damaged: false } });
  expect(refusedReturnOverage(model, { remaining: { ...initial.remaining, qty: returnable + 0.01 } })).toContain(`0 to ${returnable}`);
  const fields = renderToStaticMarkup(createElement(RefusedReturnFormView, { model }));
  expect(fields).toContain(`max="${returnable}"`);
  expect(fields).toContain(`value="${returnable}"`);
});

it("refuses returning a credit memo", async () => {
  query.mockImplementation(async name => name === "get_invoice" ? { invoice: { ...invoice, kind: "credit_memo" }, lines: [] } : []);
  await expect(ReturnPage({ params, searchParams: Promise.resolve({}) })).rejects.toThrow("/invoices/invoice");
});

it("keeps explicit shipped movement IDs, and omits sources only for legacy invoices", () => {
  const rows = [{ id: "line", kind: "sku" as const, skuId: "sku", label: "Actual line", qty: 2 }];
  const sources = [{ id: "movement", sku_id: "sku", qty: -2, returnable: 2, package_type: "can" as const, lot_id: null, location_id: "wh", lots: null, bins: null }];
  expect(buildReturnLines(rows, { line: "0.5" }, sources, { movement: "0.5" }, "bin", "shipment")).toEqual([
    { invoiceLineId: "line", qty: 0.5, sources: [{ movementId: "movement", binId: "bin", qty: 0.5 }] },
  ]);
  expect(buildReturnLines(rows, { line: "1" }, [], {}, "", null)).toEqual([{ invoiceLineId: "line", qty: 1 }]);
  expect(buildReturnLines(rows, { line: "1" }, [], {}, "", "shipment")[0].sources).toEqual([]);
  expect(buildReturnLines(rows, { line: "0" }, sources, {}, "bin", "shipment")).toEqual([]);
  expect(buildReturnLines(rows, {}, sources, {}, "bin", "shipment")).toEqual([]);
  const depositRow = { id: "deposit", kind: "keg_deposit" as const, skuId: null, label: "Keg deposit · ½ bbl", qty: 2 };
  expect(buildReturnLines([...rows, depositRow], { line: "0.5", deposit: "1" }, sources, { movement: "0.5" }, "bin", "shipment")).toEqual([
    { invoiceLineId: "line", qty: 0.5, sources: [{ movementId: "movement", binId: "bin", qty: 0.5 }] },
    { invoiceLineId: "deposit", qty: 1 },
  ]);
});

it("takes the whole line from its only shipped source, and only what was entered from several (#2463)", () => {
  const rows = [{ id: "line", kind: "sku" as const, skuId: "sku", label: "Actual line", qty: 3 }];
  const source = (id: string, qty: number) => ({ id, sku_id: "sku", qty: -qty, returnable: qty, package_type: "keg" as const, lot_id: null, location_id: "wh", lots: null, bins: null });
  const sent = (sources: ReturnType<typeof source>[], typed: Record<string, string>) => buildReturnLines(rows, { line: "1.5" }, sources, typed, "bin", "shipment")[0].sources;
  expect(sent([source("only", 3)], {})).toEqual([{ movementId: "only", binId: "bin", qty: 1.5 }]);
  const split = [source("a", 2), source("b", 1)];
  expect(sent(split, {})).toEqual([]);
  expect(sent(split, { a: "1.5", b: "0" })).toEqual([{ movementId: "a", binId: "bin", qty: 1.5 }]);
  // A negative entry stays in, so the form adds up what the person sees.
  expect(sent(split, { a: "-1", b: "1.5" })).toEqual([{ movementId: "a", binId: "bin", qty: -1 }, { movementId: "b", binId: "bin", qty: 1.5 }]);
});

it("rounds credits at captured line prices and does not preselect a live reason", () => {
  const snapshot = { invoice: { invoice_no: 35 }, locations: [], lines: [{ id: "line", qty_shipped: 2, qty_returning: 0.5, unit_price_cents: 101, skus: null }] };
  expect(toReturnCreditViewProps({ ...snapshot, reason: "unsold" }).tape.at(-1)?.[1]).toBe("−$0.51");
  const blank = toReturnCreditViewProps({ ...snapshot, reason: "" });
  expect(blank.reason).toBe(-1); expect(blank.tape).toEqual([]);
});

it("round-trips every return reason through its chip index", () => {
  const snapshot = { invoice: { invoice_no: 35 }, locations: [], lines: [{ id: "line", qty_shipped: 2, qty_returning: 0.5, unit_price_cents: 101, skus: null }] };
  // credit-memo-form turns the chip index straight back into RETURN_REASONS[i].id,
  // so the selected reason must round-trip through the index for every value.
  // (order-sheets-view.test.ts owns the label wording.)
  expect(toReturnCreditViewProps({ ...snapshot, reason: "damaged" }).reason).toBe(0);
  expect(toReturnCreditViewProps({ ...snapshot, reason: "wrong_item" }).reason).toBe(1);
  expect(toReturnCreditViewProps({ ...snapshot, reason: "unsold" }).reason).toBe(2);
});

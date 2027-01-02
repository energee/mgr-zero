import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReturnCreditView, ReturnSourcesView } from "@/components/mgr/views/return-credit";
const { query, permission } = vi.hoisted(() => ({ query: vi.fn(), permission: vi.fn() }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery", roles: ["admin"] }) }));
vi.mock("@/lib/mgr/page-query", () => ({ requirePagePermission: permission, runPageQuery: async (...call: [string, unknown, unknown]) => {
  const data = await query(...call);
  // Every other list these pages read is a plain array; a customer with no kegs is an empty `rows`.
  return call[0] === "get_customer_keg_balance" && Array.isArray(data) ? { rows: data } : data;
} }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, succeeded: null, error: null, run: async () => {} }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), redirect: (href: string) => { throw new Error(href); }, notFound: () => { throw new Error("not found"); } }));
import ReturnPage from "@/app/(app)/invoices/[id]/return/page";
import RefusedReturnPage from "@/app/(app)/work/deliveries/[id]/return/page";
import { defaultRefusedEntries, RefusedReturnFormView, refusedReturnOverage } from "@/components/mgr/views/refused-return";
import { CreditMemoForm, buildReturnLines } from "@/app/(app)/invoices/[id]/credit-memo-form";
import { returnCreditReason, returnQuantities, returnQuantityError, toReturnCreditViewProps } from "@/lib/mgr/return-credit-view";

const params = Promise.resolve({ id: "invoice" });
const invoice = { id: "invoice", invoice_no: 35, kind: "invoice", shipment_id: "shipment", shipments: { deliveries: [{ id: "actual-stop" }] } };
const line = { id: "line", kind: "sku", sku_id: "sku", keg_size: null, qty: 2, qty_returnable: 0.5, qty_creditable: 1.5, unit_price_cents: 101, description: "Actual line", skus: null };
const deposit = { ...line, id: "deposit", kind: "keg_deposit", sku_id: null, keg_pool_id: "fleet", keg_size: "half_bbl", qty_returnable: 1, qty_creditable: 1, unit_price_cents: 3000, description: "Keg deposit" };
beforeEach(() => {
  query.mockReset(); permission.mockReset();
  query.mockImplementation(async name => name === "get_invoice" ? { invoice, lines: [line, deposit, { ...line, id: "adjustment", kind: "adjustment", sku_id: null }] } : []);
});

it.each([undefined, "stop"])("validates each split keg source before ordinary/refused credit (%s)", refusedDeliveryId => {
  const sources = ["a", "b"].map(id => ({ id, qty: -1, qty_returnable: 1, package_type: "keg" as const, lots: null, bins: { name: id } }));
  const model = toReturnCreditViewProps({
    invoice, locations: [], refusedDeliveryId,
    lines: [{ id: "beer", kind: "sku", isKeg: true, sources, qty_shipped: 2, qty_returning: 1, unit_price_cents: 100, skus: { name: "Keg" } }],
  });
  const returning = [{ invoiceLineId: "beer", qty: 1, sources: sources.map(source => ({ movementId: source.id, qty: 0.5 })) }];
  expect(returnCreditReason({ lines: model.lines, quantities: { beer: "1" }, returning, reason: "unsold", locationId: "wh", binMissing: false }))
    .toContain("valid shipped source quantities for Keg");
  const markup = renderToStaticMarkup(createElement(ReturnSourcesView, {
    groups: [{ key: "beer", name: "Keg", sources: model.lines[0].sources! }], quantities: { a: "0.5", b: "0.5" },
  }));
  expect(markup.match(/Enter a whole number of kegs from 0 to 1\./g)).toHaveLength(2);
  expect(markup).toContain('aria-invalid="true"');
});

it("accepts fractional source remainders even when their combined keg balance is whole", () => {
  const sources = [
    { id: "a", qty: -2, qty_returnable: 1.5, package_type: "keg" as const, lots: null, bins: null },
    { id: "b", qty: -0.5, qty_returnable: 0.5, package_type: "keg" as const, lots: null, bins: null },
  ];
  const model = toReturnCreditViewProps({
    invoice, locations: [],
    lines: [{ id: "beer", kind: "sku", isKeg: true, sources, qty_shipped: 2.5, qty_returnable: 2, qty_returning: 0.5, unit_price_cents: 100, skus: { name: "Legacy keg" } }],
  });
  expect(returnQuantityError("0.5", model.lines[0])).toBeUndefined();
  expect(returnCreditReason({
    lines: model.lines, quantities: { beer: "0.5" }, returning: [{ invoiceLineId: "beer", qty: 0.5, sources: [{ movementId: "a", qty: 0.5 }] }],
    reason: "unsold", locationId: "wh", binMissing: false,
  })).toBeNull();
  const markup = renderToStaticMarkup(createElement(ReturnSourcesView, { groups: [{ key: "beer", name: "Legacy keg", sources: model.lines[0].sources! }], quantities: { a: "2" } }));
  expect(markup).toContain("Enter a quantity from 0 to 1.5, with at most two decimal places.");
});

it.each(["keg", "can"] as const)("uses actual SKU package type for shipmentless %s invoices", async packageType => {
  query.mockImplementation(async name => name === "get_invoice"
    ? { invoice: { ...invoice, shipment_id: null, shipments: null }, lines: [{ ...line, qty_returnable: 2, skus: { name: "Older beer", formats: { package_type: packageType } } }] }
    : []);
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(page.props.lines[0]).toMatchObject({ isKeg: packageType === "keg" });
});

it.each([null, { pool_id: "fleet", keg_size: "half_bbl", order_line_id: "order-line" }])(
  "requires whole keg beer returns independently of a shell pool (%j)", async shell => {
    query.mockImplementation(async name => {
      if (name === "get_invoice") return { invoice, lines: [{ ...line, qty_returnable: 2, qty_creditable: 2 }] };
      if (name === "get_invoice_return_sources") return [{ sku_id: "sku", package_type: "keg", shell }];
      return [];
    });
    const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
    const beer = page.props.lines[0];
    expect(beer).toMatchObject({ kind: "sku", isKeg: true });
    const model = toReturnCreditViewProps({
      invoice, locations: [], reason: "",
      lines: [{ id: beer.id, kind: beer.kind, isKeg: beer.kind === "sku" && beer.isKeg, qty_shipped: beer.qty, qty_returnable: beer.qtyReturnable, qty_returning: 0.5, unit_price_cents: beer.unitPriceCents, skus: { name: beer.label } }],
    });
    expect(returnQuantityError("0.5", model.lines[0])).toBe("Enter a whole number of kegs from 0 to 2.");
    expect(returnCreditReason({ lines: model.lines, quantities: { line: "1" }, reason: "", locationId: "", binMissing: false }))
      .toBe("Still needed: a reason and a return location.");
    const markup = renderToStaticMarkup(createElement(ReturnCreditView, { model }));
    expect(markup).toContain("Enter a whole number of kegs from 0 to 2.");
    expect(markup).toContain("Return to");
    expect(markup).not.toContain("Check in empty kegs with this refund");
    const idle = { ...model, returningBeer: false };
    expect(renderToStaticMarkup(createElement(ReturnCreditView, { model: idle }))).not.toContain("Check in empty kegs with this refund");
  },
);

it.each([
  { isKeg: true, remaining: 1.5, qty: "1.5" },
  { isKeg: true, remaining: 0.5, qty: "0.5" },
  { isKeg: false, remaining: 2, qty: "0.5" },
])("preserves legacy fractional kegs and fractional cases ($remaining, $isKeg)", ({ isKeg, remaining, qty }) => {
  const model = toReturnCreditViewProps({
    invoice, locations: [],
    lines: [{ id: "beer", kind: "sku", isKeg, qty_shipped: 2, qty_returnable: remaining, qty_returning: Number(qty), unit_price_cents: 101, skus: { name: "Beer" } }],
  });
  expect(model.lines[0].step).toBe("0.01");
  expect(returnQuantityError(qty, model.lines[0])).toBeUndefined();
});

it("offers empty-keg check-in for deposit refunds only", () => {
  const model = toReturnCreditViewProps({
    invoice, locations: [],
    lines: [{ id: "deposit", kind: "keg_deposit", qty_shipped: 2, qty_returning: 1, unit_price_cents: 3000, skus: { name: "Deposit" } }],
  });
  expect(renderToStaticMarkup(createElement(ReturnCreditView, { model }))).toContain("Check in empty kegs with this refund");
  expect(returnCreditReason({ lines: model.lines, quantities: { deposit: "1" }, reason: "", locationId: "", binMissing: true })).toBeNull();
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

it("says on each deposit line what the customer holds of its own pool and size (#2750)", async () => {
  const other = { ...deposit, id: "other", keg_size: "sixth_bbl" };
  query.mockImplementation(async name => {
    if (name === "get_invoice") return { invoice: { ...invoice, customer_id: "bar" }, lines: [line, deposit, other] };
    if (name === "get_customer_keg_balance") return [
      { pool_id: "other", keg_size: "half_bbl", kegs_out: 9, kegs_on_deposit: 9 }, { pool_id: "fleet", keg_size: "half_bbl", kegs_out: 1, kegs_on_deposit: 2 },
    ];
    return [];
  });
  const page = await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(query).toHaveBeenCalledWith("get_customer_keg_balance", { customerId: "bar" }, expect.anything());
  const html = renderToStaticMarkup(page);
  expect(html).toContain("deposit on 2 kegs · 1 remaining to refund · 1 out · 2 on deposit");
  expect(html).toContain("deposit on 2 kegs · 1 remaining to refund · 0 out<");
});

it("does not read keg balances for an invoice with no deposit", async () => {
  query.mockImplementation(async name => name === "get_invoice" ? { invoice, lines: [line] } : []);
  await ReturnPage({ params, searchParams: Promise.resolve({}) });
  expect(query.mock.calls.map(([name]) => name)).not.toContain("get_customer_keg_balance");
});

it("offers to check in empties only up to the kegs the customer has out, across lines that share a pool and size (#2750)", () => {
  const depositLine = (id: string, qty_returning: number, out = 2) => ({ id, kind: "keg_deposit" as const, qty_shipped: 2, qty_returning, unit_price_cents: 3000, skus: null, kegs: { poolSize: "fleet half_bbl", out, onDeposit: 4 } });
  const model = (...entered: number[]) => toReturnCreditViewProps({ invoice: { invoice_no: 35 }, locations: [], reason: "", lines: entered.map((qty, index) => depositLine(`d${index}`, qty)) });
  expect(model(2)).toMatchObject({ offerCheckIn: true, checkInNote: undefined });
  expect(model(1, 1).offerCheckIn).toBe(true);
  // Beer returned after its keg was recorded lost leaves the customer below zero.
  const below = toReturnCreditViewProps({ invoice: { invoice_no: 35 }, locations: [], reason: "", lines: [depositLine("d", 0, -1)] });
  expect(below).toMatchObject({ offerCheckIn: true, checkInNote: undefined });
  const tooMany = model(2, 1);
  expect(tooMany.offerCheckIn).toBe(false);
  expect(renderToStaticMarkup(createElement(ReturnCreditView, { model: tooMany }))).toContain("You entered more kegs than this customer has out, so this saves the refund only.");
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
    { id: "line", kind: "sku", skuId: "sku", isKeg: false, label: "Actual line", qty: 2, qtyReturnable: 0.5, qtyRefused: 1, unitPriceCents: 101 },
    { id: "deposit", kind: "keg_deposit", skuId: null, label: "Keg deposit · ½ bbl", qty: 2, qtyReturnable: 1, unitPriceCents: 3000, kegs: { poolSize: "fleet half_bbl", out: 0, onDeposit: 0 } },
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
    if (name === "get_invoice_return_sources") return [{ id: "remaining", sku_id: "sku", qty: -2, qty_returnable: returnable, package_type: "can", location_id: "wh", lots: { code: "B" }, bins: { name: "Cold" } }];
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
  const sources = [{ id: "movement", sku_id: "sku", qty: -2, qty_returnable: 2, package_type: "can" as const, lot_id: null, location_id: "wh", lots: null, bins: null }];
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
  const source = (id: string, qty: number) => ({ id, sku_id: "sku", qty: -qty, qty_returnable: qty, package_type: "keg" as const, lot_id: null, location_id: "wh", lots: null, bins: null });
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

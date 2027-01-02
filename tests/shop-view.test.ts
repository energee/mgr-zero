// tests/shop-view.test.ts — Shop and Review order adapters plus HTML.
// Views own no sample data.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewOrderFooter, ReviewOrderView } from "../components/mgr/views/review-order";
import { ShopView } from "../components/mgr/views/shop";
import { BrandHeading } from "../components/mgr/views/brand-heading";
import { ridgelineQuote, ridgelineReviewModel, ridgelineShop } from "./fixtures/portal";
import { toQuotedReviewOrderViewProps } from "../lib/mgr/review-order-view";
import { effectiveRequestedDate, fillPallet, fitSuggestions, orderRequestedDate, shipGroups, toShopViewProps, type ShopCatalogItem, type ShopViewModel } from "../lib/mgr/shop-view";
import { addReorder } from "../lib/portal-cart";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

describe("Shop view", () => {
  it("maps portal_catalog grouped by product with cart qty", () => {
    const model = toShopViewProps(ridgelineShop);
    expect(model.groups.map((g) => g.product)).toEqual(["Hazy IPA", "Pils", "Stout"]);
    expect(model.groups[0]?.items.map((i) => [i.name, i.price, i.qty])).toEqual([
      ["½ bbl keg", "$150.00", 4],
      ["case · 24×16 oz", "$42.00", 0],
    ]);
    expect(model.groups[1]?.items.map((i) => [i.name, i.price, i.qty])).toEqual([
      ["case · 24×16 oz", "$38.00", 6],
      ["12 oz bottle", "$18.00", 0],
    ]);
    expect(model.groups[2]?.items[0]).toMatchObject({ name: "⅙ bbl keg", price: "$62.00", qty: 0 });
    expect(model.source).toBe("Warehouse");
    expect(model.shipToLine).toBe("Main · Sep 9, 2026");
    expect(toShopViewProps({ ...ridgelineShop, requestedDate: "" }).shipToLine).toBe("Main · as soon as possible");
    expect(model.subtotal).toBe("$828.00");
    expect(model.chargesLine).toBe("Keg deposits & fees added at review");
  });

  it("renders Review order and Hazy IPA from the adapter, with no Coming up link", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    expect(html).toMatch(/Hazy IPA/);
    expect(html).toMatch(/>Review order</);
    expect(html).not.toMatch(/Coming up/);
    expect(html).toMatch(/½ bbl keg/);
    expect(html).toMatch(/Ships from/);
    expect(html).toMatch(/Main · Sep 9, 2026/);
    expect(html).not.toMatch(/Wed 9\/9/);
    expect(html).not.toMatch(/→/);
  });

  // The order summary is drawn once and shown two ways: a sticky panel beside
  // the catalog from md up, and on a phone a bar pinned to the foot of the
  // scroll (above the tab bar) whose tap opens the same summary in a sheet.
  it("draws the summary as a desk panel with Save draft and Review, and a phone bar that announces the total", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    const panel = html.match(/<aside aria-label="Your order" class="([^"]*)"/)?.[1].split(" ");
    expect(panel).toEqual(expect.arrayContaining(["hidden", "md:block", "md:sticky"]));
    expect(html).toMatch(/<aside[^>]*>(?:(?!<\/aside>).)*>Review order<(?:(?!<\/aside>).)*>Save draft<\/button>/);
    expect(html).toMatch(/<section aria-label="Order summary" class="sticky [^"]*md:hidden/);
    expect(html).toMatch(/aria-live="polite"[^>]*>10 items · \$828\.00</);
    // One subtotal line and one charges line; the long notice is gone.
    expect(html.match(/Items subtotal/g)).toHaveLength(1);
    expect(html).toMatch(/Keg deposits &amp; fees added at review/);
    expect(html).not.toMatch(/Current catalog subtotal/);
  });

  it("keeps Review order focusable while its prices load, so closing Review returns there (#2726)", () => {
    const buttons = (props: object) => htmlOf(createElement(ShopView, { model: toShopViewProps(ridgelineShop), locked: true, disabled: true, ...props }))
      .match(/<button[^>]*>(?:Preparing review…|Review order)/g)!;
    // The desk panel's button and the phone bar's.
    const loading = buttons({ preparing: true });
    expect(loading).toHaveLength(2);
    for (const button of loading) { expect(button).toContain('aria-disabled="true"'); expect(button).not.toContain(" disabled="); }
    // Any other reason really disables them.
    for (const button of buttons({})) { expect(button).toContain(" disabled="); expect(button).not.toContain("aria-disabled="); }
  });
  it("keeps the empty phone bar with quiet guidance and a disabled review action", () => {
    const empty = { ...ridgelineShop, catalog: ridgelineShop.catalog.map((i) => ({ ...i, qty: 0 })) };
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps(empty) }));
    expect(html).toMatch(/aria-label="Order summary"/);
    expect(html).toMatch(/Your cart is empty/);
    expect(html).toMatch(/disabled=""[^>]*>Review order/);
    expect(html).toMatch(/aria-label="Your order"/);
  });

  it("controlled quantities use the same brand and package controls", () => {
    const html = htmlOf(createElement(ShopView, {
      model: toShopViewProps(ridgelineShop),
      quantities: { [ridgelineShop.catalog[0].skuId]: "7" },
    }));
    expect(html).toMatch(/value="7"/);
    expect(html).toMatch(/½ bbl keg/);
    expect(html).toMatch(/Hazy IPA/);
    expect(html).toMatch(/\$828\.00/);
  });

  it("names each quantity and its steppers by brand and package, as the summary does", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    expect(html).toContain('aria-label="Hazy IPA ½ bbl keg"');
    expect(html).toContain('aria-label="Decrease Hazy IPA ½ bbl keg"');
    expect(html).toContain('aria-label="Increase Pils case · 24×16 oz"');
    // Review tells two packages of one brand apart.
    expect(toQuotedReviewOrderViewProps(ridgelineQuote, {}, ridgelineShop.catalog).lines.map((l) => l.qtyLabel)).toEqual(["Hazy IPA · ½ bbl keg quantity", "Pils · case · 24×16 oz quantity"]);
  });

  it("null footer omits Review and ship-to", () => {
    const html = htmlOf(createElement(ShopView, {
      model: toShopViewProps(ridgelineShop),
      footer: null,
    }));
    expect(html).toMatch(/½ bbl keg/);
    expect(html).not.toMatch(/Review order/);
    expect(html).not.toMatch(/Ships from/);
  });
});

describe("Review order view", () => {
  it("shows the cart's pallet fit", () => {
    const expected = [["½ bbl kegs", "4 of 8"], ["Cases of 24 cans", "6 of 10"]];
    expect(ridgelineReviewModel.palletFit?.map((g) => [g.label, g.text])).toEqual(expected);
    const html = htmlOf(createElement(ReviewOrderView, { model: ridgelineReviewModel }));
    expect(html).toMatch(/Layers/);
    expect(html).toMatch(/Cases of 24 cans/);
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Loading guide · optional/);
    expect(html.indexOf("Tax pending")).toBeLessThan(html.indexOf("Loading guide"));
  });

  it("renders Hazy IPA from the adapter, and its footer says Place order with a borderless Back to edit", () => {
    const html = htmlOf(createElement(ReviewOrderView, { model: ridgelineReviewModel }));
    expect(html).toMatch(/Hazy IPA/);
    const footer = htmlOf(createElement(ReviewOrderFooter, { label: ridgelineReviewModel.placeVerb }));
    expect(footer).toMatch(/Place order · \$948\.00 before tax/);
    expect(footer).toMatch(/data-variant="ghost"[^>]*>Back to edit</);
    expect(footer).not.toMatch(/data-variant="outline"/);
    expect(html).toMatch(/Hazy IPA deposit/);
    expect(html).not.toMatch(/>Keg deposit</);
    expect(html).toMatch(/Tax pending/);
    expect(html).toContain("Before tax");
    expect(html).toContain("Edit delivery");
    expect(html).not.toContain("Change delivery details");
    expect(html).toMatch(/Sep 9, 2026/);
    expect(html).not.toMatch(/2026-09-09/);
    expect(html).not.toMatch(/Wed 9\/9/);
    expect(html).not.toMatch(/→/);
  });
});

it("lists each quoted deposit once so its rows add up to Before tax", () => {
  const quote = {
    ...ridgelineQuote,
    deposits: [
      ...ridgelineQuote.deposits,
      { name: "Owned sixtels", kegSize: "sixth_bbl", qty: 2, unitPriceCents: 2000, amountCents: 4000 },
    ],
    depositCents: 16000,
    amountBeforeTaxCents: 98800,
  };
  const model = toQuotedReviewOrderViewProps(quote, {});
  const html = htmlOf(createElement(ReviewOrderView, { model }));
  expect(html.match(/Hazy IPA deposit/g)).toHaveLength(1);
  expect(html.match(/Owned sixtels deposit/g)).toHaveLength(1);
  expect(html).not.toContain(">Keg deposit<");
  expect(model.deposits.map(row => [row.detail, row.amount])).toEqual([
    ["Quantity 4 at $30.00", "$120.00"],
    ["Quantity 2 at $20.00", "$40.00"],
  ]);
  expect(model.amountBeforeTax).toBe("$988.00");
});

it("combines a shared pool across keg sizes by name and quoted price, like the placed order", () => {
  const model = toQuotedReviewOrderViewProps({
    ...ridgelineQuote,
    deposits: [
      { name: "Owned kegs", kegSize: "half_bbl", qty: 1, unitPriceCents: 3000, amountCents: 3000 },
      { name: "Owned kegs", kegSize: "sixth_bbl", qty: 1, unitPriceCents: 3000, amountCents: 3000 },
      { name: "Owned kegs", kegSize: "sixth_bbl", qty: 2, unitPriceCents: 2500, amountCents: 5000 },
    ],
    depositCents: 11000,
    amountBeforeTaxCents: 93800,
  }, {});
  expect(model.deposits.map(({ name, detail, amount }) => ({ name, detail, amount }))).toEqual([
    { name: "Owned kegs deposit", detail: "Quantity 2 at $30.00", amount: "$60.00" },
    { name: "Owned kegs deposit", detail: "Quantity 2 at $25.00", amount: "$50.00" },
  ]);
  const html = htmlOf(createElement(ReviewOrderView, { model }));
  expect(html.match(/Owned kegs deposit/g)).toHaveLength(2);
  expect(html).toContain("$938.00");
});

it("shows no deposit row for a quote without deposits, and keeps a quoted zero-price deposit", () => {
  const noDeposit = toQuotedReviewOrderViewProps({ ...ridgelineQuote, deposits: [], depositCents: 0, amountBeforeTaxCents: 82800 }, {});
  const html = htmlOf(createElement(ReviewOrderView, { model: noDeposit }));
  expect(html).not.toContain("deposit");
  expect(html).toContain("$828.00");
  const zeroDeposit = toQuotedReviewOrderViewProps({
    ...ridgelineQuote,
    deposits: [{ ...ridgelineQuote.deposits[0], unitPriceCents: 0, amountCents: 0 }],
    depositCents: 0, amountBeforeTaxCents: 82800,
  }, {});
  const zeroHtml = htmlOf(createElement(ReviewOrderView, { model: zeroDeposit }));
  expect(zeroHtml.match(/Hazy IPA deposit/g)).toHaveLength(1);
  expect(zeroHtml).toContain("Quantity 4 at $0.00 · $0.00");
  expect(zeroHtml).not.toContain(">Keg deposit<");
});

describe("live Shop", () => {
  it("the live Shop delegates to Cart which mounts both shared views", () => {
    const src = readFileSync("app/(portal)/portal/page.tsx", "utf8");
    expect(src).toMatch(/<Cart\b/);
    const cart = readFileSync("app/(portal)/portal/cart.tsx", "utf8");
    expect(cart).toMatch(/<ShopView\b/);
    expect(cart).toMatch(/<ReviewOrderView\b/);
    expect(src).not.toMatch(/from "@\/components\/mgr\/e"/);
  });
});

it("review preserves quoted amounts and identities without inventing missing tax", () => {
  const quote = {
    ...ridgelineQuote, taxStatus: "calculated" as const, subtotalCents: 123, depositCents: 456, amountBeforeTaxCents: 579,
    deposits: [{ name: "Quoted pool", kegSize: "half_bbl", qty: 1, unitPriceCents: 456, amountCents: 456 }],
  };
  const model = toQuotedReviewOrderViewProps(quote, {});
  expect(model.subtotal).toBe("$1.23");
  expect(model.deposits).toEqual([{ key: "0", name: "Quoted pool deposit", detail: "Quantity 1 at $4.56", amount: "$4.56" }]);
  expect(model.tax).toBe("Tax pending");
  expect(model.estimatedTotal).toBeUndefined();
  expect(model.placeVerb).toBe("Place order · $5.79 before tax");
  expect(model.amountBeforeTax).toBe("$5.79");
  expect(model.info).toContain("Tax and the final payable total");
  expect(model.lines[0].key).toBe(quote.lines[0].skuId);
  // The same words as the order summary when no date was asked for.
  expect(model.requestedDate).toBe("as soon as possible");
});

it("review lists the quoted one-way keg fee, and omits the row when there is none", () => {
  const quote = { ...ridgelineQuote, oneWayFeeCents: 3000,
    oneWayFees: [{ name: "Export Pils · one-way sixtel", qty: 3, unitPriceCents: 1000, amountCents: 3000 }] };
  const model = toQuotedReviewOrderViewProps(quote, {});
  expect(model.oneWayFees).toEqual([{ key: "0", name: "One-way keg fee", detail: "Export Pils · one-way sixtel · quantity 3 at $10.00", amount: "$30.00" }]);
  const html = renderToStaticMarkup(createElement(ReviewOrderView, { model }));
  expect(html).toContain("One-way keg fee");
  expect(toQuotedReviewOrderViewProps(ridgelineQuote, {}).oneWayFees).toEqual([]);
});

it("tells the buyer the amounts and the requested date are not final", () => {
  // A portal request is not an order: the brewery confirms both the money and
  // the date. Dropping either half of this leaves the buyer reading the
  // subtotal as a quote and the requested date as a commitment.
  const info = toShopViewProps(ridgelineShop).depositInfo;
  expect(info).toContain("Before tax.");
  expect(info).toContain("The brewery confirms the final amount and delivery date.");
});

describe("Shop offers (portal releases)", () => {
  const release = (releaseId: string, shipsFrom: string, ordersCloseOn: string | null = null, badge = "in") => ({ releaseId, shipsFrom, ordersCloseOn, badge });
  const both: ShopCatalogItem = { skuId: "s1", name: "Stout · ⅙ bbl keg", product: "Stout", unitPriceCents: 6200, badge: "in", releases: [release("r1", "2026-12-04", "2026-11-27")], qty: 0 };
  const releaseOnly: ShopCatalogItem = { skuId: "s2", name: "Saison · case", product: "Saison", unitPriceCents: 4000, badge: null, releases: [release("r2", "2026-12-11", null, "low")], qty: 0 };
  const base = { ...ridgelineShop, requestedDate: "", catalog: [both, releaseOnly] };

  it("offers stock and each release on one row, stock first", () => {
    const [stout, saison] = toShopViewProps(base).groups.map((g) => g.items[0]);
    expect(stout.offers).toEqual([{ value: "", label: "From stock" }, { value: "r1", label: "From Dec 4, 2026 · order by Nov 27, 2026" }]);
    expect(stout.offer).toBe("");
    expect(saison.offers).toEqual([{ value: "r2", label: "From Dec 11, 2026 · few left" }]);
    expect(saison.offer).toBe("r2");
  });

  it("floors the requested date at the latest ships-from among release lines, and says so", () => {
    const mixed = [{ ...both, qty: 2, offer: "r1" }, { ...releaseOnly, qty: 3 }, { ...ridgelineShop.catalog[0], qty: 1 }];
    expect(effectiveRequestedDate("", mixed)).toBe("2026-12-11");
    expect(effectiveRequestedDate("2026-12-20", mixed)).toBe("2026-12-20");
    expect(effectiveRequestedDate("2026-12-01", mixed)).toBe("2026-12-11");
    // Stock lines and zero quantities set no floor.
    expect(effectiveRequestedDate("", [{ ...both, qty: 2 }, { ...releaseOnly, qty: 0 }])).toBe("");
    const model = toShopViewProps({ ...base, catalog: mixed });
    expect(model.shipsFromNote).toBe("This order ships from Dec 11, 2026.");
    expect(toShopViewProps(base).shipsFromNote).toBeUndefined();
  });

  it("draws the offer picker only for a row with more than one offer", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...base, catalog: [{ ...both, qty: 2, offer: "r1" }, releaseOnly] }) }));
    // Stout has stock and a release: an inline picker beside the price, named for a screen reader, not a full-width field.
    expect(html).toMatch(/aria-label="⅙ bbl keg · order from"/);
    expect(html).not.toMatch(/<label[^>]*>⅙ bbl keg · order from/);
    expect(html).toMatch(/From Dec 4, 2026 · order by Nov 27, 2026/);
    // Saison has one offer: it reads on its own line under the price, in full, with no picker.
    expect(html).toMatch(/\$40\.00<[\s\S]*<p[^>]*>From Dec 11, 2026 · few left<\/p>/);
    expect(html).not.toMatch(/case · order from/);
    expect(html).toMatch(/This order ships from Dec 4, 2026/);
  });
});

describe("Shop order summary", () => {
  const release = { releaseId: "r1", shipsFrom: "2026-12-04", ordersCloseOn: null, badge: "in" };
  const stout: ShopCatalogItem = { skuId: "s1", name: "Stout · ⅙ bbl keg", product: "Stout", unitPriceCents: 6200, badge: "in", releases: [release], qty: 0,
    packageType: "keg", kegSize: "sixth_bbl", unitsPerCase: null, palletFit: 20 };
  const pils: ShopCatalogItem = { skuId: "s2", name: "Pils · ⅙ bbl keg", product: "Pils", unitPriceCents: 6000, badge: "in", qty: 0,
    packageType: "keg", kegSize: "sixth_bbl", unitsPerCase: null, palletFit: 20 };
  const bottle: ShopCatalogItem = { skuId: "s3", name: "Pils · 12 oz bottle", product: "Pils", unitPriceCents: 1800, badge: "in", qty: 0 };

  it("lists only lines in the cart, each with its amount and the release it ships from", () => {
    const summary = toShopViewProps({ ...ridgelineShop, catalog: [{ ...stout, qty: 2, offer: "r1" }, { ...pils, qty: 16 }, bottle] }).summary;
    // By brand, as the catalog lists them; a stock release's date is said on its line.
    expect(summary.lines).toEqual([
      { key: "s2", name: "Pils · ⅙ bbl keg", brand: "Pils", pack: "⅙ bbl keg", qty: 16, each: "× $60.00", detail: "16 × $60.00", amount: "$960.00", anchor: "brand-pils" },
      { key: "s1", name: "Stout · ⅙ bbl keg", brand: "Stout", pack: "⅙ bbl keg", qty: 2, each: "× $62.00 · from the Dec 4, 2026 release", detail: "2 × $62.00 · from the Dec 4, 2026 release", amount: "$124.00", anchor: "brand-stout" },
    ]);
    expect(summary.items).toBe("18 items");
    expect(summary.shipsOn).toBe("Ships Dec 4, 2026");
  });

  it("adds pallet fit across brands of one package, and hints when a unit is nearly full", () => {
    const summary = toShopViewProps({ ...ridgelineShop, catalog: [{ ...stout, qty: 2 }, { ...pils, qty: 16 }, { ...bottle, qty: 5 }] }).summary;
    expect(summary.palletFit.map((g) => [g.label, g.text])).toEqual([["⅙ bbl kegs", "18 of 20"]]);
    expect(summary.palletHint).toBe("⅙ bbl kegs 2 short of full");
    expect(summary.shipsOn).toBeUndefined();
    expect(toShopViewProps({ ...ridgelineShop, catalog: [{ ...pils, qty: 10 }] }).summary.palletHint).toBeUndefined();
  });

  it("draws the layers block in the summary", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog: [{ ...stout, qty: 25 }] }) }));
    expect(html).toMatch(/Layers/);
    expect(html).toMatch(/⅙ bbl kegs/);
    expect(html).toMatch(/1 full \+ 5 of 20/);
  });

  it("lists a brand once in the summary, with its packages under it", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog: [{ ...pils, qty: 2 }, { ...bottle, qty: 5, formatName: "12 oz bottle" }] }) }));
    const summary = html.slice(html.indexOf("Your order"));
    expect(summary.match(/href="#brand-pils"/g)).toHaveLength(1);
    expect(summary).toMatch(/⅙ bbl keg · × \$60\.00[\s\S]*12 oz bottle · × \$18\.00/);
  });
});

describe("Shop brands", () => {
  const pack = (skuId: string, formatName: string, packageType: string, kegSize: string | null, qty = 0): ShopCatalogItem =>
    ({ skuId, name: formatName, formatName, product: "Hazy IPA", unitPriceCents: 10000, badge: "in", qty, packageType, kegSize });
  const brand = { brandId: "b1", name: "Hazy IPA", alias: null, style: "Hazy IPA", abv: 6.5, description: null, hops: null, ttbId: null, hasLabel: false };

  it("lists a brand's packages in one order: kegs largest first, then cans, then bottles", () => {
    const catalog = [pack("1", "Sixtel (one-way)", "keg", "sixth_bbl"), pack("2", "Case", "can", null), pack("3", "Sixtel", "keg", "sixth_bbl"), pack("4", "Bottle", "bottle", null), pack("5", "Half", "keg", "half_bbl")];
    expect(toShopViewProps({ ...ridgelineShop, catalog }).groups[0]?.items.map((i) => i.name)).toEqual(["Half", "Sixtel", "Sixtel (one-way)", "Case", "Bottle"]);
  });

  it("gives a brand its style and ABV line, and its amount in the order", () => {
    const catalog = [pack("1", "Half", "keg", "half_bbl", 2), pack("2", "Case", "can", null, 1)];
    expect(toShopViewProps({ ...ridgelineShop, catalog, brands: [brand] }).groups[0]).toMatchObject({ facts: "Hazy IPA · 6.5% ABV", total: "$300.00" });
    const bare = toShopViewProps({ ...ridgelineShop, catalog: [pack("1", "Half", "keg", "half_bbl")] }).groups[0]!;
    expect(bare.facts).toBeUndefined();
    expect(bare.total).toBeUndefined();
  });

  it("draws one band per brand, with no view switch, and says what a brand has in the order", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    // Hazy IPA, Pils and Stout; Festbier is on the Pre-order page.
    expect(html.match(/data-brand-heading/g)).toHaveLength(3);
    expect(html).toMatch(/In your order · \$600\.00/);
    expect(html).not.toMatch(/role="radiogroup"/);
  });
});

describe("Shop brand sheet ordering", () => {
  it("hands each brand heading that brand's package rows, so its sheet can order them", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps(ridgelineShop), brandHeading: (group, view) => createElement("div", { "data-sheet": group.product }, view.order) }));
    expect(html.match(/data-sheet/g)).toHaveLength(3);
    // Five catalog packages, each drawn on the page and again in its brand's sheet.
    expect(html.match(/<input[^>]*type="number"/g)).toHaveLength(10);
  });
});

describe("Shop Pre-order page", () => {
  const REL = "00000000-0000-4000-8000-0000000000f1";
  const batch = { releaseId: REL, shipsFrom: "2026-12-04", ordersCloseOn: "2026-11-27", badge: "low", fromBatch: true };
  const sku = (skuId: string, product: string, over: Partial<ShopCatalogItem> = {}): ShopCatalogItem =>
    ({ skuId, name: "Sixtel", formatName: "Sixtel", product, unitPriceCents: 10000, badge: "in", qty: 0, packageType: "keg", kegSize: "sixth_bbl", ...over });
  const shop = (catalog: ShopCatalogItem[], planned: { brand_name: string; planned_week: string; listed: boolean }[] = []) => toShopViewProps({ ...ridgelineShop, catalog, planned });

  it("lists a planned-batch release under Pre-order and keeps the stock offer in the catalog", () => {
    const model = shop([sku("1", "Pils", { releases: [batch] })]);
    expect(model.groups[0]?.items[0]).toMatchObject({ skuId: "1", offers: [{ value: "", label: "From stock" }], offer: "", active: true });
    expect(model.preOrder?.groups.map((g) => g.product)).toEqual(["Pils"]);
    expect(model.preOrder?.groups[0]?.items[0]).toMatchObject({ skuId: "1", offer: REL, active: false, qty: 0, offers: [{ value: REL, label: "From Dec 4, 2026 · order by Nov 27, 2026 · few left" }] });
  });

  it("puts a SKU's quantity on the row whose offer the cart chose, and totals each section apart", () => {
    const model = shop([sku("1", "Pils", { releases: [batch], qty: 3, offer: REL })]);
    expect(model.preOrder?.groups[0]).toMatchObject({ total: "$300.00", items: [{ qty: 3, active: true }] });
    expect(model.groups[0]?.items[0]).toMatchObject({ qty: 0, active: false });
    expect(model.groups[0]?.total).toBeUndefined();
  });

  it("leaves a package that is only released from a planned batch out of the catalog", () => {
    const model = shop([sku("1", "Pils", { badge: null, releases: [batch] }), sku("2", "Stout")]);
    expect(model.groups.map((g) => g.product)).toEqual(["Stout"]);
    expect(model.preOrder?.groups.map((g) => g.product)).toEqual(["Pils"]);
  });

  it("keeps both planned Pils weeks until the first opens, then shows its offer and the next week", () => {
    const weeks = [
      { brand_name: "Pils", planned_week: "2026-11-30", listed: true },
      { brand_name: "Pils", planned_week: "2026-12-14", listed: true },
    ];
    const stock = sku("1", "Pils", { releases: [{ ...batch, fromBatch: false }] });
    expect(shop([stock], weeks).preOrder?.planned.map(p => p.detail)).toEqual([
      "Planned for the week of Nov 30 · not open for pre-order yet",
      "Planned for the week of Dec 14 · not open for pre-order yet",
    ]);
    const model = shop([sku("1", "Pils", { releases: [batch] })], weeks.slice(1));
    expect(model.preOrder?.groups.map(g => g.product)).toEqual(["Pils"]);
    expect(model.preOrder?.planned.map(p => p.detail)).toEqual(["Planned for the week of Dec 14 · not open for pre-order yet"]);
  });

  it("distinguishes planned beers from beers not yet listed", () => {
    const model = shop([sku("2", "Stout")], [
      { brand_name: "Stout", planned_week: "2026-12-07", listed: true },
      { brand_name: "Saison", planned_week: "2026-12-14", listed: false },
    ]);
    expect(model.preOrder?.planned.map((p) => [p.title, p.detail])).toEqual([
      ["Stout", "Planned for the week of Dec 7 · not open for pre-order yet"],
      ["Saison", "Planned for the week of Dec 14 · not yet listed"],
    ]);
  });

  it("has no Pre-order section without a planned-batch release or a planned beer", () => {
    expect(shop([sku("2", "Stout", { releases: [{ ...batch, fromBatch: false }] })]).preOrder).toBeUndefined();
  });

  it("draws Pre-order on its own page, and keeps it off Order", () => {
    const model = shop([sku("1", "Pils", { releases: [batch] }), sku("2", "Stout")], [{ brand_name: "Saison", planned_week: "2026-12-14", listed: false }]);
    const page = htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null }));
    expect(page).toMatch(/<h1[^>]*>Pre-order<\/h1>[\s\S]*Ships Dec 4, 2026[\s\S]*Pils[\s\S]*Planned for the week of Dec 14/);
    // The heading says when the beer ships, so its rows do not repeat it; they say only that little is left.
    expect(page).not.toMatch(/From Dec 4, 2026/);
    const scarce = htmlOf(createElement(ShopView, { model: shop([sku("1", "Pils", { releases: [{ ...batch, badge: "low" }] })]), section: "pre-order", footer: null }));
    expect(scarce).toMatch(/>Few left<\/p>/);
    expect(page).not.toMatch(/Stout/);
    const order = htmlOf(createElement(ShopView, { model, footer: null }));
    expect(order).toMatch(/<h1[^>]*>Order now<\/h1>[\s\S]*Stout/);
    expect(order).not.toMatch(/From Dec 4, 2026|Planned for the week/);
  });

  it("says the cart is shared only when it is: an opened draft is its own cart", () => {
    const model = shop([sku("2", "Stout", { qty: 1 })]);
    expect(htmlOf(createElement(ShopView, { model, footer: null }))).toContain("Same cart.");
    expect(htmlOf(createElement(ShopView, { model, footer: null, sharedCart: false }))).not.toContain("Same cart.");
    expect(htmlOf(createElement(ShopView, { model, footer: null, section: "pre-order", sharedCart: false }))).not.toContain("Same cart.");
    // tests/portal-cart-retry.test.ts checks which carts the live page says it for.
  });

  it("says so when a page has nothing to list, without hiding a stock cart on Pre-order", () => {
    const stockOnly = shop([sku("2", "Stout", { qty: 1 })]);
    const preOrder = htmlOf(createElement(ShopView, { model: stockOnly, section: "pre-order" }));
    expect(preOrder).toMatch(/Nothing open for pre-order yet/);
    expect(preOrder).toContain("Same cart.");
    expect(preOrder).toContain("Stock beer · Ships now");
    expect(preOrder).toContain("1 item · $100.00");
    expect(preOrder).not.toContain("Your cart is empty");
    const plannedOnly = shop([sku("1", "Pils", { badge: null, releases: [batch] })]);
    expect(htmlOf(createElement(ShopView, { model: plannedOnly, footer: null }))).toMatch(/Nothing available to ship now/);
  });
});

describe("Shop ship dates, limits and suggestions", () => {
  const rel = (id: string, shipsFrom: string, over: Partial<NonNullable<ShopCatalogItem["releases"]>[number]> = {}) =>
    ({ releaseId: id, shipsFrom, ordersCloseOn: null, badge: "in", fromBatch: true, batchId: `batch-${shipsFrom}`, bblPerUnit: 0.5, ...over });
  const item = (skuId: string, product: string, qty: number, over: Partial<ShopCatalogItem> = {}): ShopCatalogItem =>
    ({ skuId, name: "Half", formatName: "Half", product, unitPriceCents: 10000, badge: null, qty, packageType: "keg", kegSize: "half_bbl", ...over });
  const cart = [
    item("s1", "Stock Stout", 2, { badge: "in" }),
    item("s2", "Later Lager", 1, { releases: [rel("r-late", "2026-12-16")], offer: "r-late" }),
    item("s3", "Sooner Saison", 3, { releases: [rel("r-soon", "2026-12-09")], offer: "r-soon" }),
    // A stock release ships with stock, whatever its date says.
    item("s4", "Released Rye", 1, { releases: [rel("r-stock", "2026-11-20", { fromBatch: false })], offer: "r-stock" }),
    item("s5", "Untouched", 0, { badge: "in" }),
  ];

  it("splits a cart into one order per ship date, stock first", () => {
    expect(shipGroups(cart).map((g) => [g.shipsFrom, g.items.map((i) => i.skuId)])).toEqual([
      ["", ["s1", "s4"]], ["2026-12-09", ["s3"]], ["2026-12-16", ["s2"]],
    ]);
    const model = toShopViewProps({ ...ridgelineShop, catalog: cart });
    expect(model.summary.shipments.map((s) => [s.title, s.subtotal, s.lines.length])).toEqual([
      ["Ships now", "$300.00", 2], ["Ships Dec 9, 2026", "$300.00", 1], ["Ships Dec 16, 2026", "$100.00", 1],
    ]);
    expect(model.summary.shipsOn).toBe("3 orders");
    const bar = htmlOf(createElement(ShopView, { model })).split('aria-label="Order summary"')[1].split("</section>")[0];
    expect(bar).toContain(">3 orders");
    expect(bar).not.toContain("Ships Dec 9");
    expect(model.shipsFromNote).toBe("This cart becomes 3 orders, one for each ship date.");
    // One ship date is one order, as before.
    expect(toShopViewProps({ ...ridgelineShop, catalog: [cart[2]] })).toMatchObject({ shipsFromNote: "This order ships from Dec 9, 2026.", summary: { shipsOn: "Ships Dec 9, 2026" } });
  });

  it("says in a split cart's delivery line that pre-orders keep their own dates, and keeps the date asked for stock", () => {
    const line = (catalog: ShopCatalogItem[], requestedDate: string) => toShopViewProps({ ...ridgelineShop, catalog, requestedDate }).shipToLine;
    expect(line(cart, "")).toBe("Main · as soon as possible; pre-orders on their ship dates");
    expect(line(cart, "2026-12-20")).toBe("Main · Dec 20, 2026; pre-orders on their ship dates");
    // With nothing shipping now, no order uses the buyer's date.
    expect(line([cart[1], cart[2]], "2026-12-20")).toBe("Main · each order on its ship date");
  });

  it.each([
    { volume: 2, limit: 2, fits: true },
    { volume: 2.0004, limit: 2, fits: true },
    { volume: 2.00049999, limit: 2, fits: true },
    { volume: 2.0005, limit: 2, fits: false },
    { volume: 2.0008, limit: 2, fits: false },
    { volume: 20.0005, limit: 20, fits: false },
  ])("uses the same barrel boundary for $volume bbl suggestions, reorder and warnings", ({ volume, limit, fits }) => {
    const release = rel("precision", "2026-12-09", { bblPerUnit: volume, limitLeftBbl: limit });
    const catalog = [item("precision", "Precision", 0, {
      bblPerUnit: volume, palletFit: 8, releases: [release], offer: release.releaseId,
    })];
    const suggested = fitSuggestions([{ releaseId: release.releaseId, skuId: "precision", qty: 1 }], catalog);
    expect(suggested.map(s => s.qty)).toEqual(fits ? [1] : []);
    const reordered = addReorder({ qty: {}, offers: {} }, [{ skuId: "precision", qty: 1 }], catalog);
    expect(reordered.added).toBe(fits ? 1 : 0);
    expect(reordered.unavailable).toEqual(fits ? [] : ["Half"]);
    const selected = [{ ...catalog[0], qty: 1 }];
    expect(toShopViewProps({ ...ridgelineShop, catalog: selected }).preOrder?.groups[0].overLimit).toBe(fits ? undefined : true);
  });

  it.each([
    { volume: 0.5, fits: true },
    { volume: 0.5004, fits: true },
    { volume: 0.50049999, fits: true },
    { volume: 0.5005, fits: false },
    { volume: 0.5008, fits: false },
  ])("fills one more $volume bbl package only when its excess over the half-barrel allowance fits", ({ volume, fits }) => {
    const release = rel("pallet-precision", "2026-12-09", { bblPerUnit: volume, limitLeftBbl: volume + 0.5 });
    const selected = [item("precision", "Precision", 1, {
      bblPerUnit: volume, palletFit: 8, releases: [release], offer: release.releaseId,
    })];
    expect(fillPallet(selected, release.shipsFrom)).toEqual(fits ? { precision: 2 } : {});
  });

  it("does not multiply a barrel tolerance into many tiny packages or recover any from a zero limit", () => {
    const catalog = (limitLeftBbl: number) => [item("tiny", "Tiny", 0, {
      releases: [rel("tiny-release", "2026-12-09", { bblPerUnit: 0.000003, limitLeftBbl })],
    })];
    const suggested = [{ releaseId: "tiny-release", skuId: "tiny", qty: 999 }];
    expect(fitSuggestions(suggested, catalog(0.00001))).toMatchObject([{ qty: 4 }]);
    expect(fitSuggestions(suggested, catalog(0))).toEqual([]);
    expect(fitSuggestions(suggested, catalog(-0.00001))).toEqual([]);
  });

  it("marks an exact half-thousandth barrel excess as over limit, including subtraction noise", () => {
    const catalog = [item("boundary", "Boundary", 1, {
      releases: [rel("boundary-release", "2026-12-09", { bblPerUnit: 2, limitLeftBbl: 1.9995 })],
    })];
    expect(toShopViewProps({ ...ridgelineShop, catalog }).preOrder?.groups[0].overLimit).toBe(true);
  });

  it("counts the cart against the buyer's limit on a batch, and marks a cart over it", () => {
    const saison = (qty: number) => [item("s3", "Sooner Saison", qty, { releases: [rel("r-soon", "2026-12-09", { limitLeftBbl: 1.5, limitLiftsOn: "2026-11-25" })], offer: "r-soon" })];
    const group = (qty: number) => toShopViewProps({ ...ridgelineShop, catalog: saison(qty) }).preOrder?.groups[0];
    expect(group(2)).toMatchObject({ limit: "You can order 0.5 bbl more of this batch until Nov 25" });
    expect(group(2)?.overLimit).toBeUndefined();
    expect(group(3)).toMatchObject({ limit: "You have reached your limit on this batch until Nov 25" });
    expect(group(4)).toMatchObject({ limit: "Your order is 0.5 bbl over your limit on this batch until Nov 25", overLimit: true });
    // Over the limit is an alert on the brand, where the quantity was typed.
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog: saison(4) }), section: "pre-order", footer: null }));
    expect(html).toMatch(/role="alert"[^>]*>[\s\S]*?Your order is 0\.5 bbl over your limit/);
  });

  describe("joined-order allowances (#2925)", () => {
    const earlier = "2027-01-07", later = "2027-01-28";
    const joined = { [earlier]: later };
    const catalog = (earlyLimit: number | null = null, lateLimit: number | null = 1) => [
      item("early", "Joined Saison", 3, { releases: [rel("r-early", earlier, { batchId: "joined-batch", limitLeftBbl: earlyLimit })] }),
      item("late", "Joined Saison", 1, { releases: [rel("r-late", later, { batchId: "joined-batch", limitLeftBbl: lateLimit })] }),
    ];
    const model = (items = catalog(), shipWith: Record<string, string> = {}) => toShopViewProps({ ...ridgelineShop, catalog: items, shipWith });
    const limits = (view: ShopViewModel) => view.preOrder!.groups.map((g) => [g.limit, g.overLimit]);

    it("excludes lifted lines only within the joined order and immediately follows split, rejoin and removal", () => {
      const items = catalog();
      expect(limits(model(items, joined))).toEqual([[undefined, undefined], ["You can order 0.5 bbl more of this batch", undefined]]);
      expect(limits(model(items))).toEqual([[undefined, undefined], ["Your order is 1 bbl over your limit on this batch", true]]);
      expect(limits(model(items, joined))).toEqual([[undefined, undefined], ["You can order 0.5 bbl more of this batch", undefined]]);
      expect(limits(model(items.map((i) => ({ ...i, qty: i.skuId === "early" ? 0 : i.qty })), joined)))
        .toEqual([[undefined, undefined], ["You can order 0.5 bbl more of this batch", undefined]]);
      expect(limits(model(items.map((i) => ({ ...i, qty: i.skuId === "late" ? 0 : i.qty })), joined)))
        .toEqual([[undefined, undefined], ["Your order is 0.5 bbl over your limit on this batch", true]]);
      expect(items.map((i) => i.qty)).toEqual([3, 1]);
    });

    it("does not count later orders against an earlier capped order, but counts both capped portions when joined", () => {
      expect(limits(model(catalog(1.5, 1.5)))).toEqual([
        ["You have reached your limit on this batch", undefined],
        ["Your order is 0.5 bbl over your limit on this batch", true],
      ]);
      expect(limits(model(catalog(1.5, 1.5), joined))).toEqual([
        ["Your order is 0.5 bbl over your limit on this batch", true],
        ["Your order is 0.5 bbl over your limit on this batch", true],
      ]);
      // A lifted later order must not make an earlier allowed order look over its cap.
      expect(limits(model(catalog(1.5, null)))[0]).toEqual(["You have reached your limit on this batch", undefined]);
    });

    it("keeps an emptied capped date joined, including a target that joins another date", () => {
      const items = catalog(1.5, 1.5).map((i) => ({ ...i, qty: i.skuId === "early" ? 0 : 3 }));
      expect(limits(model(items, joined))).toEqual([
        ["You have reached your limit on this batch", undefined],
        ["You have reached your limit on this batch", undefined],
      ]);
      const last = "2027-02-11";
      const chain = [...items, item("last", "Joined Saison", 1, {
        releases: [rel("r-last", last, { batchId: "joined-batch", limitLeftBbl: 1.5 })],
      })];
      expect(limits(model(chain, { ...joined, [later]: last }))).toEqual(Array(3).fill([
        "Your order is 0.5 bbl over your limit on this batch", true,
      ]));
      // Re-adding the emptied source uses the order its allowance described.
      expect(limits(model(items.map((i) => ({ ...i, qty: i.skuId === "early" ? 1 : i.qty })), joined)))
        .toEqual(Array(2).fill(["Your order is 0.5 bbl over your limit on this batch", true]));
      // A missing target or backward choice cannot join an order.
      expect(limits(model(items, { [earlier]: "2028-01-01" }))[0]).toEqual(["You can order 1.5 bbl more of this batch", undefined]);
      expect(limits(model(items, { [earlier]: "2026-12-01" }))[0]).toEqual(["You can order 1.5 bbl more of this batch", undefined]);
    });

    it("keeps automatic additions conservative so filling an earlier order cannot spoil a selected later order", () => {
      const items = catalog(1.5, 1.5).map((i) => ({
        ...i, qty: i.skuId === "early" ? 1 : 2, palletFit: 8, bblPerUnit: 0.5, packagingLb: 29.35, heightIn: 23.5,
      }));
      expect(limits(model(items))[0]).toEqual(["You can order 1 bbl more of this batch", undefined]);
      expect(fillPallet(items, earlier)).toEqual({});
      const emptyEarlier = items.map((i) => ({ ...i, qty: i.skuId === "early" ? 0 : 3 }));
      expect(fitSuggestions([{ releaseId: "r-early", skuId: "early", qty: 2 }], emptyEarlier)).toEqual([]);
      const lifted = items.map((i) => i.skuId === "early" ? {
        ...i, qty: 3, releases: i.releases!.map((r) => ({ ...r, limitLeftBbl: null })),
      } : { ...i, qty: 1 });
      expect(limits(model(lifted, joined))[1]).toEqual(["You can order 1 bbl more of this batch", undefined]);
      expect(fillPallet(lifted, later, undefined, joined)).not.toHaveProperty("late");
    });

    it("keeps batches independent and takes submitted quantities from the server's remaining allowance", () => {
      const items = [...catalog(null, 0.25), item("other", "Other Saison", 8, {
        releases: [rel("r-other", earlier, { batchId: "other-batch", limitLeftBbl: 5 })],
      })];
      expect(limits(model(items, joined))).toEqual([
        [undefined, undefined], ["You can order 1 bbl more of this batch", undefined],
        ["Your order is 0.25 bbl over your limit on this batch", true],
      ]);
      expect(limits(model(catalog(null, 0), joined))[1]).toEqual(["Your order is 0.5 bbl over your limit on this batch", true]);
    });

    it("leaves all lifted limits and scarcity badges alone", () => {
      const items = catalog(null, null).map((i) => ({ ...i, releases: i.releases!.map((r) => ({ ...r, badge: "out" })) }));
      const view = model(items, joined);
      expect(limits(view)).toEqual([[undefined, undefined], [undefined, undefined]]);
      expect(view.preOrder!.groups.map((g) => g.items[0].note)).toEqual(["Sold out", "Sold out"]);
    });

    it("rounds joined capped barrels with the existing barrel precision", () => {
      const items = catalog().map((i) => i.skuId === "late" ? {
        ...i, qty: 6, releases: i.releases!.map((r) => ({ ...r, bblPerUnit: 0.16666667 })),
      } : i);
      expect(limits(model(items, joined))[1]).toEqual(["You have reached your limit on this batch", undefined]);
    });
  });

  it("lets the buyer take every sixtel their limit holds, whose barrels are rounded (#2701)", () => {
    const sixtels = (qty: number, limitLeftBbl = 1) => item("six", "Sooner Saison", qty, { name: "Sixtel", formatName: "Sixtel", kegSize: "sixth_bbl", palletFit: 8,
      releases: [rel("r-six", "2026-12-09", { bblPerUnit: 0.16666667, limitLeftBbl, limitLiftsOn: "2026-11-25" })], offer: "r-six" });
    const limit = (qty: number) => toShopViewProps({ ...ridgelineShop, catalog: [sixtels(qty)] }).preOrder?.groups[0].limit;
    expect(limit(5)).toBe("You can order 0.17 bbl more of this batch until Nov 25");
    expect(limit(6)).toBe("You have reached your limit on this batch until Nov 25");
    expect(limit(7)).toBe("Your order is 0.17 bbl over your limit on this batch until Nov 25");
    expect(fitSuggestions([{ releaseId: "r-six", skuId: "six", qty: 9 }], [sixtels(0)])[0].qty).toBe(6);
    expect(fillPallet([sixtels(1)], "2026-12-09")).toEqual({ six: 6 });
  });

  it("lists each order with its own subtotal in the summary when the cart splits", () => {
    const html = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog: cart }) }));
    expect(html).toMatch(/Ships now<\/span><span[^>]*>\$300\.00[\s\S]*Ships Dec 9, 2026<\/span><span[^>]*>\$300\.00[\s\S]*Ships Dec 16, 2026/);
    const one = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog: [cart[0]] }) }));
    // One order still says when it ships; its subtotal is the cart's, said once below.
    expect(one).toMatch(/Ships now<\/span><\/h3>/);
  });

  it("lists pre-orders by ship date, each date heading its beers, with the buyer's limit on the batch", () => {
    const catalog = [
      item("s2", "Later Lager", 0, { releases: [rel("r-late", "2026-12-16", { ordersCloseOn: "2026-12-09" })] }),
      item("s3", "Sooner Saison", 0, { releases: [rel("r-soon", "2026-12-09", { limitLeftBbl: 1.5, limitLiftsOn: "2026-11-25" })] }),
      item("s6", "Capped Cream Ale", 0, { releases: [rel("r-cap", "2026-12-09", { limitLeftBbl: 0, limitLiftsOn: "2026-11-25" })] }),
    ];
    const model = toShopViewProps({ ...ridgelineShop, catalog, share: { pct: 18, basePct: 15, manual: false, liftDays: 14 } });
    expect(model.preOrder?.groups.map((g) => [g.product, g.ships, g.limit])).toEqual([
      ["Capped Cream Ale", "Ships Dec 9, 2026", "You have reached your limit on this batch until Nov 25"],
      ["Sooner Saison", "Ships Dec 9, 2026", "You can order 1.5 bbl more of this batch until Nov 25"],
      ["Later Lager", "Ships Dec 16, 2026 · order by Dec 9, 2026", undefined],
    ]);
    expect(model.preOrder?.note).toBe("You can order up to 18% of each new release, including +3% for buying from stock. The limit lifts 14 days before a beer ships.");
    // A typed limit earns nothing from stock, and a buyer with none gets no note.
    expect(toShopViewProps({ ...ridgelineShop, catalog, share: { pct: 25, basePct: null, manual: true, liftDays: 14 } }).preOrder?.note).toMatch(/^You can order up to 25% of each new release\. /);
    expect(toShopViewProps({ ...ridgelineShop, catalog, share: null }).preOrder?.note).toBeUndefined();
    // A share raised to the 5% minimum was not earned by buying stock.
    expect(toShopViewProps({ ...ridgelineShop, catalog, share: { pct: 5, basePct: 0.9, manual: false, liftDays: 14 } }).preOrder?.note).toMatch(/^You can order up to 5% of each new release\. /);
    const html = htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null }));
    // One heading for the two beers that ship Dec 9.
    expect(html.match(/Ships Dec 9, 2026/g)).toHaveLength(1);
    expect(html).toMatch(/Ships Dec 9, 2026[\s\S]*Capped Cream Ale[\s\S]*Sooner Saison[\s\S]*You can order 1\.5 bbl more[\s\S]*Ships Dec 16, 2026 · order by Dec 9, 2026[\s\S]*Later Lager/);
  });

  describe("a beer with two batches open (#2787)", () => {
    const half = (over = {}) => ({ palletFit: 8, palletFitMixed: 6, bblPerUnit: 0.5, packagingLb: 29.35, heightIn: 23.5, ...over });
    const feb = rel("r-feb", "2027-02-11", { ordersCloseOn: "2027-02-04", limitLeftBbl: 2, limitLiftsOn: "2027-01-28" });
    const mar = rel("r-mar", "2027-03-11", { ordersCloseOn: "2027-03-04", limitLeftBbl: 3, limitLiftsOn: "2027-02-25" });
    const catalog = (cases: number, limits = {}) => [
      item("keg", "Harbor Light", 0, half({ releases: [{ ...feb, ...limits }, { ...mar, ...limits }] })),
      item("case", "Harbor Light", cases, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, unitsPerCase: 24, palletFit: 10, bblPerUnit: 0.1, packagingLb: 0.87, heightIn: 6.1,
        releases: [{ ...mar, releaseId: "r-mar-case", bblPerUnit: 0.1, ...limits }], offer: "r-mar-case" }),
      item("other", "Autumn Ale", 0, { releases: [rel("r-other", "2027-03-11")] }),
    ];
    const groupsOf = (model: ReturnType<typeof toShopViewProps>) => model.preOrder!.groups;

    it("lists each ship date apart, with its own packages, amount and limit", () => {
      const model = toShopViewProps({ ...ridgelineShop, catalog: catalog(40) });
      expect(groupsOf(model).map((g) => [g.product, g.ships, g.items.map((i) => [i.key, i.note]), g.total, g.limit, g.overLimit])).toEqual([
        ["Harbor Light", "Ships Feb 11, 2027 · order by Feb 4, 2027", [["keg:r-feb", undefined]], undefined, "You can order 2 bbl more of this batch until Jan 28", undefined],
        ["Autumn Ale", "Ships Mar 11, 2027", [["other:r-other", undefined]], undefined, undefined, undefined],
        ["Harbor Light", "Ships Mar 11, 2027 · order by Mar 4, 2027", [["keg:r-mar", undefined], ["case:r-mar-case", undefined]], "$4,000.00", "Your order is 1 bbl over your limit on this batch until Feb 25", true],
      ]);
    });

    it("gives every date with a suggestion or room on its pallets a heading and its buttons", () => {
      const suggested = [{ releaseId: "r-feb", skuId: "keg", qty: 2 }, { releaseId: "r-mar", skuId: "keg", qty: 2 }];
      const model = toShopViewProps({ ...ridgelineShop, catalog: catalog(40, { limitLeftBbl: null }).slice(0, 2), suggested });
      expect(model.preOrder).toMatchObject({ suggested: ["2027-02-11", "2027-03-11"], fillable: ["2027-03-11"] });
      const html = htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null }));
      expect(html).toMatch(/Ships Feb 11, 2027[\s\S]*Use suggested quantities[\s\S]*Ships Mar 11, 2027[\s\S]*Use suggested quantities[\s\S]*Fill the pallet/);
    });

    it("tells the two dates apart to a screen reader, and links a line in the order to its own date", () => {
      const model = toShopViewProps({ ...ridgelineShop, catalog: catalog(40) });
      const html = htmlOf(createElement(ShopView, { model, section: "pre-order" }));
      for (const date of ["Feb 11, 2027", "Mar 11, 2027"]) expect(html.match(new RegExp(`aria-label="Harbor Light Half, ships ${date}"`, "g"))).toHaveLength(1);
      const [feb, , mar] = groupsOf(model).map((g) => g.anchor);
      expect(feb).not.toBe(mar);
      for (const anchor of [feb, mar]) expect(html.split(`id="${anchor}"`)).toHaveLength(2);
      expect(model.summary.lines[0].anchor).toBe(mar);
    });

    it("links a line in the order to the beer's heading on the page shown, whichever page it was added from", () => {
      const [keg] = catalog(0);
      const page = (offer: string, section?: "pre-order") => {
        const html = htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog: [{ ...keg, badge: "in", qty: 2, offer }] }), section }));
        const link = html.match(/href="#(brand-[^"]*)"/)![1];
        // A heading takes focus from the link that leads to it.
        expect(html).toMatch(new RegExp(`<h2 id="${link}" tabindex="-1"`, "i"));
        return link;
      };
      const [feb, mar] = keg.releases!.map((r) => r.releaseId);
      expect(page(feb)).toBe("brand-harbor-light");
      expect(page("")).toBe("brand-harbor-light");
      expect(page(mar, "pre-order")).toContain("2027-03-11");
      expect(page("", "pre-order")).toContain("2027-02-11");
    });

    it("counts a batch's earlier order against its later allowance, without counting the later order twice", () => {
      const slipped = (id: string, shipsFrom: string, bblPerUnit: number) => rel(id, shipsFrom, { batchId: "slipped", bblPerUnit, limitLeftBbl: 2, limitLiftsOn: "2027-01-28" });
      const [keg, cases] = catalog(0);
      const cart = [{ ...keg, qty: 3, releases: [slipped("r-1", "2027-02-11", 0.5)] }, { ...cases, releases: [slipped("r-2", "2027-02-18", 0.1)], offer: "r-2" }];
      const limits = (items: ShopCatalogItem[]) => groupsOf(toShopViewProps({ ...ridgelineShop, catalog: items })).map((g) => g.limit);
      expect(limits(cart)).toEqual(Array(2).fill("You can order 0.5 bbl more of this batch until Jan 28"));
      expect(fitSuggestions([{ releaseId: "r-2", skuId: "case", qty: 9 }], cart)).toMatchObject([{ qty: 5 }]);
      const both = [cart[0], { ...cart[1], qty: 4 }];
      expect(limits(both)).toEqual(["You can order 0.5 bbl more of this batch until Jan 28", "You can order 0.1 bbl more of this batch until Jan 28"]);
      expect(fillPallet(both, "2027-02-18")).toEqual({ case: 5 });
      // Beer whose own limit has lifted still counts against the other date's, whose order is placed after it.
      expect(limits([{ ...both[0], releases: [{ ...both[0].releases![0], limitLeftBbl: null, limitLiftsOn: null }] }, both[1]])).toEqual([undefined, "You can order 0.1 bbl more of this batch until Jan 28"]);
    });

    it("gives two batches that ship on one date their own limits, under one date heading", () => {
      const brew = (batchId: string, limitLeftBbl: number) => rel(`r-${batchId}`, "2027-02-11", { batchId, limitLeftBbl, limitLiftsOn: "2027-01-28" });
      const [keg] = catalog(0);
      const model = toShopViewProps({ ...ridgelineShop, catalog: [{ ...keg, qty: 1, releases: [brew("one", 2), brew("two", 1)], offer: "r-two" }] });
      expect(groupsOf(model).map((g) => g.limit)).toEqual(["You can order 2 bbl more of this batch until Jan 28", "You can order 0.5 bbl more of this batch until Jan 28"]);
      expect(htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null })).match(/Ships Feb 11, 2027/g)).toHaveLength(1);
    });

    it("keeps two releases that ship on one date together, and only the one with another order-by date names it", () => {
      const [keg, cases] = catalog(0);
      const model = toShopViewProps({ ...ridgelineShop, catalog: [{ ...keg, releases: [mar] }, { ...cases, releases: [{ ...cases.releases![0], ordersCloseOn: "2027-02-20" }] }] });
      expect(groupsOf(model).map((g) => g.items.map((i) => i.note))).toEqual([[undefined, "From Mar 11, 2027 · order by Feb 20, 2027"]]);
    });
  });

  it("rounds a ship date's suggestion up to full layers when that is close, and says what it is based on", () => {
    const caseOf = (skuId: string, product: string, releaseId: string, shipsFrom: string): ShopCatalogItem =>
      item(skuId, product, 0, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, unitsPerCase: 24, palletFit: 10, releases: [rel(releaseId, shipsFrom, { bblPerUnit: 0.1 })] });
    const catalog = [caseOf("a", "Ale", "ra", "2026-12-09"), caseOf("b", "Bock", "rb", "2026-12-09"), caseOf("c", "Cream Ale", "rc", "2026-12-09"), caseOf("d", "Dunkel", "rd", "2026-12-16")];
    const suggested = [{ releaseId: "ra", skuId: "a", qty: 30, lastOn: "2026-11-04" }, { releaseId: "rb", skuId: "b", qty: 35, lastOn: "2026-11-11" }, { releaseId: "rc", skuId: "c", qty: 33 }, { releaseId: "rd", skuId: "d", qty: 4 }];
    // Dec 9 is 98 cases: two more fill the tenth layer, on the beer with the most. Dec 16 is 4 cases: six more would be too big a jump.
    expect(fitSuggestions(suggested, catalog).map((s) => [s.skuId, s.qty])).toEqual([["a", 30], ["b", 37], ["c", 33], ["d", 4]]);
    const model = toShopViewProps({ ...ridgelineShop, catalog, suggested, share: null });
    expect(model.preOrder?.suggestedNote).toBe("Based on your recent orders, the latest on Nov 11, with your newest orders counting most, and rounded up to full layers when that is close.");
    // Each ship date is its own order, so each has its own button: the buyer fills only the weeks they order.
    expect(model.preOrder?.suggested).toEqual(["2026-12-09", "2026-12-16"]);
    const html = htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null }));
    // What a suggestion is based on reads beside its button.
    expect(html).toMatch(/Ships Dec 9, 2026[\s\S]*Use suggested quantities[\s\S]*Based on your recent orders[\s\S]*Ships Dec 16, 2026[\s\S]*Use suggested quantities[\s\S]*Based on your recent orders/);
    expect(html.match(/Use suggested quantities/g)).toHaveLength(2);
    expect(toShopViewProps({ ...ridgelineShop, catalog, suggested: [], share: null }).preOrder?.suggestedNote).toBeUndefined();
  });

  it("holds suggested quantities to the buyer's limit, which a batch's packages share", () => {
    const capped = rel("r-keg", "2026-12-09", { limitLeftBbl: 2.2, limitLiftsOn: "2026-11-25" });
    const catalog = [
      item("k", "Sooner Saison", 0, { releases: [capped] }),
      item("c", "Sooner Saison", 0, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, releases: [{ ...capped, releaseId: "r-pack", bblPerUnit: 0.1 }] }),
      item("f", "Free Festbier", 0, { releases: [rel("r-free", "2026-12-16")] }),
    ];
    const suggested = [{ releaseId: "r-keg", skuId: "k", qty: 6 }, { releaseId: "r-pack", skuId: "c", qty: 10 }, { releaseId: "r-free", skuId: "f", qty: 5 }, { releaseId: "gone", skuId: "k", qty: 1 }];
    // 2.2 bbl: four halves (2 bbl), then two cases from the 0.2 bbl left. No limit, no cut. A closed release is dropped.
    expect(fitSuggestions(suggested, catalog)).toEqual([{ releaseId: "r-keg", skuId: "k", qty: 4 }, { releaseId: "r-pack", skuId: "c", qty: 2 }, { releaseId: "r-free", skuId: "f", qty: 5 }]);
    const model = toShopViewProps({ ...ridgelineShop, catalog, suggested });
    expect(model.preOrder?.suggested).toEqual(["2026-12-09", "2026-12-16"]);
    expect(htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null }))).toMatch(/Use suggested quantities/);
    expect(htmlOf(createElement(ShopView, { model: toShopViewProps({ ...ridgelineShop, catalog }), section: "pre-order", footer: null }))).not.toMatch(/Use suggested quantities/);
  });

  it("offers each ship date its own suggestion, and never takes more than the limit once they are accepted", () => {
    const [feb11, feb18] = ["2027-02-11", "2027-02-18"];
    const slipped = (id: string, shipsFrom: string, bblPerUnit: number) => rel(id, shipsFrom, { batchId: "slipped", bblPerUnit, limitLeftBbl: 2, limitLiftsOn: "2027-01-28" });
    const catalog = [
      item("k", "Harbor Light", 0, { releases: [slipped("r-1", feb11, 0.5)] }),
      item("c", "Harbor Light", 0, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, releases: [slipped("r-2", feb18, 0.1)] }),
    ];
    const usual = (kegs: number) => [{ releaseId: "r-1", skuId: "k", qty: kegs }, { releaseId: "r-2", skuId: "c", qty: 20 }];
    const offered = (cart: ShopCatalogItem[], kegs: number) => toShopViewProps({ ...ridgelineShop, catalog: cart, suggested: usual(kegs) }).preOrder?.suggested;
    /** The cart after a date's Use suggested quantities. */
    const accept = (cart: ShopCatalogItem[], kegs: number, date: string) => {
      const fill = fitSuggestions(usual(kegs), cart);
      return cart.map((i) => (i.releases![0].shipsFrom === date ? { ...i, qty: fill.find((s) => s.skuId === i.skuId)?.qty ?? i.qty } : i));
    };
    const qtys = (cart: ShopCatalogItem[]) => cart.map((i) => i.qty);

    // Four half barrels are the whole 2 bbl, yet both dates are offered until one is accepted.
    expect(offered(catalog, 4)).toEqual([feb11, feb18]);
    const first = accept(catalog, 4, feb11);
    expect(qtys(first)).toEqual([4, 0]);
    expect(offered(first, 4)).toEqual([]);
    // Three leave 0.5 bbl, which is five cases.
    expect(qtys(accept(accept(catalog, 3, feb11), 3, feb18))).toEqual([3, 5]);
    // The other way round, 20 cases are the whole limit and leave no keg.
    const cases = accept(catalog, 4, feb18);
    expect(qtys(cases)).toEqual([0, 20]);
    expect(offered(cases, 4)).toEqual([]);
  });

  describe("Fill the pallet", () => {
  const half = (qty: number, extra = {}): ShopCatalogItem =>
    item("h", "Hazy", qty, { packageType: "keg", kegSize: "half_bbl", unitsPerCase: null, palletFit: 8, palletFitMixed: 6, bblPerUnit: 0.5, packagingLb: 29.35, heightIn: 23.5, releases: [rel("r-h", "2026-12-09", { bblPerUnit: 0.5, ...extra })] });
  const cases = (qty: number): ShopCatalogItem =>
    item("c", "Pils", qty, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, unitsPerCase: 24, palletFit: 10, bblPerUnit: 0.1, packagingLb: 0.87, heightIn: 6.1, releases: [rel("r-c", "2026-12-09", { batchId: "pils", bblPerUnit: 0.1 })] });
  const later = item("l", "Later Lager", 3, { packageType: "keg", kegSize: "half_bbl", unitsPerCase: null, palletFit: 8, releases: [rel("r-l", "2026-12-16")] });

  it("tops up one ship date's lines until another unit would need a second pallet", () => {
    // Five halves and 20 cases: the keg tier takes three more halves, then cases fill up to the 2,500 lb limit.
    expect(fillPallet([half(5), cases(20), later], "2026-12-09")).toEqual({ h: 8, c: 45 });
    // The buyer's limit on a batch stops its line: 3.5 bbl is seven halves.
    expect(fillPallet([half(5, { limitLeftBbl: 3.5 }), cases(20), later], "2026-12-09")).toMatchObject({ h: 7 });
    // A beer not in the order is never added.
    expect(fillPallet([half(5), cases(0), later], "2026-12-09")).toEqual({ h: 15 }); // a second tier of halves, up to the weight limit
  });

  it("says the pallets each order needs and offers the button only where there is room", () => {
    const model = toShopViewProps({ ...ridgelineShop, catalog: [half(5), cases(20)], share: null });
    expect(model.summary.pallet).toBe("1 pallet. Room for 3 more ½ bbl kegs or 30 more cases of 24 cans.");
    expect(model.preOrder?.fillable).toEqual(["2026-12-09"]);
    expect(htmlOf(createElement(ShopView, { model, section: "pre-order", footer: null }))).toMatch(/Fill the pallet/);
    const full = toShopViewProps({ ...ridgelineShop, catalog: [half(8), cases(45)], share: null });
    expect(full.summary.pallet).toBe("1 full pallet ✓");
    expect(full.preOrder?.fillable).toEqual([]);
  });
  it("gives a summary line its quantity apart from its price, and draws the panel's stepper and remove button", () => {
    const model = toShopViewProps({ ...ridgelineShop, catalog: [half(5)] });
    const line = model.summary.lines[0];
    expect(line.qty).toBe(5);
    expect(line.each).toMatch(/^× \$/);
    expect(line.detail).toBe(`5 ${line.each}`);
    const html = htmlOf(createElement(ShopView, { model, section: "pre-order" }));
    for (const action of ["Decrease", "Increase", "Remove"]) expect(html).toContain(`aria-label="${action} ${line.brand} ${line.pack}"`);
  });
  it("ships stock beer with a pre-order date when the buyer chooses to", () => {
    const stock = item("s", "Stock Stout", 2, { badge: "in", palletFit: 8, palletFitMixed: 6, bblPerUnit: 0.5, packagingLb: 29.35, heightIn: 23.5 });
    const cart = [stock, half(5), later];
    const groups = (shipWith?: Record<string, string>) => shipGroups(cart, shipWith).map((g) => [g.shipsFrom, g.items.map((i) => i.skuId)]);
    expect(groups()).toEqual([["", ["s"]], ["2026-12-09", ["h"]], ["2026-12-16", ["l"]]]);
    expect(groups({ "": "2026-12-09" })).toEqual([["2026-12-09", ["h", "s"]], ["2026-12-16", ["l"]]]);
    // An earlier pre-order can wait for a later one, and beer that joined it moves on with it. Beer never moves earlier.
    expect(groups({ "2026-12-09": "2026-12-16" })).toEqual([["", ["s"]], ["2026-12-16", ["l", "h"]]]);
    expect(groups({ "": "2026-12-09", "2026-12-09": "2026-12-16" })).toEqual([["2026-12-16", ["l", "h", "s"]]]);
    expect(groups({ "2026-12-16": "2026-12-09" })).toEqual(groups());
    const held = toShopViewProps({ ...ridgelineShop, catalog: cart, shipWith: { "2026-12-09": "2026-12-16" } }).summary;
    // The held order keeps each week's lines and subtotal apart; nothing is summed.
    const apart = toShopViewProps({ ...ridgelineShop, catalog: cart }).summary.shipments.map((s) => s.subtotal);
    expect(held.shipments[0].parts.map((p) => [p.title, p.subtotal, p.shipWith?.label, p.shipWith?.value])).toEqual([["Stock beer", apart[0], "Ship stock beer", ""]]);
    expect(held.shipments[1].parts.map((p) => [p.title, p.subtotal, p.lines.map((l) => l.key), p.shipWith?.value])).toEqual([["Dec 9, 2026 pre-order", apart[1], ["h"], "2026-12-16"], ["Dec 16, 2026 pre-order", apart[2], ["l"], undefined]]);
    expect(held.shipments[1].parts[0].shipWith?.options).toEqual([{ value: "", label: "On Dec 9, 2026" }, { value: "2026-12-16", label: "With the Dec 16, 2026 pre-order" }]);
    expect(held.orderOf).toEqual({ now: "now", "2026-12-09": "2026-12-16", "2026-12-16": "2026-12-16" });
    // A date with no order in the cart changes nothing: the stock beer ships now.
    expect(shipGroups([stock], { "": "2026-12-09" }).map((g) => g.shipsFrom)).toEqual([""]);
    const model = toShopViewProps({ ...ridgelineShop, catalog: cart, shipWith: { "": "2026-12-09" } });
    expect(model.summary.shipments.map((s) => s.key)).toEqual(["2026-12-09", "2026-12-16"]);
    expect(model.summary.shipments[0].parts[0].shipWith).toEqual({ from: "", label: "Ship stock beer", value: "2026-12-09", options: [{ value: "", label: "Now" }, { value: "2026-12-09", label: "With the Dec 9, 2026 pre-order" }, { value: "2026-12-16", label: "With the Dec 16, 2026 pre-order" }] });
    expect(toShopViewProps({ ...ridgelineShop, catalog: [half(5)] }).summary.shipments[0].parts[0].shipWith).toBeUndefined();
    // The two stock kegs count toward the pallet's weight, so the pre-order halves stop at 13 (15 kegs, 2,400 lb); the stock kegs are not topped up.
    expect(fillPallet(cart, "2026-12-09", undefined, { "": "2026-12-09" })).toEqual({ h: 13 });
    expect(fillPallet(cart, "2026-12-09")).toEqual({ h: 15 });
  });
  it("counts only the same batch toward a limit, and leaves a release with few left alone", () => {
    // The same beer from an earlier batch, held for this order, is not this batch's barrels.
    const earlier = item("e", "Hazy", 4, { name: "Loose", formatName: "Loose", packageType: "can", kegSize: null, releases: [rel("r-e", "2026-12-02", { bblPerUnit: 0.5 })] });
    expect(fillPallet([half(2, { limitLeftBbl: 3 }), earlier], "2026-12-09", undefined, { "2026-12-02": "2026-12-09" })).toEqual({ h: 6 });
    // The buyer cannot see how much of a release is left, so one marked few left is not topped up.
    expect(fillPallet([half(2, { badge: "low" })], "2026-12-09")).toEqual({});
  });
  it("neither offers nor applies a ship date before a stock release ships", () => {
    const dated = item("d", "Dated Dubbel", 2, { badge: "in", releases: [rel("r-d", "2026-12-12", { fromBatch: false })], offer: "r-d" });
    const cart = [dated, half(5), later];
    expect(shipGroups(cart, { "": "2026-12-09" }).map((g) => g.shipsFrom)).toEqual(["", "2026-12-09", "2026-12-16"]);
    expect(shipGroups(cart, { "": "2026-12-16" }).map((g) => g.shipsFrom)).toEqual(["2026-12-09", "2026-12-16"]);
    expect(toShopViewProps({ ...ridgelineShop, catalog: cart }).summary.shipments[0].parts[0].shipWith?.options.map((o) => o.value)).toEqual(["", "2026-12-16"]);
  });
  it("keeps the buyer's later date on a cart that is one order, and ships a split cart's pre-orders on their own dates", () => {
    const [only] = shipGroups([half(5)]);
    expect(orderRequestedDate(only, true, "2026-12-20")).toBe("2026-12-20");
    expect(orderRequestedDate(only, true, "2026-12-01")).toBe("2026-12-09");
    expect(orderRequestedDate(only, false, "2026-12-20")).toBe("2026-12-09");
    const [stock] = shipGroups([item("s", "Stock Stout", 2, { badge: "in" })]);
    expect(orderRequestedDate(stock, false, "2026-12-20")).toBe("2026-12-20");
  });
  it("counts the order's lines with no pallet fit toward the batch limit", () => {
    const loose = item("x", "Hazy", 10, { name: "Loose", formatName: "Loose", packageType: "can", kegSize: null, releases: [rel("r-x", "2026-12-09", { bblPerUnit: 0.1, limitLeftBbl: 3 })] });
    // 3 bbl left: the ten loose cans take 1 bbl, so the halves stop at four.
    expect(fillPallet([half(2, { limitLeftBbl: 3 }), loose], "2026-12-09")).toEqual({ h: 4 });
  });
  it("offers nothing for a package that adds neither weight nor height", () => {
    const blankCase = item("u", "Pils", 3, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, unitsPerCase: 24, palletFit: 20, releases: [rel("r-u", "2026-12-09", { bblPerUnit: null })] });
    expect(fillPallet([blankCase], "2026-12-09")).toEqual({});
    expect(toShopViewProps({ ...ridgelineShop, catalog: [blankCase] }).summary.pallet).toBe("1 pallet");
  });
  it("holds suggestions to the limit left after what the cart already has, and rounds up only with a layer to spare", () => {
    const capped = rel("r-keg", "2026-12-09", { limitLeftBbl: 3 });
    const catalog = [
      item("k", "Sooner Saison", 4, { releases: [capped], offer: "r-keg" }),
      item("c", "Sooner Saison", 0, { name: "Sixtel", formatName: "Sixtel", kegSize: "sixth_bbl", releases: [{ ...capped, releaseId: "r-six", bblPerUnit: 0.25 }] }),
    ];
    // Four halves in the cart use 2 of the 3 bbl, so twelve suggested sixtels become four; the held halves get no suggestion.
    expect(fitSuggestions([{ releaseId: "r-keg", skuId: "k", qty: 2 }, { releaseId: "r-six", skuId: "c", qty: 12 }], catalog)).toEqual([{ releaseId: "r-six", skuId: "c", qty: 4 }]);
    const caseOf24 = item("p", "Pils", 0, { name: "Case", formatName: "Case", packageType: "can", kegSize: null, unitsPerCase: 24, palletFit: 20, releases: [rel("r-p", "2026-12-09")] });
    expect(fitSuggestions([{ releaseId: "r-p", skuId: "p", qty: 98 }], [caseOf24])[0].qty).toBe(100);
    expect(fitSuggestions([{ releaseId: "r-p", skuId: "p", qty: 98, canRoundUp: false }], [caseOf24])[0].qty).toBe(98);
  });
  });
});

describe("Shop brand alias", () => {
  // portal_catalog's SKU name can carry the alias in place of the brand; names come from brand and format.
  const giraffe: ShopCatalogItem = { skuId: "g1", name: "Animal #31 · Sixtel", product: "Masai Giraffe", brandAlias: "Animal #31", formatName: "Sixtel", unitPriceCents: 6200, badge: "in", qty: 3 };
  const pils: ShopCatalogItem = { skuId: "p1", name: "Pils · Case", product: "Pils", brandAlias: null, formatName: "Case", unitPriceCents: 4000, badge: "in", qty: 0 };
  const shop = { ...ridgelineShop, catalog: [giraffe, pils] };

  it("heads the brand with its alias apart, and names each row by its format", () => {
    const model = toShopViewProps(shop);
    expect(model.groups.map((g) => [g.product, g.alias, g.items.map((i) => i.name)])).toEqual([["Masai Giraffe", "Animal #31", ["Sixtel"]], ["Pils", undefined, ["Case"]]]);
    const html = htmlOf(createElement(ShopView, { model, footer: null }));
    expect(html).toMatch(/>Masai Giraffe<\/h2><p class="[^"]*text-muted-foreground[^"]*">Animal #31<\/p>/);
  });

  it("names summary and Review lines brand · format with the alias apart", () => {
    expect(toShopViewProps(shop).summary.lines[0]).toMatchObject({ name: "Masai Giraffe · Sixtel", alias: "Animal #31" });
    const quote = { ...ridgelineQuote, lines: [{ skuId: "g1", name: "Animal #31 · Sixtel", product: "Masai Giraffe", qty: 3, unitPriceCents: 6200, amountCents: 18600 }] };
    const review = toQuotedReviewOrderViewProps(quote, {}, shop.catalog);
    expect(review.lines[0]).toMatchObject({ name: "Masai Giraffe · Sixtel", alias: "Animal #31" });
    expect(htmlOf(createElement(ReviewOrderView, { model: review }))).toContain('<span>Masai Giraffe · Sixtel</span><span class="text-xs font-normal text-muted-foreground">Animal #31</span>');
  });
});

describe("Shop brand headings", () => {
  const hazy = { brandId: "b-hazy", name: "Hazy IPA", alias: null, style: "IPA", abv: 6.5, description: null, hops: null, ttbId: "26001001000001", hasLabel: true };

  it("gives a brand heading its portal_brands row, and nothing to a brand without one", () => {
    const groups = toShopViewProps({ ...ridgelineShop, brands: [hazy] }).groups;
    expect(groups.map((g) => [g.product, g.brand?.brandId])).toEqual([["Hazy IPA", "b-hazy"], ["Pils", undefined], ["Stout", undefined]]);
    expect(toShopViewProps(ridgelineShop).groups.every((g) => g.brand === undefined)).toBe(true);
  });

  it("draws every heading with BrandHeading, and lets the live Shop supply its own", () => {
    const model = toShopViewProps({ ...ridgelineShop, brands: [hazy] });
    const plain = htmlOf(createElement(ShopView, { model, footer: null }));
    expect(plain.match(/data-brand-heading/g)).toHaveLength(3);
    const live = htmlOf(createElement(ShopView, { model, footer: null, brandHeading: (group) => createElement("i", null, `heading ${group.brand?.brandId ?? group.product}`) }));
    expect(live).toContain("<i>heading b-hazy</i>");
    expect(live).toContain("<i>heading Pils</i>");
  });
});

describe("BrandHeading", () => {
  it("draws the thumbnail, then the name (a button when it opens the sheet) with the alias right under it", () => {
    const html = htmlOf(createElement(BrandHeading, { name: "Rose Quartz", alias: "Mineral #7", anchor: "brand-rose-quartz", thumb: createElement("i", null, "thumb"), onOpen: () => {} }));
    expect(html).toMatch(/<i>thumb<\/i><div[^>]*><h2 id="brand-rose-quartz"[^>]*><button type="button"[^>]*>Rose Quartz<\/button><\/h2><p[^>]*>Mineral #7<\/p><\/div>/);
    expect(htmlOf(createElement(BrandHeading, { name: "Pils" }))).not.toContain("<button");
  });
});

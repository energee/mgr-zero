// Sells as: the Brand page's switch per packaged format, its contents and pours, and the command a switch sends.
import { describe, expect, it } from "vitest";
import { sellsAsCommand, toBrandSellsModel, type BrandSellsSnapshot } from "@/lib/mgr/brand-sells-view";

const GROUP = "g1";
const channels = [{ id: "dtc", name: "DTC" }, { id: "wh", name: "Wholesale" }];
const formats = [
  { id: "case", name: "Case", components: [{ parent_format_id: "case", child_format_id: "four", qty: 6 }] },
  { id: "four", name: "Four Pack", components: [] },
  { id: "half", name: "Half", components: [] },
  { id: "sixtel", name: "Sixtel (one-way)", components: [] },
];
const prices = [
  { sale_channel_id: "dtc", price_group_id: GROUP, format_id: "case", unit_price_cents: 2200 },
  { sale_channel_id: "wh", price_group_id: GROUP, format_id: "case", unit_price_cents: 1800 },
  { sale_channel_id: "dtc", price_group_id: GROUP, format_id: "four", unit_price_cents: 450 },
  { sale_channel_id: "dtc", price_group_id: GROUP, format_id: "pint", unit_price_cents: 700 },
  { sale_channel_id: "dtc", price_group_id: "other", format_id: "sixtel", unit_price_cents: 9900 },
];
const brand = (over: Partial<BrandSellsSnapshot["brand"]> = {}): BrandSellsSnapshot["brand"] => ({
  id: "b1",
  price_group_id: GROUP,
  skus: [
    { id: "s-case", format_id: "case", active: true, upc: "012345678905" },
    { id: "s-six", format_id: "sixtel", active: false, upc: null },
  ],
  pours: [{ id: "pint", name: "Pint", ounces: "16" }],
  ...over,
});

describe("toBrandSellsModel", () => {
  it("draws one row per packaged format, on when an active SKU exists", () => {
    const { packages } = toBrandSellsModel({ brand: brand(), formats, prices, channels });
    expect(packages.map((p) => [p.name, p.on, p.skuId])).toEqual([
      ["Case", true, "s-case"],
      ["Half", false, undefined],
      ["Sixtel (one-way)", false, "s-six"],
    ]);
  });

  it("gives a format inside another format no switch, unless the beer already has a SKU in it", () => {
    const withFour = brand({ skus: [...brand().skus, { id: "s-four", format_id: "four", active: true, upc: null }] });
    expect(toBrandSellsModel({ brand: withFour, formats, prices, channels }).packages.map((p) => p.name))
      .toEqual(["Case", "Four Pack", "Half", "Sixtel (one-way)"]);
  });

  it("warns about a keg SKU with no pool, and about nothing else", () => {
    const typed = formats.map((f) => ({ ...f, package_type: ["half", "sixtel"].includes(f.id) ? "keg" : "case" }));
    const warnings = (sku: { active: boolean; keg_pool_id: string | null }) => toBrandSellsModel({
      brand: brand({ skus: [{ id: "s-case", format_id: "case", active: true, upc: null, keg_pool_id: null }, { id: "s-six", format_id: "sixtel", upc: null, ...sku }] }),
      formats: typed, prices, channels,
    }).packages.map((p) => p.warning);
    expect(warnings({ active: true, keg_pool_id: null })).toEqual([undefined, undefined, "No keg pool, no deposit"]);
    expect(warnings({ active: true, keg_pool_id: "pool" })).toEqual([undefined, undefined, undefined]);
  });

  it("says whether portal buyers can order each package (#2517)", () => {
    const open = { id: "r1", batch_id: "b9", batch_no: 9, sku_id: "s-case", sku_name: "Case", qty: 10, ships_from: "2026-11-18", orders_close_on: null, withdrawn_at: null, ready_on: null, open: true, cancelled: false, confirmed: 0, preordered: 0, remaining: 10 };
    const casePortal = (fromStock: boolean, over: Partial<BrandSellsSnapshot> = {}) => toBrandSellsModel({
      brand: brand({ skus: [{ id: "s-case", format_id: "case", active: true, upc: null, portal_from_stock: fromStock }] }), formats, prices, channels, ...over,
    }).packages[0].portal;
    expect(casePortal(true)).toBe("On the portal");
    expect(casePortal(true, { prices: [] })).toBe("Not on the portal");
    expect(casePortal(false)).toBe("Not on the portal");
    // A release offers it with Orderable from stock off.
    expect(casePortal(false, { releases: [open] })).toBe("On the portal");
    expect(casePortal(false, { releases: [{ ...open, open: false, orders_close_on: "2026-11-17" }] })).toBe("Not on the portal");
    // Wholesale buyers never see a Taproom price.
    const taproom = { id: "tap", name: "Taproom", system_code: "taproom" };
    expect(casePortal(true, { channels: [...channels, taproom], prices: [{ sale_channel_id: "tap", price_group_id: GROUP, format_id: "case", unit_price_cents: 2000 }] })).toBe("Not on the portal");
  });

  it("prices a row across channels in order, skipping unpriced channels and other groups", () => {
    const { packages } = toBrandSellsModel({ brand: brand(), formats, prices, channels });
    expect(packages.map((p) => p.prices)).toEqual(["DTC $22.00 · Wholesale $18.00", "Unpriced", "Unpriced"]);
  });

  it("lists a composed format's children only while it is switched on", () => {
    const on = toBrandSellsModel({ brand: brand(), formats, prices, channels });
    expect(on.contents).toEqual([{ key: "case:four", label: "Four Pack · 6 per Case", prices: "DTC $4.50" }]);
    const off = toBrandSellsModel({ brand: brand({ skus: [{ id: "s-case", format_id: "case", active: false, upc: null }] }), formats, prices, channels });
    expect(off.contents).toEqual([]);
  });

  it("shows the group's pours with their size and prices, and links to the price groups", () => {
    const model = toBrandSellsModel({ brand: brand(), formats, prices, channels });
    expect(model.pours).toEqual([{ key: "pint", name: "Pint", size: "16 oz", prices: "DTC $7.00" }]);
    expect(model.priceGroupHref).toBe(`/pricing?group=${GROUP}`);
    expect(model.unpriced).toBe(false);
  });

  it("marks a brand with no price group unpriced, with no pours or prices", () => {
    const model = toBrandSellsModel({ brand: brand({ price_group_id: null, pours: [] }), formats, prices, channels });
    expect(model.unpriced).toBe(true);
    expect(model.pours).toEqual([]);
    expect(model.packages.map((p) => p.prices)).toEqual(["Unpriced", "Unpriced", "Unpriced"]);
  });
});

describe("sellsAsCommand", () => {
  const rows = toBrandSellsModel({ brand: brand(), formats, prices, channels }).packages;
  const [caseRow, halfRow, sixtelRow] = rows as [typeof rows[number], typeof rows[number], typeof rows[number]];

  it("creates the SKU when the format has none", () => {
    expect(sellsAsCommand(halfRow, true, "b1")).toEqual({ name: "create_sku", input: { brandId: "b1", formatId: "half" } });
  });

  it("turns an inactive SKU back on", () => {
    expect(sellsAsCommand(sixtelRow, true, "b1")).toEqual({ name: "update_sku", input: { skuId: "s-six", active: true } });
  });

  it("turns a SKU off without resubmitting a stale UPC", () => {
    expect(sellsAsCommand(caseRow, false, "b1")).toEqual({ name: "update_sku", input: { skuId: "s-case", active: false } });
  });
});

describe("Sells as releases (portal releases)", () => {
  const open = { id: "r1", batch_id: null, batch_no: null, sku_id: "s-case", sku_name: "Case", qty: 10, ships_from: "2026-11-18", orders_close_on: null, withdrawn_at: null, ready_on: null, open: true, cancelled: false, confirmed: 2, preordered: 1, remaining: 7 };
  it("keeps an expired batch release visible but omits withdrawn releases", () => {
    const closed = { ...open, batch_id: "b9", batch_no: 9, open: false, orders_close_on: "2026-11-17" };
    const model = toBrandSellsModel({ brand: brand(), formats, prices, channels, releases: [closed, { ...closed, id: "withdrawn", withdrawn_at: "2026-11-18T12:00:00Z" }] });
    const releases = model.packages.find((row) => row.skuId === "s-case")!.releases;
    expect(releases.map((row) => row.key)).toEqual(["r1"]);
    expect(releases[0].detail).toMatch(/^Ordering closed · /);
  });

  it("lists each open release under its SKU's row", () => {
    const model = toBrandSellsModel({ brand: brand(), formats, prices, channels, releases: [open, { ...open, id: "r2", batch_id: "b9", batch_no: 9 }] });
    expect(model.packages.find((p) => p.skuId === "s-case")?.releases).toEqual([
      { key: "r1", title: "Release · Packaged stock", detail: "7 of 10 left · 2 confirmed · 1 pre-ordered · ships Nov 18, 2026" },
      { key: "r2", title: "Release · Batch 9", detail: "7 of 10 left · 2 confirmed · 1 pre-ordered · ships Nov 18, 2026" },
    ]);
    expect(model.packages.find((p) => p.formatId === "half")?.releases).toEqual([]);
  });
});

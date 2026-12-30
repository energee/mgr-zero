import { describe, expect, it } from "vitest";
import { draftLineErrors, initialOrderChoices, isUnavailableSku, orderFormReadiness, orderLineError, orderQtyError, skuPickerChannel, toSkuOptions } from "@/lib/order-form-rules";

const catalog = { customers: 1, locations: 1, skus: 1 };
const line = { skuId: "sku-1", qty: "12" };

describe("orderFormReadiness", () => {
  it.each([
    [false, "can", "1.5", "units"],
    [false, "can", "2", undefined],
    [true, "can", "1.5", undefined],
    [true, "can", "1.555", "decimal"],
    [true, "keg", "1.5", "kegs"],
    [false, "keg", "1.5", "kegs"],
  ] as const)("checks fractional=%s, %s, %s at the line and before saving", (fractional, package_type, qty, correction) => {
    const [sku] = toSkuOptions([{ id: line.skuId, name: "IPA", formats: { name: "Pack", package_type } }], fractional);
    const entered = { ...line, qty, whole: sku.whole };
    const result = orderFormReadiness({ kind: "wholesale", customerId: "c", shipToId: "s", fromLocationId: "l", toLocationId: "", lines: [entered], catalog });
    expect(result.submittable).toBe(!correction);
    const error = orderLineError(entered, 0, 1).qty;
    if (correction) {
      expect(error).toContain(correction);
      expect(result.reason).toContain(correction);
    } else expect(error).toBeUndefined();
  });
  it("names whole kegs alongside another incomplete line in either order", () => {
    const keg = { skuId: "keg", qty: "1.5", whole: "kegs" as const };
    const missing = { skuId: "", qty: "2" };
    for (const lines of [[keg, missing], [missing, keg]]) {
      const { reason } = orderFormReadiness({ kind: "wholesale", customerId: "c", shipToId: "s", fromLocationId: "l", toLocationId: "", lines, catalog });
      expect(reason).toContain("whole kegs");
      expect(reason).toContain("a SKU");
      expect(reason).not.toContain("two decimals");
    }
  });

  it("is not submittable with nothing chosen", () => {
    const r = orderFormReadiness({
      kind: "wholesale", customerId: "", shipToId: "", fromLocationId: "", toLocationId: "",
      lines: [{ skuId: "", qty: "" }], catalog,
    });
    expect(r.submittable).toBe(false);
    expect(r.hint).toBeNull();
  });

  it("wholesale needs customer, ship-to, from-location and one complete line", () => {
    const base = { kind: "wholesale" as const, customerId: "c1", shipToId: "s1", fromLocationId: "l1", toLocationId: "", lines: [line], catalog };
    expect(orderFormReadiness(base).submittable).toBe(true);
    expect(orderFormReadiness({ ...base, shipToId: "" }).submittable).toBe(false);
    expect(orderFormReadiness({ ...base, customerId: "" }).submittable).toBe(false);
    expect(orderFormReadiness({ ...base, fromLocationId: "" }).submittable).toBe(false);
    expect(orderFormReadiness({ ...base, lines: [{ skuId: "sku-1", qty: "0" }] }).submittable).toBe(false);
    expect(orderFormReadiness({ ...base, lines: [{ skuId: "", qty: "3" }] }).submittable).toBe(false);
    // One complete line is enough even when a blank row sits beside it.
    expect(orderFormReadiness({ ...base, lines: [{ skuId: "", qty: "" }, line] }).submittable).toBe(true);
  });

  it.each([
    { skuId: "sku-2", qty: "" },
    { skuId: "", qty: "3" },
    { skuId: "sku-2", qty: "0" },
    { skuId: "sku-2", qty: "-1" },
    { skuId: "sku-2", qty: "not a number" },
    { skuId: "sku-2", qty: "Infinity" },
  ])("blocks an entered invalid row beside a complete line: %j", partial => {
    const input = { kind: "wholesale" as const, customerId: "c1", shipToId: "s1", fromLocationId: "l1", toLocationId: "", lines: [line, partial], catalog };
    expect(orderFormReadiness(input).submittable).toBe(false);
  });

  it("rejects unavailable selections even beside a complete eligible line", () => {
    const base = { kind: "wholesale" as const, customerId: "c1", shipToId: "s1", fromLocationId: "l1", toLocationId: "", lines: [line], catalog };
    expect(orderFormReadiness({ ...base, availableSkuIds: [] }).submittable).toBe(false);
    expect(orderFormReadiness({ ...base, lines: [line, { skuId: "other", qty: "2" }], availableSkuIds: ["other"] }).submittable).toBe(false);
    expect(orderFormReadiness({ ...base, availableSkuIds: [line.skuId] }).submittable).toBe(true);
    expect(isUnavailableSku("", [])).toBe(false);
    expect(isUnavailableSku(line.skuId, [])).toBe(true);
    expect(isUnavailableSku(line.skuId, [line.skuId])).toBe(false);
  });

  it("blocks a SKU on two lines, which an order cannot hold", () => {
    const base = { kind: "wholesale" as const, customerId: "c1", shipToId: "s1", fromLocationId: "l1", toLocationId: "", lines: [line], catalog };
    expect(orderFormReadiness({ ...base, lines: [line, { skuId: line.skuId, qty: "2" }] }))
      .toMatchObject({ submittable: false, reason: "Still needed: each SKU on only one line." });
    expect(orderFormReadiness({ ...base, lines: [line, { skuId: "sku-2", qty: "2" }] }).submittable).toBe(true);
  });

  it("taproom transfer needs to-location instead of customer and ship-to", () => {
    const base = { kind: "taproom_transfer" as const, customerId: "", shipToId: "", fromLocationId: "l1", toLocationId: "l2", lines: [line], catalog };
    expect(orderFormReadiness(base).submittable).toBe(true);
    expect(orderFormReadiness({ ...base, toLocationId: "" }).submittable).toBe(false);
  });

  it("refuses a taproom transfer to its own source location", () => {
    const same = orderFormReadiness({ kind: "taproom_transfer", customerId: "", shipToId: "", fromLocationId: "l1", toLocationId: "l1", lines: [line], catalog });
    expect(same.submittable).toBe(false);
    expect(same.reason).toContain("a destination other than the source");
  });

  it("an empty catalog yields a hint naming what to create first", () => {
    const empty = { kind: "wholesale" as const, canCreateCustomer: true, customerId: "", shipToId: "", fromLocationId: "", toLocationId: "", lines: [{ skuId: "", qty: "" }] };
    expect(orderFormReadiness({ ...empty, catalog: { customers: 0, locations: 0, skus: 0 } }).hint)
      .toBe("Before creating an order, add a customer, a location, and a SKU.");
    expect(orderFormReadiness({ ...empty, catalog: { customers: 0, locations: 1, skus: 1 } }).hint)
      .toBe("Before creating an order, add a customer.");
    expect(orderFormReadiness({ ...empty, catalog: { customers: 1, locations: 0, skus: 0 } }).hint)
      .toBe("Before creating an order, add a location and a SKU.");
    // A transfer does not need a customer.
    expect(orderFormReadiness({ ...empty, kind: "taproom_transfer", catalog: { customers: 0, locations: 1, skus: 1 } }).hint).toBeNull();
    // The hint replaces Still needed; saving stays blocked.
    expect(orderFormReadiness({ ...empty, catalog: { customers: 0, locations: 1, skus: 1 } })).toMatchObject({ submittable: false, reason: null });
  });

  it("asks Sales to contact an Admin or Pricing manager without a dead-end Customers link", () => {
    const empty = { kind: "wholesale" as const, customerId: "", shipToId: "", fromLocationId: "", toLocationId: "", lines: [{ skuId: "", qty: "" }], canCreateCustomer: false };
    expect(orderFormReadiness({ ...empty, catalog: { customers: 0, locations: 1, skus: 1 } })).toMatchObject({
      submittable: false, reason: null,
      hint: "Before creating an order, you need a customer. Ask an Admin or Pricing manager to add the customer.",
      goTo: [],
    });
    expect(orderFormReadiness({ ...empty, catalog: { customers: 0, locations: 0, skus: 0 } })).toMatchObject({
      hint: "Before creating an order, you need a customer, a location, and a SKU. Ask an Admin or Pricing manager to add the customer.",
      goTo: ["Go to ", { label: "Catalog", href: "/catalog" }, "."],
    });
    expect(orderFormReadiness({ ...empty, kind: "taproom_transfer", catalog: { customers: 0, locations: 1, skus: 1 } }).hint).toBeNull();
  });

  it("the hint's Go to sentence links only the pages where the member can add what is missing (#1127)", () => {
    const empty = { kind: "wholesale" as const, canCreateCustomer: true, customerId: "", shipToId: "", fromLocationId: "", toLocationId: "", lines: [{ skuId: "", qty: "" }] };
    const customers = { label: "Customers", href: "/customers" };
    const catalog = { label: "Catalog", href: "/catalog" };
    expect(orderFormReadiness({ ...empty, catalog: { customers: 0, locations: 0, skus: 0 } }).goTo).toEqual(["Go to ", customers, " or ", catalog, "."]);
    // A transfer never needs a customer, so it never links Customers.
    expect(orderFormReadiness({ ...empty, kind: "taproom_transfer", catalog: { customers: 0, locations: 0, skus: 0 } }).goTo).toEqual(["Go to ", catalog, "."]);
    // Only an admin can add a location (the Locations page offers Sales no Add), so a missing location is named in the hint but not linked.
    expect(orderFormReadiness({ ...empty, catalog: { customers: 1, locations: 0, skus: 1 } }).goTo).toEqual([]);
    expect(orderFormReadiness({ ...empty, catalog: { customers: 1, locations: 1, skus: 1 } }).goTo).toEqual([]);
  });
});

it("new-order destination prefers the default and falls back only when none is designated", async () => {
  const { defaultShipToId } = await import("../lib/order-form-rules");
  expect(defaultShipToId([{ id: "first" }, { id: "default", is_default: true }])).toBe("default");
  expect(defaultShipToId([{ id: "first" }, { id: "second" }])).toBe("first");
  expect(defaultShipToId([])).toBe("");
});

// #490: a wholesale order's SKU picker offers only what the customer's channel prices.
describe("SKU picker", () => {
  it("narrows to the chosen wholesale customer's sale channel, not a transfer's", () => {
    expect(skuPickerChannel("wholesale", { sale_channel_id: "wholesale" })).toBe("wholesale");
    expect(skuPickerChannel("wholesale", undefined)).toBeUndefined();
    expect(skuPickerChannel("taproom_transfer", { sale_channel_id: "wholesale" })).toBeUndefined();
  });
  it("names a SKU by its brand and format, with the brand's alias after, as order lines do", () => {
    expect(toSkuOptions([{ id: "s", name: "Animal #31 · Case", brands: { name: "Masai Giraffe", alias: "Animal #31" }, formats: { name: "Case" } }]))
      .toEqual([{ id: "s", label: "Masai Giraffe · Case · Animal #31" }]);
    expect(toSkuOptions([{ id: "s", name: "Hazy IPA · ½ bbl", brands: { name: "Hazy IPA", alias: null }, formats: { name: "½ bbl" } }]))
      .toEqual([{ id: "s", label: "Hazy IPA · ½ bbl" }]);
  });
  it("keeps a SKU read without brand and format under its own name", () => {
    expect(toSkuOptions([{ id: "s", name: "½ bbl", brands: null, formats: null }])).toEqual([{ id: "s", label: "½ bbl" }]);
  });
  it("keeps the unit price of a SKU read for a sale channel (#2875)", () => {
    expect(toSkuOptions([{ id: "s", name: "Case", brands: null, formats: null, unit_price_cents: 4800 }])).toEqual([{ id: "s", label: "Case", unitPriceCents: 4800 }]);
  });
  it("sorts the options by the name they show, not the stored SKU name", () => {
    const options = toSkuOptions([
      { id: "a", name: "Amphibian #8 · Case", brands: { name: "Tree Frog", alias: "Amphibian #8" }, formats: { name: "Case" } },
      { id: "b", name: "Badger · Case", brands: { name: "Badger", alias: null }, formats: { name: "Case" } },
    ]);
    expect(options.map(o => o.id)).toEqual(["b", "a"]);
  });
});

describe("initialOrderChoices (#1506)", () => {
  const customers = [
    { id: "c1", shipTos: [{ id: "s1" }, { id: "s2", is_default: true }] },
    { id: "c2", shipTos: [] },
  ];
  const warehouse = { id: "l1" };

  it("starts with the linked customer and its default ship-to", () => {
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }], "c1")).toEqual({ customerId: "c1", shipToId: "s2", fromLocationId: "" });
  });

  it("ignores a customer id that is not one of the listed customers", () => {
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }], "gone")).toEqual({ customerId: "", shipToId: "", fromLocationId: "" });
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }])).toEqual({ customerId: "", shipToId: "", fromLocationId: "" });
  });

  it("preselects the source only when there is one location to choose", () => {
    expect(initialOrderChoices(customers, [warehouse]).fromLocationId).toBe("l1");
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }]).fromLocationId).toBe("");
  });

  it("with several locations, preselects the portal fulfillment warehouse when it is listed", () => {
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }], undefined, "l2").fromLocationId).toBe("l2");
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }], undefined, "gone").fromLocationId).toBe("");
    expect(initialOrderChoices(customers, [warehouse, { id: "l2" }], undefined, null).fromLocationId).toBe("");
    expect(initialOrderChoices(customers, [warehouse], undefined, "l2").fromLocationId).toBe("l1");
  });
});

describe("orderQtyError", () => {
  it("refuses a blank, zero, negative or too large quantity under the field, with no line number", () => {
    for (const qty of ["", "0", "-3", "abc"]) expect(orderQtyError(qty)).toBe("Enter a quantity above zero.");
    expect(orderQtyError("10000000000")).toBe("Enter at most 9,999,999,999.99.");
    expect(orderQtyError("1e3")).toMatch(/exponent notation/);
  });

  it("accepts a positive quantity, however far it is over stock", () => {
    for (const qty of ["1", "0.5", "999", "2.55", "1.500"]) expect(orderQtyError(qty)).toBeUndefined();
  });

  it("refuses a third decimal, which the order line would round away", () => {
    expect(orderQtyError("1.999")).toBe("Enter at most two decimal places.");
    expect(orderQtyError("0.001")).toBe("Enter at most two decimal places.");
    const lines = [{ skuId: "s", qty: "1.999" }];
    expect(orderLineError(lines[0], 0, 1)).toEqual({ qty: "Line 1: enter a quantity with at most two decimal places." });
    expect(draftLineErrors(lines, ["s"])[0].qty).toBe("Line 1: enter a quantity with at most two decimal places.");
    expect(orderFormReadiness({ kind: "wholesale", customerId: "c", shipToId: "st", fromLocationId: "l", toLocationId: "", lines, catalog }).submittable).toBe(false);
  });
});

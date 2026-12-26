import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReplenishmentView, type ReplenishmentViewProps } from "@/components/mgr/views/replenishment";
import "@/lib/commands/orders";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import { replenishmentLines } from "@/lib/replenishment-form";
import { cappedDb, type Row } from "./capped-db";

const props: ReplenishmentViewProps = {
  model: {
    locationId: "taproom",
    locationName: "Lantern taproom",
    locations: [{ value: "taproom", label: "Lantern taproom" }],
    sources: [{ id: "warehouse", name: "Lantern warehouse" }],
    suggestions: [{ skuId: "a", sku: "Lantern pale · keg", par: 8, onHand: 3, onOrder: 0, suggested: 5 }],
    allocations: [{ id: "standing", skuId: "a", sku: "Lantern pale · keg", qty: 2 }],
    shortfalls: [],
    canEdit: false,
  },
  fromLocationId: "warehouse",
  qtys: { a: "5" },
};

it("keeps source and transfer controls disabled and omits mutation actions for Warehouse", () => {
  const out = renderToStaticMarkup(createElement(ReplenishmentView, props));
  const source = [...out.matchAll(/<button\b[^>]*>/g)].map((match) => match[0]).find((tag) => tag.includes('aria-label="From"'));
  expect(source).toBeDefined();
  expect(source).toMatch(/\sdisabled(?:=|\s|>)/);
  const quantities = out.match(/<input\b[^>]*type="number"[^>]*>/g) ?? [];
  expect(quantities).toHaveLength(2);
  for (const input of quantities) {
    expect(input).toMatch(/\sdisabled(?:=|\s|>)/);
    expect(input).toContain('value="5"');
  }
  const steppers = [...out.matchAll(/<button\b[^>]*aria-label="(?:Decrease|Increase) [^"]*"[^>]*>/g)].map((match) => match[0]);
  expect(steppers).toHaveLength(4);
  for (const button of steppers) expect(button).toMatch(/\sdisabled(?:=|\s|>)/);
  expect(out).not.toContain('type="submit"');
  expect(out).not.toContain("Create replenishment order");
  expect(out).not.toContain("Set taproom par");
  expect(out).not.toContain("Set standing allocation");
  expect(out).not.toMatch(/<button\b[^>]*>Release<\/button>/);
});

it("keeps both responsive editors enabled for editors without reusing their IDs", () => {
  const out = renderToStaticMarkup(createElement(ReplenishmentView, { ...props, model: { ...props.model, canEdit: true } }));
  const quantities = out.match(/<input\b[^>]*type="number"[^>]*>/g) ?? [];
  expect(quantities).toHaveLength(2);
  for (const input of quantities) expect(input).not.toMatch(/\sdisabled(?:=|\s|>)/);
  const ids = quantities.map((input) => input.match(/\bid="([^"]+)"/)?.[1]);
  expect(ids.every(Boolean)).toBe(true);
  expect(new Set(ids).size).toBe(2);
  expect(out).toContain('type="submit"');
});

it("builds only positive lines, so an all-zero order has none to submit (#447)", () => {
  const suggestions = [{ skuId: "a" }, { skuId: "b" }, { skuId: "c" }];
  expect(replenishmentLines(suggestions, { a: "0", b: "", c: "3" })).toEqual([{ skuId: "c", qty: 3 }]);
  expect(replenishmentLines(suggestions, { a: "0", b: "0", c: "0" })).toEqual([]);
});

const brewery = "10000000-0000-4000-8000-000000000001";
const taproom = "20000000-0000-4000-8000-000000000002";
const sku = "30000000-0000-4000-8000-000000000003";
const warehouse = (tables: Record<string, Row[]>): Ctx => ({ userId: "warehouse", breweryId: brewery, roles: ["warehouse"], db: cappedDb(tables) });

it.each([
  [8, 5.9, true, 2.1], [3, 2.89, true, 0.11], [2, 5, true, 0],
  // 4.4 − 1.4 is 3.0000000000000004 in floats, which must not round up to 4.
  [4.4, 1.4, false, 3], [8, 5.9, false, 3],
])("suggests par %d less %d on hand, fractions allowed %s, as exactly %d", async (par, onHand, fractional, suggested) => {
  const suggestions = await runCommand("replenishment_suggestions", { locationId: taproom }, warehouse({
    breweries: [{ id: brewery, fractional_order_quantities: fractional }],
    taproom_pars: [{ brewery_id: brewery, location_id: taproom, sku_id: sku, par_qty: par, skus: { name: "Pils case", formats: { package_type: "case" } } }],
    on_hand: [{ brewery_id: brewery, location_id: taproom, sku_id: sku, qty: onHand }],
  })) as { skuId: string; suggested: number }[];
  expect(suggestions[0]!.suggested).toBe(suggested);
});

it("subtracts what is on order as exactly as what is on hand", async () => {
  const line = (id: string, qty_ordered: number, qty_picked: number | null, status: string) => ({ id, brewery_id: brewery, sku_id: sku, qty_ordered, qty_picked, orders: { status },
    "orders.kind": "taproom_transfer", "orders.to_location_id": taproom, "orders.status": status });
  const [row] = await runCommand("replenishment_suggestions", { locationId: taproom }, warehouse({
    breweries: [{ id: brewery, fractional_order_quantities: false }],
    taproom_pars: [{ brewery_id: brewery, location_id: taproom, sku_id: sku, par_qty: 4.7, skus: { name: "Pils case", formats: { package_type: "case" } } }],
    order_lines: [line("a", .7, null, "confirmed"), line("b", 2, .7, "picked"), line("c", 9, 9, "shipped"),
      // Lowered after its pick: the extra goes back to the shelf, not to the taproom.
      line("d", .3, .5, "picked")],
  })) as { onOrder: number; suggested: number }[];
  expect(row).toMatchObject({ onOrder: 1.7, suggested: 3 });
});

it("totals two-decimal on-hand and reserved shortfall quantities exactly", async () => {
  const stock = (qty: number, i: number) => ({ id: `row-${i}`, brewery_id: brewery, sku_id: sku, qty });
  const [shortfall] = await runCommand("get_shortfalls", {}, warehouse({
    atp: [{ brewery_id: brewery, sku_id: sku, qty: -3 }],
    on_hand: [0.1, 0.2].map(stock),
    allocations: [1.1, 2.2].map((qty, i) => ({ ...stock(qty, i), source: "taproom_standing", ref: `ref-${i}`, status: "open" })),
    skus: [{ id: sku, brewery_id: brewery, name: "Pils case" }],
  })) as { onHand: number; allocated: number }[];
  expect(shortfall).toMatchObject({ onHand: 0.3, allocated: 3.3 });
});

it("get_shortfalls says how many of a short beer's kegs are on tap", async () => {
  const [shortfall] = await runCommand("get_shortfalls", {}, warehouse({
    atp: [{ brewery_id: brewery, sku_id: sku, qty: -1, on_tap: 1 }], on_hand: [], allocations: [],
    skus: [{ id: sku, brewery_id: brewery, name: "Porter keg" }],
  })) as { atp: number; onTap: number }[];
  expect(shortfall).toMatchObject({ atp: -1, onTap: 1 });
});

it("marks the row whose transfer quantity has a third decimal", () => {
  const model = { ...props.model, canEdit: true };
  const html = (qty: string) => renderToStaticMarkup(createElement(ReplenishmentView, { ...props, model, qtys: { a: qty } }));
  expect(html("1.23")).not.toContain("Enter at most two decimal places.");
  expect(html("1.234")).toContain("Enter at most two decimal places.");
});

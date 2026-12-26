// #427: a number larger than its database column allows must fail zod input
// validation (400) instead of reaching Postgres and raising 22003 (500). Pure:
// only parses command input schemas, never runs a handler. A positive number
// that its column rounds to zero must fail there too, with the smallest value.
import { describe, expect, it } from "vitest";
import { getCommandDefinition } from "@/lib/commands/registry";
import { pourOuncesError } from "@/lib/mgr/sku-view";
import "@/lib/commands/all";

type Case = { command: string; path: (string | number)[]; max: number; over: number; column: string };

const INT_MAX = 2_147_483_647;
const CASES: Case[] = [
  { command: "set_channel_price", path: ["unitPriceCents"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "record_historical_order", path: ["lines", 0, "unitPriceCents"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "record_invoice_payment", path: ["amountCents"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "upsert_sale_channel", path: ["oneWayKegFeeCents"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "upsert_water_profile", path: ["calciumPpm"], max: 999_999.9, over: 1_000_000, column: "numeric(7,1)" },
  { command: "upsert_water_profile", path: ["bicarbonatePpm"], max: 999_999.9, over: 1_000_000, column: "numeric(7,1)" },
  { command: "upsert_water_profile", path: ["alkalinityPpm"], max: 999_999.9, over: 1_000_000, column: "numeric(7,1)" },
  { command: "upsert_water_profile", path: ["waterPh"], max: 14, over: 14.01, column: "numeric(4,2) between 0 and 14" },
  { command: "upsert_water_profile", path: ["waterPh"], max: 0, over: -0.01, column: "numeric(4,2) between 0 and 14" },
  { command: "record_movement", path: ["qty"], max: 9_999_999_999.99, over: 99_999_999_999, column: "numeric(12,2)" },
  { command: "record_movement", path: ["qty"], max: -9_999_999_999.99, over: -99_999_999_999, column: "numeric(12,2)" },
  { command: "create_purchase_order", path: ["lines", 0, "unitCostCents"], max: INT_MAX, over: 99_999_999_999, column: "numeric, four decimals" },
  { command: "upsert_material_contract", path: ["unitCostCents"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "upsert_vessel", path: ["capacityBbl"], max: 9_999_999.999, over: 99_999_999, column: "numeric(10,3)" },
  { command: "schedule_batch", path: ["plannedBbl"], max: 9_999_999.999, over: 99_999_999, column: "numeric(10,3)" },
  { command: "create_keg_pool", path: ["depositCents"], max: INT_MAX, over: 99_999_999_999, column: "int" },
  { command: "update_keg_pool", path: ["perFillCents"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "create_purchase_order", path: ["lines", 0, "qtyOrdered"], max: 9_999_999_999.9999, over: 10_000_000_000, column: "numeric(14,4)" },
  { command: "upsert_material_contract", path: ["qtyCommitted"], max: 9_999_999_999.9999, over: 10_000_000_000, column: "numeric(14,4)" },
  { command: "upsert_vendor", path: ["leadTimeDays"], max: INT_MAX, over: INT_MAX + 1, column: "int" },
  { command: "schedule_packaging_run", path: ["outputs", 0, "qtyPlanned"], max: 9_999_999_999.99, over: 99_999_999_999, column: "numeric(12,2)" },
  { command: "close_packaging_run", path: ["outputs", 0, "qtyActual"], max: 9_999_999_999.99, over: 99_999_999_999, column: "numeric(12,2)" },
  { command: "get_late_packaging_plan", path: ["outputs", 0, "qtyActual"], max: 9_999_999_999.99, over: 99_999_999_999, column: "numeric(12,2)" },
  { command: "record_late_packaging", path: ["outputs", 0, "qtyActual"], max: 9_999_999_999.99, over: 99_999_999_999, column: "numeric(12,2)" },
];

/** Build a payload holding `value` at `path`; the other fields may be missing — only this path's issues are read. */
function payload(path: Case["path"], value: number): unknown {
  return path.reduceRight<unknown>((inner, key) => (typeof key === "number" ? [inner] : { [key]: inner }), value);
}

function rangeIssue(c: Case, value: number) {
  const parsed = getCommandDefinition(c.command)!.input.safeParse(payload(c.path, value));
  if (parsed.success) return undefined;
  return parsed.error.issues.find(
    (i) => JSON.stringify(i.path) === JSON.stringify(c.path) && (i.code === "too_big" || i.code === "too_small"),
  );
}

describe("command number inputs are bounded by their columns (#427)", () => {
  it.each(CASES)("$command $path rejects $over ($column)", (c) => {
    expect(rangeIssue(c, c.over)).toBeDefined();
  });
  it.each(CASES)("$command $path accepts $max ($column)", (c) => {
    expect(rangeIssue(c, c.max)).toBeUndefined();
  });
});

// #1482: a bound's message is shown to whoever sent the command, so it reads as
// an instruction with the limit, not zod's "Too big: expected number to be <=…".
it("says a number bound as an instruction", () => {
  const issue = (c: Case, value: number) => rangeIssue(c, value)?.message;
  expect(issue(CASES.find(c => c.path.includes("qtyOrdered"))!, 10_000_000_000)).toBe("Enter a number no greater than 9,999,999,999.9999.");
  expect(issue(CASES.find(c => c.path.includes("plannedBbl"))!, 0)).toBe("Enter a number greater than 0.");
  expect(issue(CASES.find(c => c.path.includes("leadTimeDays"))!, -1)).toBe("Enter a number of at least 0.");
});

describe("command quantities stay above zero once stored", () => {
  const messages = (command: string, path: Case["path"], value: number) => {
    const parsed = getCommandDefinition(command)!.input.safeParse(payload(path, value));
    return parsed.error!.issues.filter(i => JSON.stringify(i.path) === JSON.stringify(path)).map(i => i.message);
  };

  it.each([
    { command: "upsert_material_contract", path: ["qtyCommitted"], min: 0.0001, under: 0.00004, message: "Enter a quantity of at least 0.0001." },
    { command: "create_purchase_order", path: ["lines", 0, "qtyOrdered"], min: 0.0001, under: 0.00004, message: "Enter a quantity of at least 0.0001." },
    { command: "update_purchase_order", path: ["lines", 0, "qtyOrdered"], min: 0.0001, under: 0.00004, message: "Enter a quantity of at least 0.0001." },
    { command: "create_composed_format", path: ["components", 0, "qty"], min: 0.000001, under: 0.0000001, message: "Enter a quantity of at least 0.000001." },
    { command: "replace_format_components", path: ["components", 0, "qty"], min: 0.000001, under: 0.0000001, message: "Enter a quantity of at least 0.000001." },
    { command: "replace_format_bom", path: ["lines", 0, "qtyPerUnit"], min: 0.000001, under: 0.0000001, message: "Enter a quantity of at least 0.000001." },
    { command: "update_sku", path: ["batchShare"], min: 0.0001, under: 0.00001, message: "Enter a batch share of at least 0.0001 (0.01%)." },
    { command: "upsert_format", path: ["bblPerUnit"], min: 0.00000001, under: 0.000000001, message: "Enter a volume of at least 0.00000001 bbl." },
  ])("$command $path takes $min and refuses $under", ({ command, path, min, under, message }) => {
    expect(messages(command, path, min)).toEqual([]);
    expect(messages(command, path, under)).toEqual([message]);
  });

  it.each([
    ["schedule_packaging_run", "qtyPlanned"], ["get_late_packaging_plan", "qtyActual"], ["record_late_packaging", "qtyActual"],
    ["record_historical_packaging_run", "qty"], ["close_packaging_run", "qtyActual"], ["correct_packaging_run_outputs", "qtyActual"],
  ])("%s takes package units to two decimals and refuses a third", (command, field) => {
    for (const qty of [0.01, 1.15, 480, 9_999_999_999.99]) expect(messages(command, ["outputs", 0, field], qty)).toEqual([]);
    for (const qty of [0.004, 1.005]) expect(messages(command, ["outputs", 0, field], qty)).toEqual(["Enter package units with at most two decimal places."]);
  });

  it("upsert_format takes the same serving sizes as the Pour form, with its message", () => {
    for (const ounces of [0.0001, 16, 999.9999]) expect(messages("upsert_format", ["ounces"], ounces)).toEqual([]);
    for (const ounces of [0, 0.00004, 999.99995, 1000]) expect(messages("upsert_format", ["ounces"], ounces)).toEqual([pourOuncesError(String(ounces))]);
  });
});

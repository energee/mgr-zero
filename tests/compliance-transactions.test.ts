// tests/compliance-transactions.test.ts — the CSV of every transaction behind a
// compliance report (#2527). Its rows must add up to every figure it covers, in
// barrels, on a live period and on a filed one.
import { beforeAll, describe, expect, it } from "vitest";
import { channelId, ins, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { monthlyComplianceAugust } from "./fixtures/monthly-compliance";
import { runCommand } from "@/lib/commands/registry";
import type { Report, ReportTransactions } from "@/lib/commands/compliance";
import { parseCsv } from "@/lib/import-csv";
import { reportTransactionsCsv } from "@/lib/mgr/report-transactions-export";
import { toMonthlyComplianceViewProps } from "@/lib/mgr/monthly-compliance-view";
import "@/lib/commands/all";

const PERIOD = { jurisdiction: "TTB", periodStart: "2026-01-01", periodEnd: "2026-01-31" };
type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
type Row = Record<"counts_on" | "report_line" | "class" | "in_or_out" | "movement" | "beer" | "package" | "quantity" | "barrels" | "state" | "document" | "customer", string>;

const transactions = (ctx: Ctx, period = PERIOD) => runCommand("list_compliance_transactions", period, ctx) as Promise<ReportTransactions>;
const report = (ctx: Ctx, period = PERIOD) => runCommand("generate_compliance_report", period, ctx) as Promise<Report>;

/** The file as a spreadsheet reads it. */
async function download(ctx: Ctx, period = PERIOD): Promise<Row[]> {
  const { headers, rows } = parseCsv(reportTransactionsCsv(await transactions(ctx, period))!);
  return rows.map(cells => Object.fromEntries(headers.map((header, i) => [header, cells[i]])) as Row);
}
const barrels = (rows: Row[]) => rows.reduce((sum, row) => sum + Number(row.barrels), 0);

/** Every figure on the page that the file covers, by the name the page prints, must be the sum of its rows. */
function expectRowsAddUp(rows: Row[], figures: Report["figures"]) {
  const model = toMonthlyComplianceViewProps({
    monthLabel: "January 2026", timeZone: "America/New_York", today: "2026-12-29", losses: [], report: { figures, warnings: [] },
  });
  const printed = [
    { title: "Packaged", bbl: model.packaged },
    ...model.formFigures.filter(figure => figure.key !== "beerProduced"),
    ...model.removals,
  ];
  for (const { title, bbl } of printed) {
    expect(barrels(rows.filter(row => row.report_line === title)), title).toBeCloseTo(parseFloat(bbl), 8);
  }
  for (const [title, , inBbl, outBbl] of model.lines) {
    const cell = (side: string) => barrels(rows.filter(row => row.class === title && row.in_or_out === side));
    expect(cell("In"), `${title} In`).toBeCloseTo(Number(inBbl), 8);
    expect(cell("Out"), `${title} Out`).toBeCloseTo(Number(outBbl), 8);
  }
  // No row claims a line the page does not print, unless its rows net to nothing.
  const titles = new Set([...printed.map(figure => figure.title), "Class table", "Not on the report"]);
  for (const line of new Set(rows.map(row => row.report_line).filter(line => !titles.has(line)))) {
    expect(barrels(rows.filter(row => row.report_line === line)), line).toBeCloseTo(0, 8);
  }
}

describe("compliance transactions download (#2527)", () => {
  let owner: Ctx, sales: Ctx, breweryId: string;

  beforeAll(async () => {
    const brewery = await makeBrewery();
    breweryId = brewery.id;
    owner = await makeStaffCtx(breweryId, "admin");
    sales = await makeStaffCtx(breweryId, "sales");
    const cans = await seedCatalog(breweryId, { product: "=Copper Kite", format: "Case (24)", bblPerUnit: 0.07258065 });
    const kegs = await seedCatalog(breweryId, { product: "Night Ferry", format: "Sixth barrel", packageType: "keg", bblPerUnit: 0.16666667 });
    const bottles = await seedCatalog(breweryId, { product: "Salt Marsh", format: "Bottle case", packageType: "bottle", bblPerUnit: 0.0483871 });
    const warehouse = await seedLocation(breweryId, { name: "Main warehouse" });
    const customer = await seedCustomer(breweryId, { name: "Ridgeline Taproom" });
    const [taproom, exportChannel] = [await channelId(breweryId, "Taproom"), await channelId(breweryId, "Export")];

    const order = await ins("orders", { brewery_id: breweryId, order_no: 41, kind: "wholesale", status: "shipped", customer_id: customer.customerId, ship_to_id: customer.shipToId, sale_channel_id: customer.saleChannelId, from_location_id: warehouse.id, created_by: owner.userId });
    const memo = await ins("invoices", { brewery_id: breweryId, invoice_no: 7, kind: "credit_memo", customer_id: customer.customerId, issued_on: "2026-01-20" });
    const run = await ins("packaging_runs", { brewery_id: breweryId, run_no: 3, brand_id: cans.brandId, planned_on: "2026-01-05", created_by: owner.userId });

    const base = { brewery_id: breweryId, location_id: warehouse.id, bin_id: warehouse.binId, created_by: owner.userId };
    const can = { ...base, sku_id: cans.skuId }, keg = { ...base, sku_id: kegs.skuId }, bottle = { ...base, sku_id: bottles.skuId };
    const sale = { type: "sale_removal", sale_channel_id: customer.saleChannelId, tax_treatment: "taxable", ref: order.id };
    const soldToPa = crypto.randomUUID(), backIn = crypto.randomUUID(), overage = crypto.randomUUID();
    const rows = [
      // Before the period: stock on hand, and a count typed in during January that counts on December 31.
      { ...can, type: "opening_balance", qty: 101, occurred_on: "2025-12-01" },
      { ...keg, type: "opening_balance", qty: 31, occurred_on: "2025-12-01" },
      { ...bottle, type: "opening_balance", qty: 53, occurred_on: "2025-12-01" },
      { ...can, type: "adjustment", qty: 5, occurred_on: "2025-12-31", created_at: "2026-01-02T15:00:00Z" },
      // Into finished goods.
      { ...can, type: "production_in", qty: 47, occurred_on: "2026-01-05", ref: run.id },
      { ...bottle, type: "opening_balance", qty: 7, occurred_on: "2026-01-06" },
      { ...can, id: overage, type: "adjustment", qty: 3, occurred_on: "2026-01-07" },
      { ...can, type: "adjustment", qty: -3, occurred_on: "2026-01-08", compensates_id: overage },
      { ...keg, type: "adjustment", qty: 2, occurred_on: "2026-01-09" },
      // Out: sold in and out of state, exported, moved in bond, poured, and every other class.
      { ...can, ...sale, id: soldToPa, qty: -11, occurred_on: "2026-01-10", dest_state: "PA" },
      { ...keg, ...sale, qty: -7, occurred_on: "2026-01-11", dest_state: "OH" },
      { ...can, ...sale, qty: -5, occurred_on: "2026-01-12", dest_country: "JP", sale_channel_id: exportChannel, tax_treatment: "export" },
      { ...keg, ...sale, qty: -1, occurred_on: "2026-01-12", dest_state: "NY", tax_treatment: "transfer_in_bond" },
      { ...keg, type: "depletion", qty: -4, occurred_on: "2026-01-13", sale_channel_id: taproom, tax_treatment: "taxable" },
      { ...can, type: "loss", qty: -1, occurred_on: "2026-01-14" },
      { ...bottle, type: "destruction", qty: -2, occurred_on: "2026-01-14" },
      { ...can, type: "sample", qty: -1, occurred_on: "2026-01-15", dest_state: "PA" },
      { ...bottle, type: "festival_removal", qty: -3, occurred_on: "2026-01-16", dest_state: "PA" },
      { ...bottle, type: "adjustment", qty: -1, occurred_on: "2026-01-17" },
      // A return, half of it damaged.
      { ...can, id: backIn, type: "return_in", qty: 2, occurred_on: "2026-01-20", source_movement_id: soldToPa, ref: memo.id },
      { ...can, type: "loss", qty: -2, occurred_on: "2026-01-20", source_movement_id: backIn, ref: memo.id },
      // Entered in February, counted in January.
      { ...can, type: "production_in", qty: 13, occurred_on: "2026-01-31", created_at: "2026-02-10T15:00:00Z", ref: run.id },
      // A move changes no figure.
      { ...keg, type: "taproom_transfer", qty: -2, occurred_on: "2026-01-21" },
      { ...keg, type: "taproom_transfer", qty: 2, occurred_on: "2026-01-21" },
      // After the period.
      { ...can, ...sale, qty: -9, occurred_on: "2026-02-01", dest_state: "PA" },
    ];
    insertFixture("inventory_movements", rows.map(row => ({ id: crypto.randomUUID(), created_at: "2026-01-15T17:00:00Z", ...row })));

    // Cellar removals: a loss, part of it reported again as beer poured from the tank.
    const vessel = await runCommand("upsert_vessel", { name: "FV1", kind: "fermenter", capacityBbl: 20 }, owner) as { id: string };
    const batch = await runCommand("schedule_batch", { intendedBrandId: kegs.brandId, plannedOn: "2026-01-02", plannedBbl: 10 }, owner) as { id: string };
    const brewed = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: "2026-01-02", initialBbl: 10, actuals: [], confirmEmpty: true }, owner) as { occupancy: { id: string } };
    const [lost] = insertFixture<{ id: string }>("volume_adjustments", { brewery_id: breweryId, occupancy_id: brewed.occupancy.id, bbl: -0.337, reason: "loss", removal_class: "loss", occurred_on: "2026-01-18", created_by: owner.userId });
    await runCommand("reattribute_loss", { adjustmentId: lost.id, bbl: "0.12345678", classification: "taproom" }, owner);
  }, 30_000);

  it("adds up to every covered figure, with rounding as its own rows", async () => {
    const { figures } = await report(owner);
    expect(figures).toMatchObject({ balances: true });
    // Every line this file covers is in the fixture.
    expect(Object.keys(figures.removals).sort()).toEqual(["destruction", "export", "festival_removal", "loss", "sample", "taxable", "transfer_in_bond"]);
    for (const key of ["packaged", "returnedToBrewery", "countOverage", "openingStock", "countShortage"] as const) expect(figures[key], key).toBeGreaterThan(0);
    const rows = await download(owner);
    expectRowsAddUp(rows, figures);

    // Without the rounding rows the ledger still agrees to 0.01 for each package class and the cellar.
    const ledger = rows.filter(row => row.movement !== "Rounding on the report");
    expect(ledger.length).toBeLessThan(rows.length);
    expect(barrels(ledger.filter(row => row.report_line === "Taxpaid removals")))
      .toBeCloseTo(11 * 0.07258065 + 7 * 0.16666667 + 4 * 0.16666667 + 0.12345678, 8);
    for (const row of rows) if (row.movement === "Rounding on the report") expect(Math.abs(Number(row.barrels))).toBeLessThan(0.04);

    // Taxpaid by state is the state column of the same rows.
    for (const [state, bbl] of Object.entries(figures.byState)) {
      expect(barrels(ledger.filter(row => row.report_line === "Taxpaid removals" && row.movement === "Sale removal" && row.state === state))).toBeCloseTo(bbl, 2);
    }
    // The cellar breakdown is the Cellar rows.
    for (const [kind, movement] of [["loss", "Loss"], ["taproom", "Taproom"]] as const) {
      expect(barrels(ledger.filter(row => row.class === "Cellar" && row.movement === movement))).toBeCloseTo(figures.cellarRemovals[kind], 8);
    }
  });

  it("dates each row on the day it counts and leaves out other periods", async () => {
    const rows = (await download(owner)).filter(row => row.counts_on);
    expect(rows.every(row => row.counts_on >= "2026-01-01" && row.counts_on <= "2026-01-31")).toBe(true);
    expect(rows.filter(row => row.counts_on === "2026-01-31")).toEqual([expect.objectContaining({ report_line: "Packaged", quantity: "13" })]);
    expect(rows.map(row => row.counts_on)).toEqual(rows.map(row => row.counts_on).toSorted());
  });

  it("names beers, packages, documents and customers, never a database ID", async () => {
    const rows = await download(owner);
    const on = (day: string, movement: string) => rows.find(row => row.counts_on === day && row.movement === movement);
    // A name that starts like a formula is kept as text.
    expect(on("2026-01-10", "Sale removal")).toEqual({
      counts_on: "2026-01-10", report_line: "Taxpaid removals", class: "Cans", in_or_out: "Out", movement: "Sale removal",
      beer: "'=Copper Kite", package: "Case (24)", quantity: "11", barrels: "0.79838715", state: "PA", document: "ORD-0041", customer: "Ridgeline Taproom",
    });
    expect(on("2026-01-05", "Production in")).toMatchObject({ document: "RUN-0003", customer: "" });
    expect(on("2026-01-20", "Return in")).toMatchObject({ report_line: "Returned to brewery", in_or_out: "In", document: "CM-0007", customer: "Ridgeline Taproom" });
    expect(on("2026-01-20", "Loss")).toMatchObject({ report_line: "Losses", document: "CM-0007" });
    expect(on("2026-01-18", "Loss")).toMatchObject({ class: "Cellar", beer: "Night Ferry", package: "", quantity: "", barrels: "0.337", document: expect.stringMatching(/^B-\d{4}$/) });
    // A reversal takes its original off the same line.
    expect(on("2026-01-08", "Adjustment")).toMatchObject({ report_line: "Count overage", quantity: "-3", barrels: "-0.21774195" });
    expect(rows.filter(row => row.movement === "Taproom transfer").map(row => row.report_line)).toEqual(["Not on the report", "Not on the report"]);
    expect(JSON.stringify(rows)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("is Admin only, in MGR and at the database, and never another brewery's", async () => {
    await expect(transactions(sales)).rejects.toMatchObject({ status: 403 });
    const args = { p_brewery: breweryId, p_jurisdiction: "TTB", p_start: PERIOD.periodStart, p_end: PERIOD.periodEnd };
    expect((await sales.db.rpc("list_compliance_transactions", args)).error?.code).toBe("42501");
    expect((await owner.db.rpc("list_compliance_transactions", args)).error).toBeNull();
    const outsider = await makeStaffCtx((await makeBrewery()).id, "admin");
    expect((await outsider.db.rpc("list_compliance_transactions", args)).error?.code).toBe("42501");
    const empty = await transactions(outsider);
    expect(empty.rows).toEqual([]);
    expect(reportTransactionsCsv(empty)).toBeNull();
  });

  it("follows the filed figures, and says so when the records changed after filing", async () => {
    const filed = await runCommand("file_compliance_report", PERIOD, owner) as { figures: Report["figures"] };
    const unchanged = await download(owner);
    expectRowsAddUp(unchanged, filed.figures);
    expect(unchanged.map(row => row.movement)).not.toContain("Differs from the filed report");

    // No command can date a movement into a filed period, so change the ledger beneath it.
    const [sample] = sql(`select sku_id || '|' || location_id || '|' || bin_id from inventory_movements where brewery_id='${breweryId}' and type='sample'`, true);
    const [skuId, locationId, binId] = sample.split("|");
    insertFixture("inventory_movements", { brewery_id: breweryId, sku_id: skuId, location_id: locationId, bin_id: binId, created_by: owner.userId, type: "sample", qty: -4, dest_state: "PA", occurred_on: "2026-01-28" });
    const changed = await download(owner);
    expectRowsAddUp(changed, filed.figures);
    expect(changed.filter(row => row.movement === "Differs from the filed report").map(row => [row.report_line, row.class, row.in_or_out, row.barrels])).toEqual(expect.arrayContaining([
      ["Samples", "", "", "-0.29"], ["Class table", "Cans", "Out", "-0.29"],
    ]));
  });
});

it("downloads every row of a period past the 1,000-row read limit", async () => {
  const brewery = await makeBrewery();
  const ctx = await makeStaffCtx(brewery.id, "admin");
  const { skuId } = await seedCatalog(brewery.id, { bblPerUnit: 0.07258065 });
  const location = await seedLocation(brewery.id);
  insertFixture("inventory_movements", Array.from({ length: 1203 }, (_, i) => ({
    brewery_id: brewery.id, sku_id: skuId, location_id: location.id, bin_id: location.binId, created_by: ctx.userId,
    type: "production_in", qty: 1 + i % 3, occurred_on: "2026-01-09",
  })));
  const rows = await download(ctx);
  expect(rows.filter(row => row.movement === "Production in")).toHaveLength(1203);
  expectRowsAddUp(rows, (await report(ctx)).figures);
});

it("writes a tiny amount as a plain decimal", () => {
  const { figures } = monthlyComplianceAugust.report;
  const csv = reportTransactionsCsv({ figures: { ...figures, removals: { loss: 0 } }, filedFigures: null, rows: [{
    countsOn: "2026-08-04", line: "loss", class: "can", side: "out", type: "loss", beer: "Copper Kite", package: "Case (24)", qty: 1, bbl: 0.0000003, state: null, document: null, customer: null,
  }] })!;
  expect(csv).toContain('"1","0.0000003"');
  expect(csv).toContain('"","Losses","","","Rounding on the report","","","","-0.0000003"');
  expect(csv).not.toMatch(/\de-\d/);
});

it("claims no difference on a figure the filed report did not have yet", () => {
  const { figures } = monthlyComplianceAugust.report;
  // Stored as JSON, so an older snapshot has no key for a figure added later.
  const filedFigures = JSON.parse(JSON.stringify({ ...figures, countShortage: undefined, removals: { ...figures.removals, taxable: 41.3 } }));
  expect(filedFigures).not.toHaveProperty("countShortage");
  const csv = reportTransactionsCsv({ figures, filedFigures, rows: [] })!;
  expect(csv.split("\r\n").filter(line => line.includes("Differs from the filed report"))).toEqual([
    '"","Taxpaid removals","","","Differs from the filed report","","","","0.1","","",""',
  ]);
});

it("refuses a period that starts before the books opened, as the report does", async () => {
  const brewery = await makeBrewery();
  const ctx = await makeStaffCtx(brewery.id, "admin");
  await runCommand("set_books_opened_on", { booksOpenedOn: "2026-01-15" }, ctx);
  await expect(transactions(ctx)).rejects.toThrow(/before the books opened/);
});

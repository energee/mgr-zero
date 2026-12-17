// What each packaging date needs in labels (docs/plans/label-orders.md, Task 9):
// public.label_needs and the list_label_needs query. One row per date and
// beer: the labels the date's open runs plan, how many are left to order once
// stock, sent orders and earlier dates are counted, any draft for the date, the
// oldest open order, and the order-by date from the label vendor's lead time.
// Every date comes from the database's current_date through add_business_days.
import { describe, expect, it } from "vitest";
import { admin, ins, makeStaffCtx, seedCatalog, seedLocation, seedMovement, sql } from "./helpers";
import { fixture, labelledCases, labelOf, saveLabel, type Fixture } from "./label-fixture";
import { runCommand } from "@/lib/commands/registry";
import { poNo } from "@/lib/mgr/doc-no";
import "@/lib/commands/all";

const businessDay = (n: number) => sql(`select public.add_business_days(current_date, ${n})::text`, true)[0];

/** Lantern, a brand with a keg SKU; labelledCases adds its can formats. */
const lantern = (f: Fixture) => seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern keg", packageType: "keg", bblPerUnit: 0.5 });

async function needs(f: Fixture) {
  const rows = await f.owner.db.from("label_needs").select("*").eq("brewery_id", f.brewery.id).order("planned_on");
  expect(rows.error).toBeNull();
  return rows.data ?? [];
}

const scheduleCases = (f: Fixture, brandId: string, skuId: string, cases: number, plannedOn: string) =>
  runCommand("schedule_packaging_run", { brandId, plannedOn, outputs: [{ skuId, qtyPlanned: cases }] }, f.owner) as Promise<{ id: string }>;

/** A purchase order of `qty` labels to the label vendor, left a draft unless `send`. */
async function labelOrder(f: Fixture, labelId: string, qty: number, o: { expectedOn?: string; send?: boolean } = {}) {
  const po = await runCommand("create_purchase_order", { vendorId: f.vendorId, expectedOn: o.expectedOn, lines: [{ materialId: labelId, qtyOrdered: qty }] }, f.owner) as { id: string };
  if (o.send) await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, f.owner);
  return po.id;
}

/** Lantern on two dates: 20 Cases (480 labels), then 14 Cases (336 labels). */
async function twoDates(f: Fixture) {
  const brand = await lantern(f);
  const [first, second] = [businessDay(10), businessDay(15)];
  const labelled = await labelledCases(f, brand.brandId, 20, first);
  await scheduleCases(f, brand.brandId, labelled.caseSkuId, 14, second);
  return { ...labelled, brandId: brand.brandId, first, second };
}

describe("label needs per packaging date", () => {
  it("needs 3,264 labels for one run of 136 Cases, ordered by the vendor's lead time", async () => {
    const f = await fixture();
    const update = await admin.from("vendors").update({ lead_time_days: 5 }).eq("id", f.vendorId);
    if (update.error) throw update.error;
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);

    expect(await needs(f)).toEqual([{
      brewery_id: f.brewery.id, planned_on: plannedOn, material_id: labelId, brand_id: brand.brandId,
      qty_needed: 3264, qty_through: 3264, on_hand: 0, on_order: 0, qty_to_order: 3264,
      qty_drafted: 0, draft_po_id: null, open_po_id: null, order_by: businessDay(5),
    }]);
  });

  it("orders 480 and 336 for two dates with nothing in stock", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    expect((await needs(f)).map((r) => [r.planned_on, r.qty_needed, r.qty_through, r.qty_to_order]))
      .toEqual([[t.first, 480, 480, 480], [t.second, 336, 816, 336]]);
  });

  it("orders 0 and 336 once the first date's order is sent", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const sent = await labelOrder(f, t.labelId, 480, { expectedOn: t.first, send: true });
    expect((await needs(f)).map((r) => [r.planned_on, r.on_order, r.qty_to_order, r.open_po_id]))
      .toEqual([[t.first, 480, 0, sent], [t.second, 480, 336, sent]]);
  });

  it("orders nothing for either date with 4,800 on hand", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: t.labelId, locationId: shelf.id, binId: shelf.binId, qty: 4800, createdBy: f.owner.userId });
    expect((await needs(f)).map((r) => [r.planned_on, r.on_hand, r.qty_to_order])).toEqual([[t.first, 4800, 0], [t.second, 4800, 0]]);
  });

  it("orders nothing for a run moved to a later date after its order was sent", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const { labelId, run } = await labelledCases(f, brand.brandId, 136, businessDay(10));
    const sent = await labelOrder(f, labelId, 3264, { expectedOn: businessDay(10), send: true });
    await runCommand("reschedule_packaging_run", { runId: run.id, plannedOn: businessDay(15) }, f.owner);

    expect((await needs(f)).map((r) => [r.planned_on, r.qty_needed, r.qty_to_order, r.open_po_id]))
      .toEqual([[businessDay(15), 3264, 0, sent]]);
  });

  it("shows a draft's 3,168 beside the 3,264 still to order, since a draft orders nothing yet", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    const draft = await labelOrder(f, labelId, 3168, { expectedOn: plannedOn });

    expect(await needs(f)).toEqual([expect.objectContaining({ qty_drafted: 3168, qty_to_order: 3264, draft_po_id: draft, open_po_id: null })]);
  });

  it("has no order-by date when the label vendor has no lead time", async () => {
    const f = await fixture();
    const update = await admin.from("vendors").update({ lead_time_days: null }).eq("id", f.vendorId);
    if (update.error) throw update.error;
    const brand = await lantern(f);
    await labelledCases(f, brand.brandId, 136, businessDay(10));
    expect(await needs(f)).toEqual([expect.objectContaining({ qty_needed: 3264, order_by: null })]);
  });

  it("keeps a row with an unknown need, never zero, for a can format with no cans per case", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const brand = await lantern(f);
    await scheduleCases(f, brand.brandId, await looseCan(f, brand.brandId), 100, businessDay(10));

    expect(await needs(f)).toEqual([expect.objectContaining({
      material_id: await labelOf(brand.brandId), qty_needed: null, qty_to_order: null,
    })]);
  });

  it("leaves a date's need unknown when a Case run and a loose-can run of the beer share it", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    await scheduleCases(f, t.brandId, await looseCan(f, t.brandId), 100, t.first);
    expect((await needs(f)).map((r) => [r.planned_on, r.qty_needed])).toEqual([[t.first, null], [t.second, 336]]);
  });

  it("leaves a later date's running total and order unknown after an unknown date, since that run may use the stock first", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const { labelId } = await labelledCases(f, brand.brandId, 14, businessDay(15));
    await scheduleCases(f, brand.brandId, await looseCan(f, brand.brandId), 100, businessDay(10));
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: labelId, locationId: shelf.id, binId: shelf.binId, qty: 500, createdBy: f.owner.userId });

    expect((await needs(f)).map((r) => [r.planned_on, r.qty_needed, r.qty_through, r.qty_to_order]))
      .toEqual([[businessDay(10), null, null, null], [businessDay(15), 336, null, null]]);
  });
});

/** A can format with no cans per case, and the beer's SKU of it. */
async function looseCan(f: Fixture, brandId: string) {
  const loose = await ins("formats", { brewery_id: f.brewery.id, name: "Loose can", basis: "packaged", package_type: "can", bbl_per_unit: 0.004 });
  const sku = await ins("skus", { brewery_id: f.brewery.id, brand_id: brandId, format_id: loose.id, name: "Lantern loose can" });
  return sku.id;
}

describe("list_label_needs", () => {
  it("lets a brewer read a date holding both a draft and an earlier sent order, each by its own number", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const sent = await labelOrder(f, t.labelId, 480, { expectedOn: t.first, send: true });
    const draft = await labelOrder(f, t.labelId, 336, { expectedOn: t.second });
    const numbers = await admin.from("purchase_orders").select("id, po_no").in("id", [sent, draft]);
    if (numbers.error) throw numbers.error;
    const number = (id: string) => poNo(numbers.data.find((po) => po.id === id)?.po_no ?? null);
    const brewer = await makeStaffCtx(f.brewery.id, "brewer");

    const rows = await runCommand("list_label_needs", {}, brewer) as Record<string, unknown>[];
    expect(rows.find((r) => r.planned_on === t.second)).toMatchObject({
      brand_id: t.brandId, brandName: "Lantern", brandAlias: null, qty_needed: 336, qty_drafted: 336, qty_to_order: 336,
      draft_po_id: draft, draftPoNumber: number(draft), open_po_id: sent, openPoNumber: number(sent),
    });
  });
});

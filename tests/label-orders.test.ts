// What each packaging date needs in labels (docs/plans/label-orders.md):
// public.label_needs and the list_label_needs query. One row per date and
// beer: the labels the date's open runs plan, how many are left to order once
// stock, sent orders and earlier dates are counted, any draft for the date, the
// first contributing order, and the order-by date from the label vendor's lead time.
// Then draft_label_order: one date's labels as a draft order to the label
// vendor, priced per label or at the quantity break. Last, how the drafted order
// reads: each line named from its beer's current name. Every date comes from the
// database's current_date through add_business_days.
import { afterEach, describe, expect, it } from "vitest";
import { admin, closePgSessions, ins, makeBrewery, makeStaffCtx, pgSession, seedCatalog, seedLocation, seedMovement, sql, staffSession } from "./helpers";
import { fixture, labelledCases, labelOf, saveLabel, setLabel, type Fixture } from "./label-fixture";
import { runCommand } from "@/lib/commands/registry";
import { poNo } from "@/lib/mgr/doc-no";
import { draftEmail } from "@/lib/mgr/po-email";
import { poLineDetail, poLineTitle } from "@/lib/mgr/receive-po-view";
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
      available: 0, warning_po_id: null, warning_expected_on: null, due: false, late: false,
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
      .toEqual([[t.first, 480, 0, sent], [t.second, 480, 336, null]]);
  });

  it.each([
    [9, 0, 216], [10, 0, 216], [12, 480, 0], [16, 480, 336], [null, 480, 336],
  ] as const)("allocates a 600-label shipment due on business day %s only once it can arrive", async (offset, first, second) => {
    const f = await fixture();
    const t = await twoDates(f);
    const expectedOn = offset === null ? undefined : businessDay(offset);
    const sent = await labelOrder(f, t.labelId, 600, { expectedOn, send: true });
    const rows = await needs(f);
    expect(rows.map(r => r.qty_to_order)).toEqual([first, second]);
    expect(rows[0]).toMatchObject(first
      ? { warning_po_id: sent, warning_expected_on: expectedOn ?? null, open_po_id: null }
      : { warning_po_id: null, open_po_id: sent });
  });

  it.each([10, 15])("counts a partial receipt now and only its balance on day %i", async offset => {
    const f = await fixture();
    const t = await twoDates(f);
    const poId = await labelOrder(f, t.labelId, 600, { expectedOn: businessDay(offset), send: true });
    const wh = await seedLocation(f.brewery.id);
    const poLineId = sql(`select id from public.purchase_order_lines where po_id='${poId}'`)[0];
    await runCommand("receive_purchase_order", {
      poId, locationId: wh.id, binId: wh.binId, receivedOn: businessDay(0), lines: [{ poLineId, qtyCounted: 200 }],
    }, f.owner);
    expect((await needs(f)).map(r => r.qty_to_order)).toEqual(offset === 10 ? [0, 216] : [280, 0]);
  });

  it("does not charge an earlier shortage to a later delivery, including on the draft", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    await labelOrder(f, t.labelId, 400, { expectedOn: t.second, send: true });
    await runCommand("reschedule_packaging_run", { runId: t.run.id, plannedOn: businessDay(8) }, f.owner);
    const { purchaseOrderId } = await draftLabels(f, businessDay(8));
    expect(await linesOf(purchaseOrderId)).toEqual({ [t.labelId]: [480, 8.25] });
    await expect(draftLabels(f, t.second)).rejects.toThrow("nothing to order");
  });

  it("names the first delivery still contributing after earlier runs use up a PO", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const first = await labelOrder(f, t.labelId, 480, { expectedOn: t.first, send: true });
    const second = await labelOrder(f, t.labelId, 336, { expectedOn: t.second, send: true });
    expect((await needs(f)).map(r => r.open_po_id)).toEqual([first, second]);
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

  // A draft follows its own expected date, not the run: moving the run leaves
  // the draft on the old date and offers the new date an order again.
  it("offers a run moved after its label order was drafted an order again on the new date", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const { run } = await labelledCases(f, brand.brandId, 136, businessDay(10));
    await draftLabels(f, businessDay(10));
    await runCommand("reschedule_packaging_run", { runId: run.id, plannedOn: businessDay(11) }, f.owner);

    expect((await needs(f)).map((r) => [r.planned_on, r.qty_needed, r.qty_to_order, r.draft_po_id]))
      .toEqual([[businessDay(11), 3264, 3264, null]]);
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
    expect(await needs(f)).toEqual([expect.objectContaining({ qty_needed: 3264, order_by: null, due: false, late: false })]);
  });

  it("changes from due to late at brewery midnight, not UTC midnight", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const day = sql("select (now() at time zone 'Pacific/Honolulu')::date", true)[0];
    const vendor = await admin.from("vendors").update({ lead_time_days: 0 }).eq("id", f.vendorId);
    if (vendor.error) throw vendor.error;
    await labelledCases(f, brand.brandId, 20, day);
    for (const timezone of ["Pacific/Honolulu", "Pacific/Kiritimati"]) {
      const update = await admin.from("breweries").update({ timezone }).eq("id", f.brewery.id);
      if (update.error) throw update.error;
      expect(await needs(f)).toMatchObject([{ due: true, late: timezone === "Pacific/Kiritimati" }]);
    }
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

  it("counts the labels of a case built from smaller packages, and of the beer's later dates", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const { fourPackSkuId } = await labelledCases(f, brand.brandId, 10, businessDay(15));
    const fourPack = await admin.from("skus").select("format_id").eq("id", fourPackSkuId).single().throwOnError();
    const twelve = await runCommand("create_composed_format", { name: "Twelve Pack", packageType: "can", components: [{ childFormatId: fourPack.data.format_id, qty: 3 }] }, f.owner) as { id: string };
    const sku = await runCommand("create_sku", { brandId: brand.brandId, formatId: twelve.id }, f.owner) as { id: string };
    await scheduleCases(f, brand.brandId, sku.id, 5, businessDay(10));
    expect((await needs(f)).map((r) => [r.planned_on, r.qty_needed, r.qty_to_order]))
      .toEqual([[businessDay(10), 60, 60], [businessDay(15), 240, 240]]);
    const runs = await runCommand("list_packaging_runs", {}, f.owner) as { planned: { unit: string; qty: number }[] }[];
    expect(runs[0].planned).toEqual([expect.objectContaining({ unit: "case", qty: 5 })]);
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
    const sent = await labelOrder(f, t.labelId, 580, { expectedOn: t.first, send: true });
    const draft = await labelOrder(f, t.labelId, 336, { expectedOn: t.second });
    const numbers = await admin.from("purchase_orders").select("id, po_no").in("id", [sent, draft]);
    if (numbers.error) throw numbers.error;
    const number = (id: string) => poNo(numbers.data.find((po) => po.id === id)?.po_no ?? null);
    const brewer = await makeStaffCtx(f.brewery.id, "brewer");

    const rows = await runCommand("list_label_needs", {}, brewer) as Record<string, unknown>[];
    expect(rows.find((r) => r.planned_on === t.second)).toMatchObject({
      brand_id: t.brandId, brandName: "Lantern", brandAlias: null, qty_needed: 336, qty_drafted: 336, qty_to_order: 236,
      draft_po_id: draft, draftPoNumber: number(draft), open_po_id: sent, openPoNumber: number(sent),
    });
  });

  it("has no rows once the label vendor is cleared, though a tracked beer is on an open can run", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    await labelledCases(f, brand.brandId, 136, businessDay(10));
    await saveLabel(f, null, null);

    expect(await runCommand("list_label_needs", {}, f.owner)).toEqual([]);
  });
});

/** "December 23, 2026" for "2026-12-23", built apart from the SQL's to_char. */
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Four beers on one date: 132, 132, 153 and 136 Cases, so 3,168, 3,168, 3,672 and 3,264 labels (13,272). */
async function fourBeers(f: Fixture, plannedOn: string) {
  const lanternBrand = await lantern(f);
  const first = await labelledCases(f, lanternBrand.brandId, 132, plannedOn);
  const labels: Record<string, number> = { [first.labelId]: 3168 };
  for (const [name, cases, qty] of [["Bird #3", 132, 3168], ["Harbor IV", 153, 3672], ["Beacon", 136, 3264]] as const) {
    const brand = await seedCatalog(f.brewery.id, { product: name, sku: `${name} keg`, packageType: "keg", bblPerUnit: 0.5 });
    const sku = await ins("skus", { brewery_id: f.brewery.id, brand_id: brand.brandId, format_id: first.caseFormatId, name: `${name} Case` });
    await scheduleCases(f, brand.brandId, sku.id, cases, plannedOn);
    labels[await labelOf(brand.brandId) as string] = qty;
  }
  return labels;
}

const draftLabels = (f: Fixture, plannedOn: string, ctx = f.owner) =>
  runCommand("draft_label_order", { plannedOn }, ctx) as Promise<{ purchaseOrderId: string }>;

/** The draft's lines as material id → [labels, price per label]. */
async function linesOf(poId: string) {
  const lines = await admin.from("purchase_order_lines").select("material_id, qty_ordered, unit_cost_cents").eq("po_id", poId);
  if (lines.error) throw lines.error;
  return Object.fromEntries(lines.data.map((l) => [l.material_id, [Number(l.qty_ordered), Number(l.unit_cost_cents)]]));
}

const priced = (labels: Record<string, number>, price: number) =>
  Object.fromEntries(Object.entries(labels).map(([id, qty]) => [id, [qty, price]]));

/** The labels without one beer's, for a beer the draft leaves out. */
const without = (labels: Record<string, number>, id: string) =>
  Object.fromEntries(Object.entries(labels).filter(([key]) => key !== id));

describe("manual label drafts and vendor changes", () => {
  afterEach(closePgSessions);

  it.each([
    ["create", "draft"], ["update", "draft"], ["create", "settings"], ["update", "settings"],
  ] as const)("serializes %s with a vendor switch when %s saves first", async (operation, first) => {
    const f = await fixture();
    const t = await twoDates(f);
    const other = await ins("vendors", { brewery_id: f.brewery.id, name: "Beacon Press" });
    const ends = await ins("materials", { brewery_id: f.brewery.id, name: "Ends", category: "packaging", base_uom: "each", purchase_uom: "each" });
    const draft = await staffSession(f.owner.userId);
    const settings = await staffSession(f.owner.userId);
    const observer = await pgSession();
    const poId = operation === "update" ? await labelOrder(f, ends.id, 1, { expectedOn: t.first }) : null;
    const lines = JSON.stringify([{ material_id: ends.id, qty_ordered: 1 }, { material_id: t.labelId, qty_ordered: 480 }]);
    const save = () => poId
      ? draft.query("select public.update_purchase_order($1,$2,$3,$4,$5,$6)", [f.brewery.id, poId, f.vendorId, t.first, lines, crypto.randomUUID()])
      : draft.query("select public.create_purchase_order($1,$2,$3,null,$4,$5)", [f.brewery.id, f.vendorId, t.first, lines, crypto.randomUUID()]);
    const change = () => settings.query(
      "select public.set_brewery_operating_defaults($1,36,$2,null,$3,8250,true)", [f.brewery.id, crypto.randomUUID(), other.id],
    );
    const [winner, waiter] = first === "draft" ? [draft, settings] : [settings, draft];
    const { pid } = (await waiter.query("select pg_backend_pid() pid")).rows[0];
    await (first === "draft" ? save() : change());
    const waiting = (first === "draft" ? change() : save()).then(() => null, error => error);
    await expect.poll(async () => (await observer.query("select cardinality(pg_blocking_pids($1)) > 0 as blocked", [pid])).rows[0].blocked,
      { timeout: 3000 }).toBe(true);
    await winner.query("commit");
    expect(await waiting).toMatchObject({ code: "MG409", message: expect.stringContaining(first === "draft" ? "resolve draft PO-" : "label vendor changed") });
    await waiter.query("rollback");
    const [row] = await needs(f);
    if (first === "draft") {
      expect(row).toMatchObject({ qty_drafted: 480, draft_po_id: poId ?? expect.any(String) });
    } else {
      expect(row.draft_po_id).toBeNull();
      expect(sql(`select count(*) from public.purchase_order_lines where material_id='${t.labelId}'`)).toEqual(["0"]);
    }
  });
});

describe("draft_label_order", () => {
  it("drafts one date's four beers to the label vendor, expected that day, at the label price", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    const labels = await fourBeers(f, plannedOn);

    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    const po = await admin.from("purchase_orders").select("vendor_id, status, expected_on, note").eq("id", purchaseOrderId).single();
    expect(po.data).toEqual({ vendor_id: f.vendorId, status: "draft", expected_on: plannedOn, note: `Label order for packaging ${longDate(plannedOn)}` });
    expect(await linesOf(purchaseOrderId)).toEqual(priced(labels, 8.25));
    expect((await needs(f)).map((r) => r.draft_po_id)).toEqual([purchaseOrderId, purchaseOrderId, purchaseOrderId, purchaseOrderId]);
  });

  it("writes the lines in beer name order, so the order's page and email list them that way", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);

    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    const po = await runCommand("get_purchase_order", { poId: purchaseOrderId }, f.owner) as { lines: { material: { label_for: { name: string } | null } }[] };
    expect(po.lines.map((line) => line.material.label_for?.name)).toEqual(["Beacon", "Bird #3", "Harbor IV", "Lantern"]);
  });

  it("drafts a date already past its order-by date", async () => {
    const f = await fixture();
    const update = await admin.from("vendors").update({ lead_time_days: 20 }).eq("id", f.vendorId);
    if (update.error) throw update.error;
    const brand = await lantern(f);
    const plannedOn = businessDay(5);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    // String(null) is "null", which sorts after any date, so a missing order-by fails too.
    expect(String((await needs(f))[0].order_by) < sql("select current_date::text", true)[0]).toBe(true);

    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual({ [labelId]: [3264, 8.25] });
  });

  it("orders only what stock leaves short, and skips a beer it covers", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    const labels = await fourBeers(f, plannedOn);
    const [covered, partly] = Object.keys(labels);
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: covered, locationId: shelf.id, binId: shelf.binId, qty: 4000, createdBy: f.owner.userId });
    await seedMovement(f.brewery.id, { materialId: partly, locationId: shelf.id, binId: shelf.binId, qty: 168, createdBy: f.owner.userId });

    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual(priced(without({ ...labels, [partly]: 3000 }, covered), 8.25));
  });

  it("returns the same order for a second call with the same request id", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);
    const requestId = crypto.randomUUID();
    const first = await runCommand("draft_label_order", { plannedOn }, f.owner, { requestId, correlationId: requestId });
    const replay = await runCommand("draft_label_order", { plannedOn }, f.owner, { requestId, correlationId: requestId });

    expect(replay).toEqual(first);
    const pos = await admin.from("purchase_orders").select("id").eq("vendor_id", f.vendorId);
    expect(pos.data).toHaveLength(1);
  });

  it("refuses a second draft for the same date", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);
    await draftLabels(f, plannedOn);
    await expect(draftLabels(f, plannedOn)).rejects.toThrow("a label order is already drafted for that date");
  });

  it("keeps the existing draft visible and blocks changing its vendor", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    const other = await admin.from("vendors").insert({ brewery_id: f.brewery.id, name: "Beacon Press" }).select("id").single();
    if (other.error) throw other.error;
    const number = await admin.from("purchase_orders").select("po_no").eq("id", purchaseOrderId).single();
    if (number.error) throw number.error;
    const change = await setLabel(f, other.data.id, 8250);
    expect(change.error?.message).toContain(poNo(number.data.po_no));

    const rows = await runCommand("list_label_needs", {}, f.owner) as Record<string, unknown>[];
    expect(rows.map((r) => [r.planned_on, r.draft_po_id, r.draftPoNumber]))
      .toEqual(Array(4).fill([plannedOn, purchaseOrderId, poNo(number.data.po_no)]));
    await expect(draftLabels(f, plannedOn)).rejects.toThrow("a label order is already drafted for that date");
    const pos = await admin.from("purchase_orders").select("id").eq("brewery_id", f.brewery.id);
    expect(pos.data).toEqual([{ id: purchaseOrderId }]);
  });

  it("serializes simultaneous drafts even with different request IDs", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const results = await Promise.allSettled([draftLabels(f, t.first), draftLabels(f, t.first)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")?.reason.message).toContain("already drafted");
    const next = await draftLabels(f, t.second);
    expect(await linesOf(next.purchaseOrderId)).toEqual({ [t.labelId]: [336, 8.25] });
  });

  it("cannot strand a draft when a vendor switch races creation", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const other = await ins("vendors", { brewery_id: f.brewery.id, name: "Beacon Press" });
    const [draft, change] = await Promise.all([draftLabels(f, t.first), setLabel(f, other.id, 7500)]);
    const po = await admin.from("purchase_orders").select("vendor_id").eq("id", draft.purchaseOrderId).single();
    if (change.error) expect(change.error.message).toContain("resolve draft PO-");
    expect(po.data?.vendor_id).toBe(change.error ? f.vendorId : other.id);
    expect(await linesOf(draft.purchaseOrderId)).toEqual({ [t.labelId]: [480, change.error ? 8.25 : 7.5] });
  });

  it("keeps the date's draft when a different beer replaces the original run", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    const { purchaseOrderId } = await draftLabels(f, t.first);
    await runCommand("reschedule_packaging_run", { runId: t.run.id, plannedOn: t.second }, f.owner);
    const other = await seedCatalog(f.brewery.id, { product: "Beacon", sku: "Beacon keg", packageType: "keg", bblPerUnit: 0.5 });
    const sku = await ins("skus", { brewery_id: f.brewery.id, brand_id: other.brandId, format_id: t.caseFormatId, name: "Beacon Case" });
    await scheduleCases(f, other.brandId, sku.id, 10, t.first);
    expect((await needs(f))[0]).toMatchObject({ draft_po_id: purchaseOrderId, qty_drafted: 0, qty_to_order: 240 });
    await expect(draftLabels(f, t.first)).rejects.toThrow("already drafted");
  });

  it("counts old-vendor supply and drafts the remaining gap at the new price", async () => {
    const f = await fixture();
    const t = await twoDates(f);
    await labelOrder(f, t.labelId, 400, { expectedOn: t.first, send: true });
    const other = await ins("vendors", { brewery_id: f.brewery.id, name: "Beacon Press" });
    await saveLabel(f, other.id, 7500);
    const { purchaseOrderId } = await draftLabels(f, t.first);
    expect(await linesOf(purchaseOrderId)).toEqual({ [t.labelId]: [80, 7.5] });
    const po = await admin.from("purchase_orders").select("vendor_id").eq("id", purchaseOrderId).single();
    expect(po.data?.vendor_id).toBe(other.id);
  });

  it("refuses with no label vendor set", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);
    await saveLabel(f, null, null);
    await expect(draftLabels(f, plannedOn)).rejects.toThrow("no label vendor set");
  });

  it("refuses when stock covers every beer on the date", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: labelId, locationId: shelf.id, binId: shelf.binId, qty: 4800, createdBy: f.owner.userId });
    await expect(draftLabels(f, plannedOn)).rejects.toThrow("nothing to order for that date");
  });

  it("refuses when the date's only label count is unknown, and a date with no runs", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const brand = await lantern(f);
    await scheduleCases(f, brand.brandId, await looseCan(f, brand.brandId), 100, businessDay(10));
    await expect(draftLabels(f, businessDay(10))).rejects.toThrow("nothing to order for that date");
    await expect(draftLabels(f, businessDay(11))).rejects.toThrow("nothing to order for that date");
  });

  it("refuses a brewer, in the command and in the database", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);
    const brewer = await makeStaffCtx(f.brewery.id, "brewer");
    await expect(draftLabels(f, plannedOn, brewer)).rejects.toThrow("permission denied");
    const direct = await brewer.db.rpc("draft_label_order", { p_brewery: f.brewery.id, p_planned_on: plannedOn, p_request_id: crypto.randomUUID() });
    expect(direct.error).toMatchObject({ code: "42501", message: "permission denied" });
    const pos = await admin.from("purchase_orders").select("id").eq("vendor_id", f.vendorId);
    expect(pos.data).toEqual([]);
  });

  it("refuses an admin of another brewery", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    await fourBeers(f, plannedOn);
    const outsider = await makeStaffCtx((await makeBrewery()).id, "admin");
    const direct = await outsider.db.rpc("draft_label_order", { p_brewery: f.brewery.id, p_planned_on: plannedOn, p_request_id: crypto.randomUUID() });
    expect(direct.error?.code).toBe("42501");
  });

  it("refuses a label bought in packs, naming it, and writes no order", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    const update = await admin.from("materials").update({ pack_name: "box", purchase_uom_factor: 1000 }).eq("id", labelId);
    if (update.error) throw update.error;

    await expect(draftLabels(f, plannedOn)).rejects.toThrow("Label · Lantern is bought in packs; a label order needs it bought each");
    const pos = await admin.from("purchase_orders").select("id").eq("vendor_id", f.vendorId);
    expect(pos.data).toEqual([]);
  });

  it("leaves a line's price empty when the label has no price and no break applies", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    const update = await admin.from("materials").update({ purchase_unit_cost_cents: null }).eq("id", labelId);
    if (update.error) throw update.error;

    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    const lines = await admin.from("purchase_order_lines").select("material_id, qty_ordered, unit_cost_cents").eq("po_id", purchaseOrderId);
    expect(lines.data).toEqual([{ material_id: labelId, qty_ordered: 3264, unit_cost_cents: null }]);
  });
});

describe("draft_label_order with a break of 10,000 at $75.00 per 1,000", () => {
  const withBreak = (f: Fixture) => saveLabel(f, f.vendorId, 8250, { qty: 10000, pricePer1000Cents: 7500 });

  it("prices every line of the 13,272-label draft at the break", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    const labels = await fourBeers(f, plannedOn);
    await withBreak(f);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual(priced(labels, 7.5));
  });

  it("keeps the label price on a one-line draft of 3,264", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    await withBreak(f);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual({ [labelId]: [3264, 8.25] });
  });

  it("gives the break to a draft of exactly 10,000 labels", async () => {
    const f = await fixture();
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    // 416 Cases (9,984 labels) and 4 Four Packs (16 labels) on one date.
    const { labelId, fourPackSkuId } = await labelledCases(f, brand.brandId, 416, plannedOn);
    await scheduleCases(f, brand.brandId, fourPackSkuId, 4, plannedOn);
    await withBreak(f);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual({ [labelId]: [10000, 7.5] });
  });

  it("decides the break on labels to order, not labels needed", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    const labels = await fourBeers(f, plannedOn);
    // Harbor IV's 3,672 on the shelf: 13,272 needed, 9,600 to order.
    const harbor = Object.keys(labels)[2];
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: harbor, locationId: shelf.id, binId: shelf.binId, qty: 3672, createdBy: f.owner.userId });
    await withBreak(f);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual(priced(without(labels, harbor), 8.25));
  });

  it("keeps the label price on the 13,272-label draft with no break set", async () => {
    const f = await fixture();
    const plannedOn = businessDay(10);
    const labels = await fourBeers(f, plannedOn);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    expect(await linesOf(purchaseOrderId)).toEqual(priced(labels, 8.25));
  });
});

describe("how a drafted label order reads", () => {
  it("names each line from the beer as it is called now, for a warehouse member, in the line title and the email", async () => {
    const f = await fixture();
    const email = await admin.from("vendors").update({ email: "orders@harbor-print.example" }).eq("id", f.vendorId);
    if (email.error) throw email.error;
    const brand = await lantern(f);
    const plannedOn = businessDay(10);
    const { labelId } = await labelledCases(f, brand.brandId, 136, plannedOn);
    const { purchaseOrderId } = await draftLabels(f, plannedOn);
    // Renamed after its label item was made: the item keeps "Label · Lantern".
    const renamed = await admin.from("brands").update({ name: "Bird #3", alias: "Marsh Wren #3" }).eq("id", brand.brandId);
    if (renamed.error) throw renamed.error;

    const warehouse = await makeStaffCtx(f.brewery.id, "warehouse");
    const po = await runCommand("get_purchase_order", { poId: purchaseOrderId }, warehouse) as Parameters<typeof draftEmail>[0] & {
      lines: { id: string; qty_ordered: number; qty_received: number; qty_open: number; expected_lot_code: string | null; unit_cost_cents: number | null;
        material: { name: string; purchase_uom: string; label_for: { name: string; alias: string | null } | null } }[];
    };
    const [line] = po.lines;
    expect(line.material).toMatchObject({ name: "Label · Lantern", label_for: { name: "Bird #3", alias: "Marsh Wren #3" } });
    // A number, not numeric text: the break note skips a price that is not a finite number.
    expect(line.unit_cost_cents).toBe(8.25);
    expect(poLineTitle(line)).toBe("Marsh Wren #3 (Bird #3) label");
    expect(poLineDetail(line)).toBe("ordered 3264 each · received 0 each · still due 3264 each · $82.50 per 1,000");
    const drafted = draftEmail(po);
    expect(drafted && "href" in drafted && new URL(drafted.href).searchParams.get("body")?.replace(/\r\n/g, "\n"))
      .toBe(`Label Order Request\n\nPackaging Date: ${longDate(plannedOn)}\n\nLabels Needed:\n\nMarsh Wren #3 (Bird #3) x 3,264 labels`);

    const materials = await runCommand("list_materials", {}, warehouse) as { id: string; label: boolean }[];
    expect(materials.find(m => m.id === labelId)?.label).toBe(true);
    expect(materials.filter(m => m.id !== labelId).every(m => m.label === false)).toBe(true);
  });
});

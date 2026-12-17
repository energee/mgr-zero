import { describe, expect, it } from "vitest";
import { admin, ins, seedCatalog, seedLocation, seedMovement, sql } from "./helpers";
import { costedBatch } from "./costed-batch-fixture";
import { labelledCases, labelOf, withLabelVendor } from "./label-fixture";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type LabelChoice = { choice?: "keep" | "discard"; confirmDiscard?: boolean; defer?: boolean };
type ClosePlan = {
  revision: string;
  planned: { materialId: string }[];
  materials: { id: string }[];
  sources: unknown[];
  label?: {
    materialId: string; name: string; onHand: number;
    bom: { skuId: string; qtyPerUnit: number }[];
    otherRunQty: number | null;
    openLabelPo: { id: string; number: string } | null;
  };
};
type PurchaseOrder = {
  id: string;
  lines: { id: string; usedBeforeReceipt: { runId: string; runNumber: string; qty: number }[] }[];
};

const day = (offset = 0) => sql(`select (current_date + ${offset})::text`, true)[0];

async function fixture(cases = 2) {
  const batch = await costedBatch();
  const f = await withLabelVendor(batch.brewery, batch.ctx);
  const today = day();
  // The large-count examples need more than costedBatch's ten barrels.
  if (cases > 100) await runCommand("record_brew_day", {
    batchId: batch.batch.id, vesselId: batch.vessel.id, brewedOn: today,
    initialBbl: 5, actuals: [], confirmEmpty: true,
  }, f.owner);
  const labelled = await labelledCases(f, batch.catalog.brandId, cases, today);
  await runCommand("update_packaging_run", { runId: labelled.run.id, occupancyId: batch.brewed.occupancy.id }, f.owner);
  await runCommand("update_packaging_run", { runId: labelled.run.id, startedAt: new Date().toISOString() }, f.owner);
  return { ...f, batch, ...labelled, today, cases };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function plan(f: Fixture, runId = f.run.id) {
  return runCommand("get_packaging_close_plan", { runId }, f.owner) as Promise<ClosePlan>;
}

async function closeInput(f: Fixture, label?: LabelChoice, cases = f.cases, runId = f.run.id) {
  return {
    runId, planRevision: (await plan(f, runId)).revision,
    bblDrawn: Number((Math.round(cases * 100) / 100 * 0.096).toFixed(4)),
    outputs: [{ skuId: f.caseSkuId, qtyActual: cases }], lotCode: `LABEL-${runId}`,
    packagedOn: f.today, locationId: f.batch.location.id, binId: f.batch.location.binId,
    actuals: [], ...(label && { label }),
  };
}

function stock(f: Fixture, qty: number, where = f.batch.location) {
  return seedMovement(f.brewery.id, {
    materialId: f.labelId, locationId: where.id, binId: where.binId, qty,
    type: "receipt", unitCostCents: 8.25, createdBy: f.owner.userId,
  });
}

async function movements(f: Fixture) {
  return (await admin.from("material_movements").select("id,qty,type,location_id,bin_id")
    .eq("material_id", f.labelId).throwOnError()).data!;
}

async function onHand(f: Fixture) {
  return (await movements(f)).reduce((total, row) => total + Number(row.qty), 0);
}

async function linkedUse(f: Fixture, runId = f.run.id) {
  const links = (await admin.from("packaging_run_consumptions").select("movement_id")
    .eq("run_id", runId).throwOnError()).data!;
  const ids = new Set(links.map(row => row.movement_id));
  return (await movements(f)).filter(row => ids.has(row.id) && row.type !== "loss")
    .reduce((total, row) => total - Number(row.qty), 0);
}

async function actuals(f: Fixture) {
  const record = await runCommand("get_packaging_material_record", { runId: f.run.id }, f.owner) as {
    records: { actuals: { material_id: string; qty_used: number; qty_loss: number; qty_unused: number }[] }[];
  };
  return record.records.flatMap(row => row.actuals).filter(row => row.material_id === f.labelId);
}

async function outputCosts(f: Fixture, runId = f.run.id) {
  return (await admin.from("packaging_run_outputs").select("sku_id,unit_cost_cents")
    .eq("run_id", runId).order("sku_id").throwOnError()).data!;
}

async function labelOrder(f: Fixture, qty: number, expectedOn: string | undefined = f.today, send = true) {
  const po = await runCommand("create_purchase_order", {
    vendorId: f.vendorId, expectedOn, lines: [{ materialId: f.labelId, qtyOrdered: qty, unitCostCents: 9.5 }],
  }, f.owner) as { id: string };
  if (send) await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, f.owner);
  const detail = await purchaseOrder(f, po.id);
  return { id: po.id, lineId: detail.lines[0].id };
}

function purchaseOrder(f: Fixture, poId: string) {
  return runCommand("get_purchase_order", { poId }, f.owner) as Promise<PurchaseOrder>;
}

function receiveInput(f: Fixture, po: { id: string; lineId: string }, qty: number) {
  return {
    poId: po.id, locationId: f.batch.location.id, binId: f.batch.location.binId, receivedOn: f.today,
    lines: [{ poLineId: po.lineId, qtyCounted: qty }],
  };
}

async function nextRun(f: Fixture, cases = 2, plannedOn = day(7), start = false) {
  const run = await runCommand("schedule_packaging_run", {
    brandId: f.batch.catalog.brandId, plannedOn, outputs: [{ skuId: f.caseSkuId, qtyPlanned: cases }],
  }, f.owner) as { id: string };
  if (start) {
    await runCommand("update_packaging_run", { runId: run.id, occupancyId: f.batch.brewed.occupancy.id }, f.owner);
    await runCommand("update_packaging_run", { runId: run.id, startedAt: new Date().toISOString() }, f.owner);
  }
  return run;
}

describe("automatic label use at packaging close", () => {
  it.each([
    [3264, 3200 / 24, "discard", 3200, 64, 0],
    [3264, 3200 / 24, "keep", 3200, 0, 64],
    [4800, 20, "keep", 480, 0, 4320],
    [48, 2, "keep", 48, 0, 0],
    [3000, 136, "keep", 3000, 0, 0],
  ] as const)("uses %i labels on hand for %s Cases with %s", async (qty, cases, choice, used, loss, unused) => {
    const f = await fixture(Math.ceil(cases));
    await stock(f, qty);
    await runCommand("close_packaging_run", await closeInput(f, { choice }, cases), f.owner);
    expect(await linkedUse(f)).toBe(used);
    expect(await actuals(f)).toEqual([expect.objectContaining({ qty_used: used, qty_loss: loss, qty_unused: unused })]);
    expect(await onHand(f)).toBe(unused);
    expect((await movements(f)).filter(row => row.type === "loss").reduce((n, row) => n - row.qty, 0)).toBe(loss);
  });

  it("requires an explicit choice and refuses typed label actuals without committing a close", async () => {
    const f = await fixture();
    await stock(f, 100);
    const input = await closeInput(f);
    await expect(runCommand("close_packaging_run", input, f.owner)).rejects.toThrow(/keep|discard|choice/i);
    await expect(runCommand("close_packaging_run", {
      ...input, label: { choice: "keep" }, actuals: [{ materialId: f.labelId, locationId: f.batch.location.id,
        binId: f.batch.location.binId, lotId: null, used: 1, loss: 0, unused: 99 }],
    }, f.owner)).rejects.toThrow(/label/i);
    expect(await onHand(f)).toBe(100);
    expect((await admin.from("packaging_runs").select("closed_at").eq("id", f.run.id).single().throwOnError()).data?.closed_at).toBeNull();
    expect((await admin.from("lots").select("id").eq("packaging_run_id", f.run.id).throwOnError()).data).toEqual([]);
  });

  it("draws from the fullest bin first without asking for a source", async () => {
    const f = await fixture(3);
    const fuller = await seedLocation(f.brewery.id, { name: "Fuller label shelf" });
    await stock(f, 30);
    await stock(f, 60, fuller);
    const review = await plan(f);
    expect(review.label).toMatchObject({ materialId: f.labelId, name: "Costed pale", onHand: 90, otherRunQty: 0, openLabelPo: null });
    expect(review.label?.bom).toContainEqual(expect.objectContaining({ skuId: f.caseSkuId, qtyPerUnit: 24 }));
    expect(review.planned.some(row => row.materialId === f.labelId)).toBe(false);
    expect(review.materials.some(row => row.id === f.labelId)).toBe(false);
    await runCommand("close_packaging_run", await closeInput(f, { choice: "keep" }), f.owner);
    expect((await movements(f)).filter(row => row.type === "consumption")).toEqual(expect.arrayContaining([
      expect.objectContaining({ location_id: fuller.id, bin_id: fuller.binId, qty: -60 }),
      expect.objectContaining({ location_id: f.batch.location.id, bin_id: f.batch.location.binId, qty: -12 }),
    ]));
    expect(await onHand(f)).toBe(18);
  });

  it("discards every leftover bin, including a bin the run never needed to draw from", async () => {
    const f = await fixture();
    const fuller = await seedLocation(f.brewery.id, { name: "Bulk labels" });
    await stock(f, 30);
    await stock(f, 100, fuller);
    await runCommand("close_packaging_run", await closeInput(f, { choice: "discard" }), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await onHand(f)).toBe(0);
    expect((await movements(f)).filter(row => row.type === "loss")).toEqual(expect.arrayContaining([
      expect.objectContaining({ location_id: fuller.id, qty: -52 }),
      expect.objectContaining({ location_id: f.batch.location.id, qty: -30 }),
    ]));
  });

  it("excludes labels belonging to other open runs from the ordinary material picker", async () => {
    const f = await fixture();
    const other = await seedCatalog(f.brewery.id, { product: "Other labelled beer", format: "Case" });
    await runCommand("schedule_packaging_run", {
      brandId: other.brandId, plannedOn: day(7), outputs: [{ skuId: other.skuId, qtyPlanned: 1 }],
    }, f.owner);
    const otherLabel = await labelOf(other.brandId);
    expect(otherLabel).not.toBeNull();
    expect((await plan(f)).materials.some(row => row.id === otherLabel)).toBe(false);
  });

  it("closes a beer with no stock and no order without recording a label row or deferral", async () => {
    const f = await fixture();
    expect((await plan(f)).label).toBeUndefined();
    await runCommand("close_packaging_run", await closeInput(f), f.owner);
    expect(await actuals(f)).toEqual([]);
    expect(await linkedUse(f)).toBe(0);
    expect((await admin.from("packaging_runs").select("deferred_label_cans").eq("id", f.run.id).single().throwOnError()).data)
      .toMatchObject({ deferred_label_cans: null });
  });

  it("rejects a stale output plan before automatic label consumption", async () => {
    const f = await fixture();
    await stock(f, 100);
    const input = await closeInput(f, { choice: "keep" });
    await runCommand("update_packaging_run", { runId: f.run.id, outputs: [{ skuId: f.caseSkuId, qtyPlanned: 3 }] }, f.owner);
    await expect(runCommand("close_packaging_run", input, f.owner)).rejects.toMatchObject({ code: "stale_plan" });
    expect(await onHand(f)).toBe(100);
    expect(await linkedUse(f)).toBe(0);
  });

  it("requires a fresh review if same-day demand or source stock changes after confirming discard", async () => {
    const f = await fixture();
    await stock(f, 100);
    const choice = { choice: "discard", confirmDiscard: true } as const;
    const reviewed = await closeInput(f, choice);
    await nextRun(f, 1, f.today);
    await expect(runCommand("close_packaging_run", reviewed, f.owner)).rejects.toThrow(/plan changed/i);
    expect((await plan(f)).label?.otherRunQty).toBe(24);
    const confirmed = await closeInput(f, choice);
    await stock(f, 20);
    await expect(runCommand("close_packaging_run", confirmed, f.owner)).rejects.toThrow(/plan changed/i);
    expect(await onHand(f)).toBe(120);
  });

  it.each([false, true])("protects future runs from accidental discard (count unknown: %s)", async unknown => {
    const f = await fixture();
    await stock(f, 100);
    await nextRun(f);
    if (unknown) {
      const format = await ins("formats", { brewery_id: f.brewery.id, name: "Unknown can count", basis: "packaged", package_type: "can", bbl_per_unit: 0.004 });
      const sku = await ins("skus", { brewery_id: f.brewery.id, brand_id: f.batch.catalog.brandId, format_id: format.id, name: "Uncounted cans" });
      await runCommand("schedule_packaging_run", { brandId: f.batch.catalog.brandId, plannedOn: day(8), outputs: [{ skuId: sku.id, qtyPlanned: 10 }] }, f.owner);
    }
    expect((await plan(f)).label?.otherRunQty).toBe(unknown ? null : 48);
    const input = await closeInput(f, { choice: "discard" });
    await expect(runCommand("close_packaging_run", input, f.owner)).rejects.toThrow(/confirm|other|run/i);
    expect(await onHand(f)).toBe(100);
    await runCommand("close_packaging_run", { ...input, label: { choice: "discard", confirmDiscard: true } }, f.owner);
    expect(await onHand(f)).toBe(0);
    expect(await linkedUse(f)).toBe(48);
  });

  it("does not require discard confirmation when another run needs labels but none are left", async () => {
    const f = await fixture();
    await stock(f, 48);
    await nextRun(f);
    await runCommand("close_packaging_run", await closeInput(f, { choice: "discard" }), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect((await movements(f)).filter(row => row.type === "loss")).toEqual([]);
  });

  it("rounds each actual SKU quantity to two decimals, then rounds its label demand up", async () => {
    const f = await fixture();
    await stock(f, 10);
    await runCommand("update_packaging_run", { runId: f.run.id, outputs: [
      { skuId: f.caseSkuId, qtyPlanned: 1 }, { skuId: f.fourPackSkuId, qtyPlanned: 1 },
    ] }, f.owner);
    const input = await closeInput(f, { choice: "keep" });
    await runCommand("close_packaging_run", { ...input, bblDrawn: 0.002, outputs: [
      { skuId: f.caseSkuId, qtyActual: 0.014 }, { skuId: f.fourPackSkuId, qtyActual: 0.014 },
    ] }, f.owner);
    expect(await linkedUse(f)).toBe(2);
    expect(await onHand(f)).toBe(8);
  });
});

describe("labels explicitly deferred until receipt", () => {
  it.each(["none", "partial"] as const)("requires explicit deferral with %s of the labels on hand", async amount => {
    const f = await fixture();
    const po = await labelOrder(f, 100);
    if (amount === "partial") await stock(f, 12);
    expect((await plan(f)).label?.openLabelPo).toMatchObject({ id: po.id, number: expect.stringMatching(/^PO-/) });
    const label: LabelChoice = amount === "partial" ? { choice: "keep" } : {};
    const input = await closeInput(f, label);
    await expect(runCommand("close_packaging_run", input, f.owner)).rejects.toThrow(/defer|receiv|without/i);
    if (amount === "partial") await expect(runCommand("close_packaging_run", { ...input, label: { defer: true } }, f.owner))
      .rejects.toThrow(/keep|discard|choice/i);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const deferred = { ...input, label: { ...label, defer: true } };
    const result = await runCommand("close_packaging_run", deferred, f.owner, execution);
    expect(await runCommand("close_packaging_run", deferred, f.owner, execution)).toEqual(result);
    expect(await linkedUse(f)).toBe(amount === "partial" ? 12 : 0);
    expect((await admin.from("packaging_runs").select("deferred_label_cans").eq("id", f.run.id).single().throwOnError()).data)
      .toMatchObject({ deferred_label_cans: 48 });
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([
      expect.objectContaining({ runId: f.run.id, runNumber: expect.stringMatching(/^RUN-/), qty: amount === "partial" ? 36 : 48 }),
    ]);
  });

  it.each(["later", "undated", "draft", "received"] as const)("does not require deferral for a %s order", async kind => {
    const f = await fixture();
    const expectedOn = kind === "undated" ? undefined : kind === "later" ? day(1) : f.today;
    // Passing undefined to labelOrder would select its default, so create an undated PO directly.
    const po = kind === "undated"
      ? await runCommand("create_purchase_order", { vendorId: f.vendorId, lines: [{ materialId: f.labelId, qtyOrdered: 48 }] }, f.owner) as { id: string }
      : await labelOrder(f, 48, expectedOn, kind !== "draft");
    if (kind === "undated") await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, f.owner);
    if (kind === "received") {
      const detail = await purchaseOrder(f, po.id);
      await runCommand("receive_purchase_order", receiveInput(f, { id: po.id, lineId: detail.lines[0].id }, 48), f.owner);
    }
    expect((await plan(f)).label?.openLabelPo ?? null).toBeNull();
    await runCommand("close_packaging_run", await closeInput(f, kind === "received" ? { choice: "keep" } : undefined), f.owner);
    expect(await linkedUse(f)).toBe(kind === "received" ? 48 : 0);
  });

  it.each([3264, 3000])("receives %i after 3,240 cans, consumes once and leaves the closed cost unchanged", async firstReceipt => {
    const f = await fixture(136);
    const po = await labelOrder(f, 3264);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }, 135), f.owner);
    const costs = await outputCosts(f);
    expect(costs[0].unit_cost_cents).not.toBeNull();
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([
      expect.objectContaining({ runId: f.run.id, qty: 3240 }),
    ]);
    const input = receiveInput(f, po, firstReceipt);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const result = await runCommand("receive_purchase_order", input, f.owner, execution);
    expect(await runCommand("receive_purchase_order", input, f.owner, execution)).toEqual(result);
    expect(await linkedUse(f)).toBe(Math.min(firstReceipt, 3240));
    expect(await onHand(f)).toBe(Math.max(firstReceipt - 3240, 0));
    expect(await outputCosts(f)).toEqual(costs);
    if (firstReceipt === 3000) {
      expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([expect.objectContaining({ runId: f.run.id, qty: 240 })]);
      await runCommand("receive_purchase_order", receiveInput(f, po, 264), f.owner);
      expect(await linkedUse(f)).toBe(3240);
      expect(await onHand(f)).toBe(24);
      expect(await outputCosts(f)).toEqual(costs);
    }
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([]);
  });

  it("only uses the orders eligible at close, not a draft sent later the same day", async () => {
    const f = await fixture();
    const first = await labelOrder(f, 20);
    const second = await labelOrder(f, 40);
    const draft = await labelOrder(f, 100, f.today, false);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }), f.owner);
    await runCommand("send_purchase_order", { poId: draft.id, sentVia: "external" }, f.owner);
    expect((await purchaseOrder(f, draft.id)).lines[0].usedBeforeReceipt).toEqual([]);
    await runCommand("receive_purchase_order", receiveInput(f, draft, 100), f.owner);
    expect(await linkedUse(f)).toBe(0);
    await runCommand("receive_purchase_order", receiveInput(f, first, 20), f.owner);
    expect((await purchaseOrder(f, second.id)).lines[0].usedBeforeReceipt).toEqual([expect.objectContaining({ qty: 28 })]);
    await runCommand("receive_purchase_order", receiveInput(f, second, 40), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await onHand(f)).toBe(112);
  });

  it("deducts initial stock consumption from the frozen deferred total", async () => {
    const f = await fixture();
    const po = await labelOrder(f, 100);
    await stock(f, 12);
    await runCommand("close_packaging_run", await closeInput(f, { choice: "keep", defer: true }), f.owner);
    await runCommand("receive_purchase_order", receiveInput(f, po, 100), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await onHand(f)).toBe(64);
  });

  it("does not count a linked label loss as labels already used", async () => {
    const f = await fixture();
    const po = await labelOrder(f, 100);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }), f.owner);
    await stock(f, 5);
    const loss = await ins("material_movements", {
      brewery_id: f.brewery.id, material_id: f.labelId, location_id: f.batch.location.id,
      bin_id: f.batch.location.binId, qty: -5, type: "loss", created_by: f.owner.userId,
    });
    await ins("packaging_run_consumptions", { brewery_id: f.brewery.id, run_id: f.run.id, movement_id: loss.id });
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([expect.objectContaining({ runId: f.run.id, qty: 48 })]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 100), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await onHand(f)).toBe(52);
  });

  it("corrects a partial receipt's linked use without double consuming or recosting", async () => {
    const f = await fixture();
    const po = await labelOrder(f, 100);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }), f.owner);
    const costs = await outputCosts(f);
    const received = await runCommand("receive_purchase_order", receiveInput(f, po, 60), f.owner) as { receipt_id: string };
    const correction = {
      receiptId: received.receipt_id, reason: "Only forty labels arrived",
      lines: [{ poLineId: po.lineId, qtyCounted: 40 }],
    };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const corrected = await runCommand("correct_purchase_receipt", correction, f.owner, execution);
    expect(await runCommand("correct_purchase_receipt", correction, f.owner, execution)).toEqual(corrected);
    expect(await linkedUse(f)).toBe(40);
    expect(await onHand(f)).toBe(0);
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([expect.objectContaining({ runId: f.run.id, qty: 8 })]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 60), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await onHand(f)).toBe(52);
    expect(await outputCosts(f)).toEqual(costs);
  });

  it("leaves a closed run that never opted into deferral untouched by a later order", async () => {
    const f = await fixture();
    await runCommand("close_packaging_run", await closeInput(f), f.owner);
    const po = await labelOrder(f, 100);
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 100), f.owner);
    expect(await linkedUse(f)).toBe(0);
    expect(await onHand(f)).toBe(100);
  });

  it("receives normally when no run has closed", async () => {
    const f = await fixture();
    const po = await labelOrder(f, 100);
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 100), f.owner);
    expect(await onHand(f)).toBe(100);
    expect(await linkedUse(f)).toBe(0);
  });

  it("allocates partial receipts to the earliest closed deferred run first", async () => {
    const f = await fixture();
    const po = await labelOrder(f, 120);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }), f.owner);
    const second = await nextRun(f, 2, f.today, true);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }, 2, second.id), f.owner);
    const review = (await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt;
    expect(review.map(row => [row.runId, row.qty])).toEqual([[f.run.id, 48], [second.id, 48]]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 60), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await linkedUse(f, second.id)).toBe(12);
    expect(await onHand(f)).toBe(0);
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([expect.objectContaining({ runId: second.id, qty: 36 })]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 60), f.owner);
    expect(await linkedUse(f, second.id)).toBe(48);
    expect(await onHand(f)).toBe(24);
  });

  it("uses frozen cans even if the closed output is corrected before the labels arrive", async () => {
    const f = await fixture();
    const po = await labelOrder(f, 100);
    await runCommand("close_packaging_run", await closeInput(f, { defer: true }), f.owner);
    await runCommand("correct_packaging_run_outputs", {
      runId: f.run.id, previousCorrectionId: null, reason: "One Case was miscounted", bblDrawn: 0.096,
      outputs: [{ skuId: f.caseSkuId, qtyActual: 1 }], locationId: f.batch.location.id, binId: f.batch.location.binId,
    }, f.owner);
    expect((await purchaseOrder(f, po.id)).lines[0].usedBeforeReceipt).toEqual([expect.objectContaining({ runId: f.run.id, qty: 48 })]);
    await runCommand("receive_purchase_order", receiveInput(f, po, 100), f.owner);
    expect(await linkedUse(f)).toBe(48);
    expect(await onHand(f)).toBe(52);
  });
});

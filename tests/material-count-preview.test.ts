import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import { admin, closePgSessions, makeBrewery, makeStaffCtx, pgSession, seedCatalog, seedLocation, seedMaterial, seedMovement, DB, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

afterEach(closePgSessions);
type Plan = { revision: string; lines: { material_id: string; qty_expected: number; qty_counted: number; adjustments: { lot_id: string | null; lot_code: string | null; qty_expected: number; qty_counted: number; delta: number }[] }[] };
async function fixture() {
  const b = await makeBrewery();
  const ctx = await makeStaffCtx(b.id, "warehouse");
  const wh = await seedLocation(b.id);
  const material = await runCommand("upsert_material", { name: "Preview hops", category: "hop", baseUom: "lb", purchaseUom: "lb", lotTracked: true }, ctx) as { id: string };
  const lots: string[] = [];
  for (const [index, qty] of [10, 20, 30].entries()) {
    const inserted = await admin.from("material_lots").insert({ brewery_id: b.id, material_id: material.id, lot_code: `L-${index}`, received_on: `2026-0${index + 1}-01`, best_by: index === 2 ? null : `2027-0${index + 1}-01` }).select("id").single();
    if (inserted.error) throw inserted.error;
    lots.push(inserted.data.id);
    await seedMovement(b.id, { materialId: material.id, locationId: wh.id, binId: wh.binId, lotId: inserted.data.id, qty, type: "receipt", createdBy: ctx.userId });
  }
  const input = { locationId: wh.id, binId: wh.binId, lines: [{ materialId: material.id, qty: 45 }] };
  return { b, ctx, wh, material, lots, input };
}

it("previews split FEFO allocations and commits exactly those movements with stable replay", async () => {
  const f = await fixture();
  const plan = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  expect(plan.lines[0].adjustments.map(row => [row.lot_id, row.delta])).toEqual([[f.lots[0], -10], [f.lots[1], -5]]);
  const requestId = crypto.randomUUID();
  const input = { ...f.input, revision: plan.revision };
  const result = await runCommand("record_material_count", input, f.ctx, { requestId, correlationId: crypto.randomUUID() }) as { id: string };
  expect(await runCommand("record_material_count", input, f.ctx, { requestId, correlationId: crypto.randomUUID() })).toEqual(result);
  const movements = await admin.from("material_movements").select("lot_id, qty").eq("material_id", f.material.id).eq("type", "count_adjustment").order("qty");
  expect(movements.data).toEqual([{ lot_id: f.lots[0], qty: -10 }, { lot_id: f.lots[1], qty: -5 }]);
  const overInput = { ...f.input, lines: [{ materialId: f.material.id, qty: 50 }] };
  const over = await runCommand("get_material_count_preview", overInput, f.ctx) as Plan;
  expect(over.lines[0].adjustments.map(row => [row.lot_id, row.delta])).toEqual([[f.lots[2], 5]]);
});

// #1583: Count sheet sends every counted material at the bin in one preview and one record.
it("previews and records several materials at one bin as one count", async () => {
  const f = await fixture();
  const salt = await runCommand("upsert_material", { name: "Sheet gypsum", category: "chemical", baseUom: "g", purchaseUom: "g", lotTracked: false }, f.ctx) as { id: string };
  await seedMovement(f.b.id, { materialId: salt.id, locationId: f.wh.id, binId: f.wh.binId, qty: 100, type: "receipt", createdBy: f.ctx.userId });
  const input = { ...f.input, lines: [...f.input.lines, { materialId: salt.id, qty: 90 }] };
  const plan = await runCommand("get_material_count_preview", input, f.ctx) as Plan;
  const adjustments = Object.fromEntries(plan.lines.map(line => [line.material_id, line.adjustments.map(row => [row.lot_id, row.delta])]));
  expect(adjustments).toEqual({ [f.material.id]: [[f.lots[0], -10], [f.lots[1], -5]], [salt.id]: [[null, -10]] });
  await runCommand("record_material_count", { ...input, revision: plan.revision }, f.ctx);
  const counts = await admin.from("material_counts").select("id, material_count_lines(material_id)").eq("brewery_id", f.b.id);
  if (counts.error) throw counts.error;
  expect(counts.data).toHaveLength(1);
  expect(new Set(counts.data[0].material_count_lines.map(line => line.material_id))).toEqual(new Set([f.material.id, salt.id]));
});

it("refuses to count a material a pending brew turn used until that turn is reconciled", async () => {
  const f = await fixture();
  const owner = await makeStaffCtx(f.b.id, "admin");
  const material = async (name: string) =>
    (await runCommand("upsert_material", { name, category: "other", baseUom: "g", purchaseUom: "g" }, f.ctx) as { id: string }).id;
  const salt = await material("Pending gypsum"), cellar = await material("Pending finings");
  const recipe = await runCommand("create_recipe", { name: "Pending count" }, owner) as { id: string };
  const version = await runCommand("create_recipe_version", { recipeId: recipe.id, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }],
    ingredients: [{ materialId: f.material.id, perBblQty: 1, stage: "boil" }, { materialId: cellar, perBblQty: 1, stage: "fermentation" }],
    water: { additions: [{ materialId: salt, qty: 5, unit: "g", stage: "mash" }] } }, owner) as { id: string };
  const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 10, recipeVersionId: version.id }, owner) as { id: string; batch_no: number };
  const vessel = await runCommand("upsert_vessel", { name: "Pending count tank", kind: "fermenter", capacityBbl: 20 }, owner) as { id: string };
  const plan = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  const brew = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-10-01", ingredientsPending: true }, owner) as { record: { id: string } };

  // The warehouse counter is told which brew to reconcile, on the preview and on a count previewed before the brew.
  const refusal = new RegExp(`Reconcile ingredients on B-${String(batch.batch_no).padStart(4, "0")} turn 1 before counting Preview hops`);
  await expect(runCommand("get_material_count_preview", f.input, f.ctx)).rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringMatching(refusal) });
  await expect(runCommand("record_material_count", { ...f.input, revision: plan.revision }, f.ctx)).rejects.toThrow(refusal);
  const count = (materialId: string) => runCommand("get_material_count_preview", { ...f.input, lines: [{ materialId, qty: 1 }] }, f.ctx);
  await expect(count(salt)).rejects.toThrow(/before counting Pending gypsum/);
  // Cellar additions are recorded on their own, so a pending brew day does not hold them.
  expect(await count(cellar)).toMatchObject({ lines: [{ material_id: cellar }] });

  await seedMovement(f.b.id, { materialId: salt, locationId: f.wh.id, binId: f.wh.binId, qty: 8, type: "receipt", createdBy: f.ctx.userId });
  const reconcile = (recordId: string, saltUsed: number) => runCommand("correct_brew_record", { recordId, reason: "Sheet arrived", initialBbl: 10, actuals: [
    { materialId: f.material.id, stage: "boil", locationId: f.wh.id, binId: f.wh.binId, lotId: f.lots[0], qty: 10 },
    { materialId: salt, stage: "mash", locationId: f.wh.id, binId: f.wh.binId, qty: saltUsed },
  ] }, owner) as Promise<{ record: { id: string } }>;
  const saved = await reconcile(brew.record.id, 8);
  const reconciled = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  expect(reconciled.lines[0]).toMatchObject({ qty_expected: 50, qty_counted: 45 });
  await runCommand("record_material_count", { ...f.input, revision: reconciled.revision }, f.ctx);

  // The guide's way out of a short stock: the brew used 10 g where stock showed 8, and 1 g is left on the shelf.
  await expect(reconcile(saved.record.id, 10)).rejects.toThrow(/insufficient/);
  const found = { ...f.input, lines: [{ materialId: salt, qty: 3 }] };
  const short = await runCommand("get_material_count_preview", found, f.ctx) as Plan;
  await runCommand("record_material_count", { ...found, revision: short.revision }, f.ctx);
  await reconcile(saved.record.id, 10);
  expect(sql(`select sum(qty) from material_movements where material_id='${salt}'`).map(Number)).toEqual([1]);
});

it("refuses to count a material a started packaging run uses until that run is closed", async () => {
  const f = await fixture();
  const owner = await makeStaffCtx(f.b.id, "admin");
  const catalog = await seedCatalog(f.b.id, { bblPerUnit: 0.01 });
  const tray = await seedMaterial(f.b.id, { name: "Run trays", category: "packaging", uom: "each" });
  await runCommand("replace_format_bom", { formatId: catalog.formatId, lines: [{ materialId: tray, qtyPerUnit: 1 }] }, owner);
  await seedMovement(f.b.id, { materialId: tray, locationId: f.wh.id, binId: f.wh.binId, qty: 100, type: "receipt", createdBy: f.ctx.userId });
  const vessel = await runCommand("upsert_vessel", { name: "Run tank", kind: "fermenter", capacityBbl: 20 }, owner) as { id: string };
  const batch = await runCommand("schedule_batch", { intendedBrandId: catalog.brandId, plannedOn: "2026-10-01", plannedBbl: 10 }, owner) as { id: string };
  const brew = await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, initialBbl: 10, brewedOn: "2026-10-01", actuals: [], confirmEmpty: true }, owner) as { occupancy: { id: string } };
  const schedule = () => runCommand("schedule_packaging_run", { brandId: catalog.brandId, occupancyId: brew.occupancy.id, plannedOn: "2026-10-15", outputs: [{ skuId: catalog.skuId, qtyPlanned: 8 }] }, owner) as Promise<{ id: string; run_no: number }>;
  const start = (runId: string) => runCommand("update_packaging_run", { runId, startedAt: "2026-10-15T15:00:00Z" }, owner);
  const countOf = (qty: number, materialId = tray) => ({ ...f.input, lines: [{ materialId, qty }] });
  const preview = (qty: number, materialId?: string) => runCommand("get_material_count_preview", countOf(qty, materialId), f.ctx) as Promise<Plan>;
  const record = async (qty: number) => runCommand("record_material_count", { ...countOf(qty), revision: (await preview(qty)).revision }, f.ctx);
  const source = { materialId: tray, locationId: f.wh.id, binId: f.wh.binId, lotId: null, loss: 0, unused: 0 };
  const close = async (runId: string, used: number) => {
    const { revision } = await runCommand("get_packaging_close_plan", { runId }, owner) as { revision: string };
    await runCommand("close_packaging_run", { runId, planRevision: revision, bblDrawn: 0.08, outputs: [{ skuId: catalog.skuId, qtyActual: 8 }], lotCode: `RUN-${runId}`,
      packagedOn: "2026-10-15", locationId: f.wh.id, binId: f.wh.binId, actuals: [{ ...source, used }] }, owner);
  };
  const stock = () => Number(sql(`select sum(qty) from material_movements where material_id='${tray}'`)[0]);

  // A run that is only planned, or was cancelled, has used nothing.
  const cancelled = await schedule();
  await start(cancelled.id);
  await runCommand("cancel_packaging_run", { runId: cancelled.id }, owner);
  const run = await schedule();
  const beforeStart = await preview(92);

  await start(run.id);
  const refusal = new RegExp(`Close RUN-${String(run.run_no).padStart(4, "0")} before counting Run trays`);
  await expect(preview(92)).rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringMatching(refusal) });
  await expect(runCommand("record_material_count", { ...countOf(92), revision: beforeStart.revision }, f.ctx)).rejects.toThrow(refusal);
  expect((await preview(45, f.material.id)).lines).toHaveLength(1);

  // The run used 8 of 100, so the close alone brings stock to the 92 on the shelf and the count changes nothing.
  await close(run.id, 8);
  expect((await preview(92)).lines[0]).toMatchObject({ qty_expected: 92, adjustments: [] });

  // The guide's way out of a short stock: the run used 8 trays where stock showed 5, and 1 is left on the shelf.
  await record(5);
  const short = await schedule();
  await start(short.id);
  await expect(close(short.id, 8)).rejects.toThrow(/insufficient material stock/);
  await close(short.id, 5);
  await record(4);
  const { records } = await runCommand("get_packaging_material_record", { runId: short.id }, owner) as { records: { id: string }[] };
  await runCommand("correct_packaging_material_record", { recordId: records[0].id, reason: "Stock was short at close", actuals: [{ ...source, used: 8 }] }, owner);
  expect(stock()).toBe(1);
});

it("rejects changed stock and lot metadata without recording a count", async () => {
  const f = await fixture();
  const plan = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  await seedMovement(f.b.id, { materialId: f.material.id, locationId: f.wh.id, binId: f.wh.binId, lotId: f.lots[2], qty: 1, type: "receipt", createdBy: f.ctx.userId });
  await expect(runCommand("record_material_count", { ...f.input, revision: plan.revision }, f.ctx)).rejects.toMatchObject({ code: "conflict" });
  const fresh = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  const changed = await admin.from("material_lots").update({ best_by: "2026-10-01" }).eq("id", f.lots[2]);
  if (changed.error) throw changed.error;
  await expect(runCommand("record_material_count", { ...f.input, revision: fresh.revision }, f.ctx)).rejects.toMatchObject({ code: "conflict" });
  expect((await admin.from("material_counts").select("id").eq("brewery_id", f.b.id)).data).toEqual([]);
});

it("includes zero-stock newest lots in overage revisions and rejects unauthorized callers", async () => {
  const f = await fixture();
  const input = { ...f.input, lines: [{ materialId: f.material.id, qty: 65 }] };
  const plan = await runCommand("get_material_count_preview", input, f.ctx) as Plan;
  const lot = await admin.from("material_lots").insert({ brewery_id: f.b.id, material_id: f.material.id, lot_code: "Newest", received_on: "2026-09-01" }).select("id").single();
  if (lot.error) throw lot.error;
  await expect(runCommand("record_material_count", { ...input, revision: plan.revision }, f.ctx)).rejects.toMatchObject({ code: "conflict" });
  const fresh = await runCommand("get_material_count_preview", input, f.ctx) as Plan;
  expect(fresh.lines[0].adjustments.map(row => [row.lot_id, row.delta])).toEqual([[lot.data.id, 5]]);
  const sales = await makeStaffCtx(f.b.id, "sales");
  await expect(runCommand("get_material_count_preview", input, sales)).rejects.toMatchObject({ code: "permission_denied" });
  const other = await makeStaffCtx((await makeBrewery()).id);
  expect((await other.db.rpc("get_material_count_preview", { p_brewery: f.b.id, p_location: f.wh.id, p_bin: f.wh.binId, p_lines: [{ material_id: f.material.id, qty: 65 }] })).error?.code).toBe("42501");
});


it("records equal counts without movements and rejects empty, duplicate, and invalid quantities", async () => {
  const f = await fixture();
  const equal = { ...f.input, lines: [{ materialId: f.material.id, qty: 60 }] };
  const plan = await runCommand("get_material_count_preview", equal, f.ctx) as Plan;
  expect(plan.lines[0].adjustments).toEqual([]);
  const saved = await runCommand("record_material_count", { ...equal, revision: plan.revision }, f.ctx) as { id: string; lines: { movement_ids: string[] }[] };
  expect(saved.lines[0].movement_ids).toEqual([]);
  expect((await admin.from("material_count_lines").select("qty_expected, qty_counted").eq("count_id", saved.id)).data).toEqual([{ qty_expected: 60, qty_counted: 60 }]);
  await expect(runCommand("get_material_count_preview", { ...f.input, lines: [] }, f.ctx)).rejects.toBeDefined();
  await expect(runCommand("get_material_count_preview", { ...f.input, lines: [f.input.lines[0], f.input.lines[0]] }, f.ctx)).rejects.toThrow("once");
  await expect(runCommand("get_material_count_preview", { ...f.input, lines: [{ materialId: f.material.id, qty: 0.00001 }] }, f.ctx)).rejects.toThrow("four decimal");
});

// #1234: autovacuum's SHARE UPDATE EXCLUSIVE lasts a moment; the count
// retries its whole lock set instead of refusing at the first conflict.
it("previews once a brief autovacuum-mode lock on the material ledger is released", async () => {
  const f = await fixture();
  const holder = await pgSession();
  await holder.query("begin; lock table public.material_movements in share update exclusive mode");
  const released = new Promise(resolve => setTimeout(resolve, 300)).then(() => holder.query("commit"));
  expect((await runCommand("get_material_count_preview", f.input, f.ctx) as Plan).lines).toHaveLength(1);
  await released;
});

it.each(["material", "lot", "new lot", "ledger"] as const)("refuses as busy, then recovers, when a concurrent %s writer holds its lock through every retry", async kind => {
  const f = await fixture();
  const plan = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  const writer = spawn("psql", [DB, "-X", "-Atq", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "pipe"] });
  const ended = once(writer, "exit");
  const locked = new Promise<void>((resolve, reject) => {
    let output = "";
    writer.stdout.on("data", data => { output += data.toString(); if (output.includes("COUNT_LOCK_READY")) resolve(); });
    writer.stderr.on("data", data => reject(new Error(data.toString())));
    writer.on("error", reject);
  });
  const statement = kind === "material"
    ? `select id from public.materials where id = '${f.material.id}' for update`
    : kind === "lot"
      ? `update public.material_lots set best_by = '2026-10-01' where id = '${f.lots[2]}'`
      : kind === "new lot"
        ? `insert into public.material_lots (brewery_id, material_id, lot_code, received_on) values ('${f.b.id}', '${f.material.id}', 'Concurrent newest', '2026-09-27')`
        : "lock table public.material_movements in row exclusive mode";
  writer.stdin.write(`begin; ${statement};\n\\echo COUNT_LOCK_READY\n`);
  try {
    await locked;
    await expect(runCommand("get_material_count_preview", f.input, f.ctx)).rejects.toThrow("busy");
    await expect(runCommand("record_material_count", { ...f.input, revision: plan.revision }, f.ctx)).rejects.toThrow("busy");
    // The material writer can finish its UPDATE after the count's busy refusal.
    if (kind === "material") writer.stdin.write(`update public.materials set name = 'Edited hops' where id = '${f.material.id}';\n`);
  } finally { writer.stdin.end("commit;\n"); await ended; }
  const refreshed = await runCommand("get_material_count_preview", f.input, f.ctx) as Plan;
  expect(refreshed.lines).toHaveLength(1);
  if (kind !== "ledger") expect(refreshed.revision).not.toBe(plan.revision);
});


it("replays completed pre-preview requests but refuses new or changed unpreviewed counts", async () => {
  const f = await fixture();
  const requestId = crypto.randomUUID();
  const execution = { requestId, correlationId: crypto.randomUUID() };
  const result = { id: crypto.randomUUID(), counted_on: "2026-09-27", lines: [] };
  const payload = { brewery: f.b.id, location: f.wh.id, bin: f.wh.binId, counted_on: null, lines: [{ material_id: f.material.id, qty: 45 }] };
  sql(`insert into private.command_requests (actor_id, brewery_id, request_id, command_name, payload_hash, result)
    values ('${f.ctx.userId}', '${f.b.id}', '${requestId}', 'record_material_count',
      extensions.digest('${JSON.stringify(payload)}'::jsonb::text, 'sha256'), '${JSON.stringify(result)}'::jsonb)`);
  expect(await runCommand("record_material_count", f.input, f.ctx, execution)).toEqual(result);
  await expect(runCommand("record_material_count", { ...f.input, lines: [{ materialId: f.material.id, qty: 44 }] }, f.ctx, execution)).rejects.toMatchObject({ code: "conflict" });
  await expect(runCommand("record_material_count", f.input, f.ctx)).rejects.toThrow("Preview the count");
  expect((await admin.from("material_counts").select("id").eq("brewery_id", f.b.id)).data).toEqual([]);
});


it("rejects repeated UUID identities regardless of text spelling before planning or writing", async () => {
  const f = await fixture();
  const aliases = [f.material.id.toUpperCase(), f.material.id.replaceAll("-", "")];
  for (const alias of aliases) {
    const lines = [{ material_id: f.material.id, qty: 65 }, { material_id: alias, qty: 65 }];
    const preview = await f.ctx.db.rpc("get_material_count_preview", { p_brewery: f.b.id, p_location: f.wh.id, p_bin: f.wh.binId, p_lines: lines });
    expect(preview.error).toMatchObject({ message: expect.stringContaining("only once") });
    const commit = await f.ctx.db.rpc("record_material_count", { p_brewery: f.b.id, p_location: f.wh.id, p_bin: f.wh.binId, p_counted_on: "2026-09-28", p_lines: lines, p_request_id: crypto.randomUUID(), p_revision: "not-a-valid-preview" });
    expect(commit.error).toMatchObject({ message: expect.stringContaining("only once") });
  }
  await expect(runCommand("get_material_count_preview", { ...f.input, lines: [f.input.lines[0], { ...f.input.lines[0], materialId: f.material.id.toUpperCase() }] }, f.ctx)).rejects.toThrow("only once");
  expect((await admin.from("material_counts").select("id").eq("brewery_id", f.b.id)).data).toEqual([]);
});

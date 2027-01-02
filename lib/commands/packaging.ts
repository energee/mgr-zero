// lib/commands/packaging.ts — turning beer into stock. A packaging run is
// planned against a *brand* and a date ("600 cans of Stout on Friday"), which
// is what a brewer knows first; the tank it draws from is picked later, and
// only then can the run start. The brand is therefore the run's identity and
// the occupancy is optional — see `packaging_runs` in the baseline, whose
// check constraint enforces "no tank, no start" and whose trigger refuses a
// tank already promised to a different brand. Also here: `record_repack`,
// which breaks a composed unit (a case) into the units it is made of — a
// shape change, never a production or a removal.
//
// `product_volume_requirements` (a view) reads these plans back as demand and
// answers the brewhouse's question: what still has to be brewed?
import { z } from "zod";
import { HISTORY_PAGE_SIZE, historyInput, numberedHistorySchema, readHistory, type HistoryRow } from "./history";
import { packagedBbl, packageUnit } from "@/lib/mgr/packaging-runs-view";
import { skuLabel } from "@/lib/mgr/finished-goods-view";
import type { LatePackagingPlan, LatePackagingSource } from "@/lib/mgr/late-packaging";
import { completeRows, defineCommand, defineQuery, inChunks, isoDate, PAGE_SIZE, unwrap, CommandError, type Ctx } from "./registry";

/** A count of one package on a run, as its numeric(12,2) column stores it. */
const packageUnits = z.number().nonnegative().max(9_999_999_999.99).multipleOf(0.01, "Enter package units with at most two decimal places.");

const outputs = z.array(z.object({
  skuId: z.string().uuid(),
  qtyPlanned: packageUnits.describe("Planned package units; keg formats require a whole number"),
}));

const rpcOutputs = (lines: z.infer<typeof outputs>) =>
  lines.map((l) => ({ sku_id: l.skuId, qty_planned: l.qtyPlanned }));

defineCommand({
  name: "schedule_packaging_run",
  description: "Plan a packaging run: the brand being packaged, the date, the units intended, and optionally the tank it draws from",
  compensation: "Reverse with cancel_packaging_run.",
  input: z.object({
    brandId: z.string().uuid(),
    plannedOn: isoDate,
    occupancyId: z.string().uuid().optional(),
    outputs,
  }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("schedule_packaging_run", {
    p_brewery: ctx.breweryId, p_brand: i.brandId, p_planned_on: i.plannedOn,
    p_occupancy: i.occupancyId ?? null, p_outputs: rpcOutputs(i.outputs),
    p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "update_packaging_run",
  description: "Revise a planned run: pick the tank it draws from, replace the planned units, or stamp it started (which needs a tank); a started run's tank and start time cannot change",
  compensation: "Reverse a plan edit with update_packaging_run and the previous values; a started run cannot be unstarted, but cancel_packaging_run cancels it while nothing is recorded.",
  input: z.object({
    runId: z.string().uuid(),
    occupancyId: z.string().uuid().optional(),
    outputs: outputs.optional(),
    startedAt: z.string().datetime().optional(),
    requireUnstarted: z.boolean().optional().describe("Refuse the edit atomically if the run has started; use for planned packages and tank edits, not Add package on a started run"),
  }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_packaging_run", {
    p_brewery: ctx.breweryId, p_run: i.runId, p_occupancy: i.occupancyId ?? null,
    // null means "leave the outputs alone"; [] means "clear them".
    p_outputs: i.outputs === undefined ? null : rpcOutputs(i.outputs),
    p_started_at: i.startedAt ?? null, p_request_id: execution.requestId,
    p_require_unstarted: i.requireUnstarted ?? false,
  })),
});

defineCommand({
  name: "cancel_packaging_run", description: "Cancel a packaging run that has nothing recorded on it, including one started by mistake; keeps the run and its start time in history and refuses recorded physical work",
  compensation: "Cannot be undone; plan a new run with schedule_packaging_run.",
  input: z.object({ runId: z.string().uuid() }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("cancel_packaging_run", {
    p_brewery: ctx.breweryId, p_run: i.runId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "reschedule_packaging_run", description: "Reschedule an unstarted packaging run plan; retains history and refuses recorded physical work",
  compensation: "Reverse with reschedule_packaging_run and the previous date.",
  input: z.object({ runId: z.string().uuid(), plannedOn: isoDate }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("reschedule_packaging_run", {
    p_brewery: ctx.breweryId, p_run: i.runId, p_planned_on: i.plannedOn, p_request_id: execution.requestId,
  })),
});

const packagingActual = z.object({
  materialId: z.string().uuid(), locationId: z.string().uuid(), binId: z.string().uuid(), lotId: z.string().uuid().nullable().describe("The material lot used; null for an untracked material"),
  used: z.number().nonnegative(), loss: z.number().nonnegative(), unused: z.number().nonnegative(),
});
const actualRows = (rows: z.infer<typeof packagingActual>[]) => rows.map(row => ({
  material_id: row.materialId, location_id: row.locationId, bin_id: row.binId, lot_id: row.lotId,
  used: row.used, loss: row.loss, unused: row.unused,
}));

defineCommand({
  name: "release_tank_for_packaging",
  description: "Release a physically empty tank, either at exactly zero after counts close or while its final counts are pending; keeps the original tank stay and posts no stock or loss. Zero requires no unfinished run and leaves no reconciliation pending.",
  compensation: "For a positive balance before reuse, undo a mistaken release with resolve_pending_packaging. Otherwise reconcile the package counts or confirm a full loss. A zero-balance release cannot be undone; barrels drawn cannot be lowered afterwards.",
  input: z.object({
    occupancyId: z.string().uuid(),
    emptiedOn: isoDate,
    confirmInTankBbl: z.number().nonnegative().describe("The exact current tank balance; 0 frees an already-counted empty tank without pending reconciliation, while a positive balance awaits packaging reconciliation. No loss is posted."),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("release_tank_for_packaging", {
    p_brewery: ctx.breweryId, p_occupancy: i.occupancyId, p_on: i.emptiedOn,
    p_confirm_in_tank_bbl: i.confirmInTankBbl, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "resolve_pending_packaging",
  description: "Resolve a released tank with no packages: restore a mistaken release before reuse or record the full confirmed balance as loss on the empty date. Creates no lot or stock.",
  compensation: "A restored stay can be released again. A loss remains in history; record additional packages against it only if actually found.",
  input: z.object({
    occupancyId: z.string().uuid(),
    emptiedOn: isoDate,
    confirmInTankBbl: z.number().positive().describe("The exact availableBbl of this pending stay"),
    emptyTankAction: z.enum(["restore", "loss"]),
    reason: z.string().trim().min(1).describe("Why the tank was released by mistake or the full remaining volume was lost"),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("resolve_pending_packaging", {
    p_brewery: ctx.breweryId, p_occupancy: i.occupancyId, p_on: i.emptiedOn,
    p_confirm_in_tank_bbl: i.confirmInTankBbl, p_action: i.emptyTankAction,
    p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "list_late_packaging_sources",
  description: "List pending packaging reconciliation; with a batch, also list ended tank stays eligible for additional packaging against one exact prior loss",
  input: z.object({ batchId: z.string().uuid().optional() }),
  roles: ["admin", "brewer"],
  handler: async (ctx, i) => (await unwrap(ctx.db.rpc("list_late_packaging_sources", {
    p_brewery: ctx.breweryId, p_batch: i.batchId ?? null,
  }))) as unknown as LatePackagingSource[],
});

const latePackagingInput = z.object({
  occupancyId: z.string().uuid(),
  lossId: z.string().uuid().optional(),
  brandId: z.string().uuid(),
  outputs: z.array(z.object({
    skuId: z.string().uuid(),
    qtyActual: packageUnits,
  })).min(1),
  packagedOn: isoDate,
});

defineQuery({
  name: "get_late_packaging_plan",
  description: "Review materials, additional packaged volume and revised loss and yield for one ended tank stay; pending packaging must use the day the tank emptied",
  input: latePackagingInput,
  roles: ["admin", "brewer"],
  handler: async (ctx, i) => (await unwrap(ctx.db.rpc("get_late_packaging_plan", {
    p_brewery: ctx.breweryId, p_occupancy: i.occupancyId, p_loss: i.lossId ?? null,
    p_brand: i.brandId, p_outputs: i.outputs.map(row => ({ sku_id: row.skuId, qty_actual: row.qtyActual })),
    p_packaged_on: i.packagedOn,
  }))) as unknown as LatePackagingPlan,
});

defineCommand({
  name: "record_late_packaging",
  description: "Reconcile pending packaging or record additional packages from one ended tank stay with a reviewed plan and reason; adds only new stock and preserves the original packaging and unrelated losses",
  compensation: "Cannot be undone; the original stock, tank stay and loss history remain recorded.",
  input: latePackagingInput.extend({
    locationId: z.string().uuid(),
    binId: z.string().uuid(),
    lotCode: z.string().trim().min(1),
    bestBy: isoDate.optional(),
    reason: z.string().trim().min(1).describe("Why these final or additional packaging counts are being recorded after the tank stay ended"),
    reviewKey: z.string().min(1),
    actuals: z.array(packagingActual),
    confirmLossBbl: z.number().nonnegative().optional(),
    confirmGainBbl: z.number().positive().optional(),
  }),
  roles: ["admin", "brewer"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_late_packaging", {
    p_brewery: ctx.breweryId, p_occupancy: i.occupancyId, p_loss: i.lossId ?? null,
    p_brand: i.brandId, p_outputs: i.outputs.map(row => ({ sku_id: row.skuId, qty_actual: row.qtyActual })),
    p_packaged_on: i.packagedOn, p_location: i.locationId, p_bin: i.binId,
    p_lot_code: i.lotCode, p_best_by: i.bestBy ?? null, p_reason: i.reason,
    p_review_key: i.reviewKey, p_actuals: actualRows(i.actuals),
    p_confirm_loss_bbl: i.confirmLossBbl ?? null, p_confirm_gain_bbl: i.confirmGainBbl ?? null, p_request_id: execution.requestId,
  })),
});

// Closing is the moment beer becomes stock. `locationId`/`binId` are required
// rather than derived: a vessel has no location, so the finished goods would
// otherwise have nowhere to land. Missing planned packages settle at zero --
// the run is history once it closes, so "we filled none of those" is stated,
// not left null. The occupancy stays open on purpose: emptying the tank is a
// Imported history (docs/plans/historical-packaging.md): a historical batch's
// packaging as a closed run and lot with the actual quantities, but no stock
// movement, so it never sits on hand. Admin only, before the books opened.
defineCommand({
  name: "record_historical_packaging_run",
  description: "Admin only: record a historical batch's packaging (closed before the books opened) as a closed run and lot with its actual quantities; writes no stock, so nothing goes on hand",
  compensation: "Cannot be undone; historical packaging has no correction.",
  input: z.object({
    batchId: z.string().uuid(),
    packagedOn: isoDate,
    lotCode: z.string().trim().min(1),
    outputs: z.array(z.object({ skuId: z.string().uuid(), qty: packageUnits.positive().describe("Units of the SKU packaged") })).min(1),
  }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_historical_packaging_run", {
    p_brewery: ctx.breweryId, p_batch: i.batchId, p_packaged_on: i.packagedOn, p_lot_code: i.lotCode,
    p_outputs: i.outputs.map((o) => ({ sku_id: o.skuId, qty: o.qty })), p_request_id: execution.requestId,
  })),
});

// cellar decision (`record_cellar_transfer` / ending the occupancy), not a
// side effect of packaging. Stock belongs to Packaged on; future and filed dates
// are refused without closing the run.
defineCommand({
  name: "close_packaging_run",
  description: "Close a started run: record the barrels drawn and the units actually filled, which writes the lot, the production_in stock and the packaging materials consumed; the production_in stock is dated Packaged on, which may not be after today or inside a filed report period",
  compensation: "Cannot be reopened; fix it with correct_packaging_run_outputs or correct_packaging_material_record while the batch is open and its stock unused.",
  input: z.object({
    runId: z.string().uuid(),
    bblDrawn: z.number().nonnegative(),
    outputs: z.array(z.object({ skuId: z.string().uuid(), qtyActual: packageUnits })),
    lotCode: z.string().trim().min(1),
    packagedOn: isoDate,
    bestBy: isoDate.optional(),
    locationId: z.string().uuid(),
    binId: z.string().uuid(),
    actuals: z.array(packagingActual).optional(),
    planRevision: z.string().min(1).optional(),
  }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("close_packaging_run", {
    p_brewery: ctx.breweryId, p_run: i.runId, p_bbl_drawn: i.bblDrawn,
    p_outputs: i.outputs.map((o) => ({ sku_id: o.skuId, qty_actual: o.qtyActual })),
    p_lot_code: i.lotCode, p_packaged_on: i.packagedOn, p_best_by: i.bestBy ?? null,
    p_location: i.locationId, p_bin: i.binId, p_request_id: execution.requestId,
    p_actuals: i.actuals === undefined ? undefined : actualRows(i.actuals), p_plan_revision: i.planRevision,
  })),
});

defineQuery({
  name: "get_packaging_material_plan", description: "Planned packaging materials and stock shortages for unsaved output quantities",
  input: z.object({ outputs }), roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_packaging_material_plan", { p_brewery: ctx.breweryId, p_outputs: rpcOutputs(i.outputs) })),
});
defineQuery({
  name: "get_packaging_close_plan", description: "Reviewed BOM revision, material requirements and exact source balances for a packaging run",
  input: z.object({ runId: z.string().uuid() }), roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_packaging_close_plan", { p_brewery: ctx.breweryId, p_run: i.runId })),
});
defineQuery({
  name: "get_packaging_material_record", description: "Frozen planned and actual packaging materials with append-only correction history",
  input: z.object({ runId: z.string().uuid() }), roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_packaging_material_record", { p_brewery: ctx.breweryId, p_run: i.runId })),
});
defineCommand({
  name: "correct_packaging_material_record", description: "Replace unused packaging material actuals with a reason; preserves history, finished outputs and tank draw",
  compensation: "Reverse by correcting the latest record again with correct_packaging_material_record.",
  input: z.object({ recordId: z.string().uuid().describe("The packaging material record to correct"), reason: z.string().trim().min(1).describe("Why the material record is corrected"), actuals: z.array(packagingActual) }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("correct_packaging_material_record", {
    p_brewery: ctx.breweryId, p_record: i.recordId, p_reason: i.reason, p_actuals: actualRows(i.actuals), p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "get_packaging_output_corrections",
  description: "Reasoned output correction history for a closed packaging run, including the previous and replacement counts and tank draw",
  input: z.object({ runId: z.string().uuid() }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_packaging_output_corrections", { p_brewery: ctx.breweryId, p_run: i.runId })),
});

defineCommand({
  name: "correct_packaging_run_outputs",
  description: "Correct an unused closed run's output quantities and barrels drawn with exact production reversals and replacements; refuses late packaging runs, pending reconciliation, downstream stock use, completed batches and filed periods",
  compensation: "Reverse by correcting the run again with correct_packaging_run_outputs.",
  input: z.object({
    runId: z.string().uuid(),
    previousCorrectionId: z.string().uuid().nullable().describe("Latest output correction ID; null for the first correction"),
    reason: z.string().trim().min(1).describe("Why the run's outputs are corrected"),
    bblDrawn: z.number().nonnegative(),
    outputs: z.array(z.object({ skuId: z.string().uuid(), qtyActual: packageUnits })),
    locationId: z.string().uuid(),
    binId: z.string().uuid(),
  }),
  roles: ["admin", "brewer", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("correct_packaging_run_outputs", {
    p_brewery: ctx.breweryId, p_run: i.runId, p_previous: i.previousCorrectionId,
    p_reason: i.reason, p_bbl_drawn: i.bblDrawn,
    p_outputs: i.outputs.map(row => ({ sku_id: row.skuId, qty_actual: row.qtyActual })),
    p_location: i.locationId, p_bin: i.binId, p_request_id: execution.requestId,
  })),
});

// `record_repack`: breaking a composed unit (a case) into the units it is
// made of. It is a shape change, never a production or a removal, so the
// RPC writes both FG ledger rows under one `ref` and refuses to commit
// unless their volumes cancel. Composition is one level deep (§16.2a), so
// the two SKUs must share a brand and their formats must be joined by
// exactly one `format_components` row; `childQty` is pinned to
// `parentQty ×` that row's quantity. The parent format's BOM decides what
// happens to the packaging that came off — consumed, or returned to the
// shelf. A repack of lotted cases names the lot (`lotId`); both legs carry
// it, so the lot's balance drops and its trace reaches the child units (#613).
defineCommand({
  name: "record_repack",
  description:
    "Break a composed SKU into its component SKU at one bin: paired volume-neutral ledger rows under one ref, plus the parent format's BOM material movements",
  compensation: "Cannot be undone; no command rebuilds the composed package.",
  roles: ["admin", "warehouse"],
  requiresConfirmation: true,
  input: z.object({
    locationId: z.string().uuid(),
    binId: z.string().uuid(),
    parentSkuId: z.string().uuid(),
    parentQty: z.number().positive(),
    childSkuId: z.string().uuid(),
    childQty: z.number().positive(),
    // The finished-goods lot the cases come out of; the child units keep it.
    // Omit only for lot-less stock: a bin holding lotted cases refuses a repack without one.
    lotId: z.string().uuid().optional().describe("The finished-goods lot the cases come out of; omit only for stock with no lot"),
  }),
  handler: async (ctx, i, execution) => {
    const r = (await unwrap(ctx.db.rpc("record_repack", {
      p_brewery: ctx.breweryId, p_location: i.locationId, p_bin: i.binId,
      p_parent_sku: i.parentSkuId, p_parent_qty: i.parentQty,
      p_child_sku: i.childSkuId, p_child_qty: i.childQty, p_lot: i.lotId ?? null,
      p_request_id: execution.requestId,
    }))) as { ref: string; parent_qty: number; child_qty: number };
    return { ref: r.ref, parentQty: r.parent_qty, childQty: r.child_qty };
  },
});

// `list_repack_parents`: the SKUs a repack can break — every composed format
// (one with format_components rows) paired with the one child SKU under the
// same brand that its single component row names. The Repack sheet offers
// exactly these and derives the outbound leg from `child.quantity`, the ratio
// `record_repack` insists on. A parent whose format has several component rows,
// or no child SKU in its brand, comes back with `child: null` so the sheet can
// say why the button is withheld rather than offering a repack the RPC refuses.
export type RepackComponent = { parent_format_id: string; child_format_id: string; qty: number };
export type RepackSku = {
  id: string; name: string; brand_id: string; format_id: string;
  brands: { name: string } | null; formats: { name: string } | null;
  format_volume: { bbl_per_unit: number | null } | null;
};
export type RepackParent = {
  id: string; label: string; unit: string; bblPerUnit: number;
  child: { skuId: string; unit: string; quantity: number } | null;
};

// The pure shaping behind `list_repack_parents`, kept out of the handler so it
// can be proven without a database (tests/audit-quality-fixes.test.ts).
//
// A parent SKU with no `format_volumes` row has an *unknown* barrel volume, not
// a zero one: coercing it to 0 bbl would quietly tell the Repack sheet that
// breaking a case moves no beer. Such a SKU cannot be repacked, so it is
// withheld from the list entirely rather than offered with a false volume.
export function shapeRepackParents(components: RepackComponent[], skus: RepackSku[]): RepackParent[] {
  if (components.length === 0) return [];
  const byParent = new Map<string, RepackComponent[]>();
  for (const c of components) byParent.set(c.parent_format_id, [...(byParent.get(c.parent_format_id) ?? []), c]);
  const byBrandFormat = new Map(skus.map((s) => [`${s.brand_id}:${s.format_id}`, s]));
  const parents: RepackParent[] = [];
  for (const s of skus) {
    const rows = byParent.get(s.format_id);
    if (!rows) continue;
    // `Number(null)` is 0, so the absent value is rejected before coercion;
    // the coercion itself stays because PostgREST may hand back `numeric` as a string.
    const raw = s.format_volume?.bbl_per_unit;
    const bblPerUnit = raw === null || raw === undefined ? NaN : Number(raw);
    if (!Number.isFinite(bblPerUnit)) continue;
    const child = rows.length === 1 ? byBrandFormat.get(`${s.brand_id}:${rows[0].child_format_id}`) : undefined;
    parents.push({
      id: s.id, label: skuLabel(s), unit: s.formats?.name ?? "", bblPerUnit,
      child: child ? { skuId: child.id, unit: child.formats?.name ?? child.name, quantity: Number(rows[0].qty) } : null,
    });
  }
  return parents;
}

defineQuery({
  name: "list_repack_parents",
  description: "Composed SKUs a repack can break, each with the one component SKU (same brand, the format's single component row) it breaks into and how many per unit; child is null when the composition has no single row",
  input: z.object({}), roles: ["admin", "warehouse"],
  handler: async (ctx) => {
    // ponytail: capped, not paged — a brewery's composed formats are a handful; page like list_skus if a catalog ever nears 1000 component rows.
    const components = (await unwrap(ctx.db.from("format_components").select("parent_format_id, child_format_id, qty").eq("brewery_id", ctx.breweryId).limit(1000)) ?? []) as RepackComponent[];
    if (components.length === 0) return [];
    const formatIds = [...new Set(components.flatMap((c) => [c.parent_format_id, c.child_format_id]))];
    const skus = (await unwrap(ctx.db.from("skus").select("id, name, brand_id, format_id, brands(name), formats(name), format_volume:format_volumes(bbl_per_unit)")
      .eq("brewery_id", ctx.breweryId).eq("active", true).in("format_id", formatIds).order("name").order("id").limit(1000)) ?? []) as unknown as RepackSku[];
    return shapeRepackParents(components, skus);
  },
});

type RunRow = {
  id: string; run_no: number; brand_id: string; occupancy_id: string | null;
  planned_on: string; started_at: string | null; closed_at: string | null; cancelled_at: string | null;
  bbl_drawn: number | null; note: string | null;
};

// Shared name lookup for packaging details and batch details, bounded to 100 ids per read.
export async function brandNames(ctx: Ctx, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((v): v is string => !!v))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await inChunks(unique, async chunk => (await unwrap(ctx.db.from("brands").select("id, name")
    .eq("brewery_id", ctx.breweryId).in("id", chunk))) ?? []);
  return new Map(rows.map((r) => [r.id as string, r.name as string]));
}

// A released source is reconciled rather than started or closed normally.
async function runSources(ctx: Ctx, occupancyIds: (string | null)[]) {
  const unique = [...new Set(occupancyIds.filter((v): v is string => !!v))];
  if (unique.length === 0) return new Map<string, { name: string; pending: boolean }>();
  const occs = await inChunks(unique, async chunk => (await unwrap(ctx.db.from("vessel_occupancies").select("id, vessel_id, packaging_pending_on")
    .eq("brewery_id", ctx.breweryId).in("id", chunk))) ?? []);
  const vessels = await inChunks([...new Set(occs.map((o) => o.vessel_id as string))],
    async chunk => (await unwrap(ctx.db.from("vessels").select("id, name").in("id", chunk))) ?? []);
  const names = new Map(vessels.map((v) => [v.id as string, v.name as string]));
  return new Map(occs.map(o => [o.id, { name: names.get(o.vessel_id) ?? "", pending: o.packaging_pending_on !== null }]));
}

type SkuPackage = { id: string; formats: { name: string; package_type: string | null; units_per_case: number | null }; format_volume: { bbl_per_unit: number | string | null } | null };

// Barrels in one actual output. A close freezes the volume on its stock
// movement. A historical run has no movement, so it counts at the format's
// volume today, or null when the format has none.
function outputBbl(frozen: number | string | null, qty: number, perUnit: number | string | null) {
  if (frozen !== null) return Number(frozen);
  return perUnit === null ? null : qty * Number(perUnit);
}

type ByUnit = { unit: ReturnType<typeof packageUnit>; qty: number; bbl: number | null };

// Add one count to its package unit's entry. One unknown volume makes the unit's barrels unknown.
function addToUnit(units: ByUnit[], unit: ByUnit["unit"], qty: number, bbl: number | null) {
  const entry = units.find(other => other.unit === unit);
  if (!entry) units.push({ unit, qty, bbl });
  else {
    entry.qty += qty;
    entry.bbl = entry.bbl === null || bbl === null ? null : entry.bbl + bbl;
  }
}

type RunOutputs = {
  occupancyId: string | null;
  lines: { skuId: string; qtyPlanned: number; format: string; qtyActual: number | null; bbl: number | null }[];
  planned: ByUnit[];
  outputs: ByUnit[];
  /** The day of the run's finished stock, from Packaged on; null when it made none. */
  packagedOn: string | null;
};

// Per run: its planned lines, and its plan and actual output grouped by
// package unit. Summed here rather than in a view: the numbers are a
// convenience for the list, and packaging_run_outputs stays the truth. Runs
// go 100 ids per read, and each read is paged past the 1000-row cap (#469).
// The plan counts at each format's volume today, null when one has none.
async function outputsByRun(ctx: Ctx, runs: Pick<RunRow, "id" | "occupancy_id">[]) {
  const byRun = new Map<string, RunOutputs>(runs.map(run => [run.id, { occupancyId: run.occupancy_id, lines: [], planned: [], outputs: [], packagedOn: null }]));
  const rows = await inChunks([...byRun.keys()], chunk => completeRows("Planned units", start => ctx.db.from("packaging_run_outputs")
    .select("run_id, sku_id, qty_planned, qty_actual, movement:inventory_movements(bbl, occurred_on), run:packaging_runs(occupancy_id)", { count: "exact" })
    .eq("brewery_id", ctx.breweryId).in("run_id", chunk).order("id").range(start, start + PAGE_SIZE - 1)));
  const skus = await inChunks([...new Set(rows.map(r => r.sku_id))], async chunk => ((await unwrap(ctx.db.from("skus")
    .select("id, formats(name, package_type, units_per_case), format_volume:format_volumes(bbl_per_unit)").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []) as unknown as SkuPackage[]);
  const skuById = new Map(skus.map(sku => [sku.id, sku]));

  for (const r of rows) {
    const run = byRun.get(r.run_id)!;
    // A plan can switch tanks and replace its outputs atomically. Check the source in the output's own snapshot.
    if (r.run?.occupancy_id !== run.occupancyId) {
      throw new CommandError("Packaging source changed while loading. Reload and try again.", 409, "conflict");
    }
    const sku = skuById.get(r.sku_id)!;
    const unit = packageUnit(sku.formats);
    const perUnit = sku.format_volume?.bbl_per_unit ?? null;
    const qtyPlanned = Number(r.qty_planned);
    const qtyActual = r.qty_actual === null ? null : Number(r.qty_actual);
    const bbl = qtyActual === null ? null : outputBbl(r.movement?.bbl ?? null, qtyActual, perUnit);
    run.packagedOn ??= r.movement?.occurred_on ?? null;
    run.lines.push({ skuId: r.sku_id, qtyPlanned, format: sku.formats.name, qtyActual, bbl });
    addToUnit(run.planned, unit, qtyPlanned, perUnit === null ? null : qtyPlanned * Number(perUnit));
    if (qtyActual !== null) addToUnit(run.outputs, unit, qtyActual, bbl);
  }
  return byRun;
}

// The saved-run projection uses the same material plan as the schedule sheet,
// joining stock once per page instead of requesting a stock plan per run.
// The listed runs' brand labels are left out: the Labels list on the Packaging
// page owns that need (list_label_needs), so a can run does not read "Label
// short" until its label order is sent. A run plans only its own brand's label.
async function materialShortages(ctx: Ctx, runs: Pick<RunRow, "id" | "brand_id">[]) {
  const brandOf = new Map(runs.map(r => [r.id, r.brand_id]));
  // Per chunk of at most 100 runs, so the excluded labels are at most 100 too.
  const requirements = await inChunks(runs.map(r => r.id), async chunk => {
    const labels = await completeRows("Brand labels", start => ctx.db.from("brands").select("label_material_id", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).in("id", [...new Set(chunk.map(id => brandOf.get(id)!))])
      .not("label_material_id", "is", null).order("id").range(start, start + PAGE_SIZE - 1));
    const labelIds = labels.map(row => row.label_material_id!);
    return completeRows("Packaging materials", start => {
      const query = ctx.db.from("packaging_run_requirements").select("run_id, material_id, short", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("run_id", chunk).gt("short", 0);
      return (labelIds.length > 0 ? query.not("material_id", "in", `(${labelIds.join(",")})`) : query)
        .order("run_id").order("material_id").range(start, start + PAGE_SIZE - 1);
    });
  });
  const materials = await inChunks([...new Set(requirements.map(row => row.material_id!))], chunk =>
    unwrap(ctx.db.from("materials").select("id, name, base_uom").eq("brewery_id", ctx.breweryId).in("id", chunk)).then(rows => rows ?? []));
  const materialById = new Map(materials.map(row => [row.id, row]));
  const byRun = new Map<string, { name: string; short: number; unit: string }[]>();
  for (const row of requirements) {
    const material = materialById.get(row.material_id!)!;
    const shortages = byRun.get(row.run_id!) ?? [];
    shortages.push({ name: material.name, short: Number(row.short), unit: material.base_uom });
    byRun.set(row.run_id!, shortages);
  }
  return byRun;
}

const RUN_COLUMNS = "id, run_no, brand_id, occupancy_id, planned_on, started_at, closed_at, cancelled_at, bbl_drawn, note";

// Brewers can read a run's lot receipt without access to the lots table.
function runLot(ctx: Ctx, runId: string) {
  return unwrap(ctx.db.rpc("get_packaging_run_lot", { p_brewery: ctx.breweryId, p_run: runId }));
}

/** Whether a closed run's counts and materials could ever be corrected. A completed batch refuses both.
 *  correct_packaging_run_outputs also refuses late packaging and a tank still awaiting its counts.
 *  Their other refusals (stock used, a filed report) are left for them to explain. */
async function correctable(ctx: Ctx, run: RunRow, tankPending: boolean) {
  if (!run.closed_at || !run.occupancy_id) return { counts: false, materials: false };
  const row = await unwrap(ctx.db.from("packaging_runs").select("late_physical_draw_bbl, tank:vessel_occupancies(batch:batches(closed_at))")
    .eq("brewery_id", ctx.breweryId).eq("id", run.id).single()) as unknown as { late_physical_draw_bbl: number | null; tank: { batch: { closed_at: string | null } } };
  const materials = row.tank.batch.closed_at === null;
  return { counts: materials && !tankPending && row.late_physical_draw_bbl === null, materials };
}

/** The bin a run's finished goods went to, or null when it never made stock. A correction must keep it. */
async function finishedBin(ctx: Ctx, lotId: string) {
  return unwrap(ctx.db.from("inventory_movements").select("location_id, bin_id")
    .eq("brewery_id", ctx.breweryId).eq("lot_id", lotId).eq("type", "production_in").limit(1).maybeSingle());
}

/** Resolve only the facts needed for this list, for runs on the requested page. */
async function packagingListRows<T extends RunRow>(ctx: Ctx, runs: T[], list: "upcoming" | "history" | "batch") {
  if (runs.length === 0) return [];
  const [brands, vessels, outputs, shortages] = await Promise.all([
    brandNames(ctx, runs.map(r => r.brand_id)),
    runSources(ctx, runs.map(r => r.occupancy_id)),
    outputsByRun(ctx, runs),
    list === "upcoming" ? materialShortages(ctx, runs) : null,
  ]);
  return Promise.all(runs.map(async r => {
    const { lines, planned, outputs: actual, packagedOn } = outputs.get(r.id)!;
    const lot = list === "batch" && r.closed_at ? await runLot(ctx, r.id) : null;
    return {
      ...r,
      brand_name: brands.get(r.brand_id) ?? null,
      vessel_name: r.occupancy_id ? vessels.get(r.occupancy_id)?.name ?? null : null,
      ...(!r.closed_at && !r.cancelled_at && r.occupancy_id && vessels.get(r.occupancy_id)?.pending && { packaging_pending: true }),
      qty_planned: lines.reduce((sum, line) => sum + line.qtyPlanned, 0),
      planned,
      outputs: actual,
      ...(shortages && { shortages: shortages.get(r.id) ?? [] }),
      ...(list === "history" && { packaged_on: packagedOn }),
      ...(list === "batch" && {
        packaged_on: lot?.packaged_on ?? null, lot_code: lot?.code ?? null,
        formats: lines.map(({ format, qtyPlanned, qtyActual, bbl }) => ({ format, qty_planned: qtyPlanned, qty_actual: qtyActual, bbl })),
      }),
    };
  }));
}

defineQuery({
  name: "list_packaging_runs",
  description: "Unfinished packaging runs by planned date, soonest first, with brand, source tank, the plan by package unit (case, keg, or each) with its barrels, and the materials the plan is short of after earlier planned runs take theirs, leaving out a brand's label (list_label_needs has those). Use list_packaging_history for closed or cancelled runs.",
  input: z.object({}), roles: ["admin", "brewer", "warehouse"],
  handler: async (ctx) => {
    const runs = await completeRows("Packaging runs", start => ctx.db.from("packaging_runs").select(RUN_COLUMNS, { count: "exact" })
      .eq("brewery_id", ctx.breweryId).is("closed_at", null).is("cancelled_at", null)
      .order("planned_on").order("id").range(start, start + PAGE_SIZE - 1)) as RunRow[];
    return packagingListRows(ctx, runs, "upcoming");
  },
});

/** PostgREST `or` filter for one batch's packaging runs: drawn from one of its tank stays, or (history) naming the batch. */
async function batchRunsFilter(ctx: Ctx, batchId: string) {
  const tanks = await completeRows("Tank stays", start => ctx.db.from("vessel_occupancies").select("id", { count: "exact" })
    .eq("brewery_id", ctx.breweryId).eq("batch_id", batchId).order("id").range(start, start + PAGE_SIZE - 1));
  const drawnFrom = tanks.length ? `,occupancy_id.in.(${tanks.map(tank => tank.id).join(",")})` : "";
  return `batch_id.eq.${batchId}${drawnFrom}`;
}

/** The brand pick needs all non-cancelled brands. Imported runs have no stock movements,
 *  so only those runs need their actuals counted separately from the live batch balance. */
export async function batchPackagingSummary(ctx: Ctx, batchId: string) {
  const filter = await batchRunsFilter(ctx, batchId);
  const runs = await completeRows("Packaging runs", start => ctx.db.from("packaging_runs")
    .select("id, brand_id, occupancy_id, closed_at", { count: "exact" })
    .eq("brewery_id", ctx.breweryId).is("cancelled_at", null).or(filter).order("id").range(start, start + PAGE_SIZE - 1));
  const brandIds = [...new Set(runs.map(run => run.brand_id))];
  const imported = runs.filter(run => !run.occupancy_id && run.closed_at);
  if (!imported.length) return { brandIds, importedBbl: 0 };
  const outputs = await outputsByRun(ctx, imported);
  return { brandIds, importedBbl: packagedBbl(imported.flatMap(run => outputs.get(run.id)!.outputs)) };
}

defineQuery({
  name: "list_batch_packaging_runs",
  description: "Packaging runs of one batch, oldest planned first: planned, closed and cancelled (cancelled_at set), with brand, tank, quantities by format and totals by unit (case, keg or each). A closed run adds actual quantities, packaged barrels, bbl_drawn, lot_code and packaged_on (closed_at is when it was recorded). An unfinished run has packaging_pending true when its tank was emptied before its packages were counted; other runs omit it. Cans and kegs filled together are one run. Use search_entities to find the batch as Admin or Brewer. Omit page and limit for all runs; for long histories request successive pages with a small limit",
  input: z.object({
    batchId: z.string().uuid(),
    includeCancelled: z.boolean().optional().describe("Set false to omit cancelled packaging runs."),
    page: numberedHistorySchema({}).shape.page,
    limit: historyInput.limit.unwrap().optional(),
  }), roles: ["admin", "brewer", "warehouse"],
  handler: async (ctx, i) => {
    const filter = await batchRunsFilter(ctx, i.batchId);
    const query = ctx.db.from("packaging_runs").select(RUN_COLUMNS, { count: "exact" })
      .eq("brewery_id", ctx.breweryId).or(filter).order("planned_on").order("id");
    if (i.includeCancelled === false) query.is("cancelled_at", null);
    if (i.page !== undefined || i.limit !== undefined) {
      const limit = i.limit ?? HISTORY_PAGE_SIZE;
      const start = ((i.page ?? 1) - 1) * limit;
      const result = await query.range(start, start + limit - 1);
      if (result.error?.code === "PGRST103") return []; // Past the last page.
      const runs = await unwrap(Promise.resolve(result));
      return packagingListRows(ctx, runs as RunRow[], "batch");
    }
    const runs = await completeRows("Packaging runs", start => query.range(start, start + PAGE_SIZE - 1));
    return packagingListRows(ctx, runs as RunRow[], "batch");
  },
});

defineQuery({
  name: "list_packaging_history", description: "One page of closed or cancelled packaging runs, newest created first, with brand, source tank and the plan by package unit (case, keg, or each) with its barrels. A closed run adds its actual output by the same units and packaged_on, the day it was packaged. packaged_on is null for a cancelled run and one that made no stock",
  input: numberedHistorySchema({}), roles: ["admin", "brewer", "warehouse"],
  handler: async (ctx, i) => {
    const q = ctx.db.from("packaging_runs").select(`${RUN_COLUMNS}, created_at`, { count: i.page === undefined ? undefined : "exact" }).eq("brewery_id", ctx.breweryId)
      .or("closed_at.not.is.null,cancelled_at.not.is.null").limit(i.limit + 1);
    const page = await readHistory<RunRow & HistoryRow>(q, i);
    return { ...page, rows: await packagingListRows(ctx, page.rows, "history") };
  },
});

defineQuery({
  name: "get_packaging_run",
  description: "One packaging run with planned and recorded actual outputs, committed lot and packaging dates. Each output has the current bbl_per_unit and the actual bbl frozen on its stock movement. Historical outputs without a movement use the current format volume. Unknown volumes and unrecorded actuals have null bbl. counts_correctable is false when correct_packaging_run_outputs would always refuse the run, and materials_correctable when correct_packaging_material_record would; finished_bin is the bin its stock went to, null when it made none",
  input: z.object({ runId: z.string().uuid() }), roles: ["admin", "brewer", "warehouse"],
  handler: async (ctx, i) => {
    const run = (await unwrap(ctx.db.from("packaging_runs").select(RUN_COLUMNS)
      .eq("brewery_id", ctx.breweryId).eq("id", i.runId).maybeSingle())) as RunRow | null;
    if (!run) throw new CommandError("packaging run not found", 404, "not_found");

    const [brands, vessels, rows, lot] = await Promise.all([
      brandNames(ctx, [run.brand_id]),
      runSources(ctx, [run.occupancy_id]),
      unwrap(ctx.db.from("packaging_run_outputs")
        .select("id, sku_id, qty_planned, qty_actual, movement:inventory_movements(bbl)")
        .eq("brewery_id", ctx.breweryId).eq("run_id", i.runId).order("id")).then((r) => r ?? []),
      runLot(ctx, i.runId),
    ]);
    const skus = (await unwrap(ctx.db.from("skus").select("id, name, formats(package_type), format_volume:format_volumes(bbl_per_unit)")
      .eq("brewery_id", ctx.breweryId).in("id", [...new Set(rows.map((o) => o.sku_id as string))]))) ?? [];
    const [correction, finished_bin] = await Promise.all([
      correctable(ctx, run, run.occupancy_id ? vessels.get(run.occupancy_id)!.pending : false),
      lot ? finishedBin(ctx, (lot as { id: string }).id) : null,
    ]);
    const skuNames = new Map(skus.map((s) => [s.id as string, s.name as string]));
    // Close packaging run starts Barrels drawn from these (#1508); no format_volumes row is an unknown volume, not 0.
    const bblPerUnit = new Map(skus.map((s) => {
      const raw = (s.format_volume as { bbl_per_unit: number | string | null } | null)?.bbl_per_unit;
      return [s.id as string, raw === null || raw === undefined ? null : Number(raw)];
    }));
    // A keg output is counted in whole kegs; close_packaging_run refuses a fraction (#1477).
    const kegSkus = new Set(skus.filter((s) => (s.formats as { package_type: string } | null)?.package_type === "keg").map((s) => s.id as string));

    return {
      lot, counts_correctable: correction.counts, materials_correctable: correction.materials, finished_bin,
      run: {
        ...run,
        brand_name: brands.get(run.brand_id) ?? null,
        vessel_name: run.occupancy_id ? vessels.get(run.occupancy_id)?.name ?? null : null,
        ...(!run.closed_at && !run.cancelled_at && run.occupancy_id && vessels.get(run.occupancy_id)?.pending && { packaging_pending: true }),
      },
      outputs: rows.map((o) => {
        const perUnit = bblPerUnit.get(o.sku_id) ?? null;
        const qty = o.qty_actual === null ? null : Number(o.qty_actual);
        return {
          id: o.id, sku_id: o.sku_id, qty_planned: Number(o.qty_planned), qty_actual: qty,
          sku_name: skuNames.get(o.sku_id) ?? null, whole: kegSkus.has(o.sku_id),
          bbl_per_unit: perUnit, bbl: qty === null ? null : outputBbl(o.movement?.bbl ?? null, qty, perUnit),
        };
      }).sort((a, b) => (a.sku_name ?? "").localeCompare(b.sku_name ?? "")), // Replacing outputs gives them new ids.
    };
  },
});

// Both the schedule choices and the readiness/heel decisions start with these
// same open occupancies. Every related lookup is bounded by ids, not row count.
async function readOccupancies(ctx: Ctx) {
  const occupied = await completeRows("Open tanks", start => ctx.db.from("occupancy_volumes")
    .select("occupancy_id, vessel_id, batch_id, started_at, bbl, outgoing:transfers!transfers_from_occupancy_id_brewery_id_fkey(id)", { count: "exact" })
    .limit(1, { referencedTable: "outgoing" })
    .eq("brewery_id", ctx.breweryId).is("ended_at", null)
    .order("started_at").order("occupancy_id").range(start, start + PAGE_SIZE - 1));
  const [vessels, batches] = await Promise.all([
    inChunks([...new Set(occupied.map(row => row.vessel_id!))], chunk =>
      unwrap(ctx.db.from("vessels").select("id, name, kind").eq("brewery_id", ctx.breweryId).in("id", chunk)).then(rows => rows ?? [])),
    inChunks([...new Set(occupied.map(row => row.batch_id!))], chunk =>
      unwrap(ctx.db.from("batches").select("id, batch_no, intended_brand_id").eq("brewery_id", ctx.breweryId).in("id", chunk)).then(rows => rows ?? [])),
  ]);
  const vesselById = new Map(vessels.map(row => [row.id, row]));
  const batchById = new Map(batches.map(row => [row.id, row]));
  const brands = await brandNames(ctx, batches.map(row => row.intended_brand_id));
  const occupancies = occupied.map(row => {
    const batch = batchById.get(row.batch_id!);
    const intended = batch?.intended_brand_id ?? null;
    return {
      occupancy_id: row.occupancy_id!,
      vessel_id: row.vessel_id!,
      vessel_name: vesselById.get(row.vessel_id!)?.name ?? null,
      batch_id: row.batch_id!,
      batch_no: batch?.batch_no ?? null,
      brand_id: intended,
      brand_name: intended ? brands.get(intended) ?? null : null,
      started_at: row.started_at!,
      bbl: Number(row.bbl),
      has_transfer_out: row.outgoing.length > 0,
    };
  });
  return { occupancies, briteIds: new Set(vessels.filter(vessel => vessel.kind === "brite").map(vessel => vessel.id)) };
}

async function packagingTanks(ctx: Ctx) {
  const [{ occupancies, briteIds }, planned] = await Promise.all([
    readOccupancies(ctx),
    completeRows("Packaging sources", start => ctx.db.from("packaging_runs").select("occupancy_id", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).is("closed_at", null).is("cancelled_at", null).not("occupancy_id", "is", null)
      .order("id").range(start, start + PAGE_SIZE - 1)),
  ]);
  const plannedIds = new Set(planned.map(run => run.occupancy_id));
  return {
    occupancies, planned,
    ready: occupancies.filter(row => row.bbl > 0 && briteIds.has(row.vessel_id) && !plannedIds.has(row.occupancy_id)),
  };
}

defineQuery({
  name: "get_packaging_tanks",
  description: "Open tank choices, brite tanks ready to package, and the source occupancy IDs of unfinished packaging runs, read together without pricing material plans",
  input: z.object({}), roles: ["admin", "brewer", "warehouse"],
  handler: packagingTanks,
});

defineQuery({
  name: "list_occupancies",
  description: "Tanks with beer in them right now: the vessel, the batch, the brand it intends and how many barrels are left. readyToPackage keeps only brite tanks that no unfinished packaging run draws from",
  input: z.object({ readyToPackage: z.boolean().optional().describe("Only beer in a brite tank with no unfinished packaging run planned from it") }),
  roles: ["admin", "brewer", "warehouse"],
  handler: async (ctx, i) => i.readyToPackage ? (await packagingTanks(ctx)).ready : (await readOccupancies(ctx)).occupancies,
});

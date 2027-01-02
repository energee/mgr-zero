import { z } from "zod";
import { numberedHistorySchema, readHistory, type HistoryRow } from "./history";
import { defineCommand, defineQuery, unwrap, completeRows, inChunks, PAGE_SIZE, Ctx, CommandExecution, CommandError, STAFF_ROLES } from "./registry";
import { stockLine } from "./stock-line";
import { movementInput } from "./movement-input";
import type { Database } from "@/lib/supabase/database";
import { Constants } from "@/lib/supabase/database.generated";
import { docNo, runNo, trfNo } from "@/lib/mgr/doc-no";
import { LOCATION_USES, PACKAGE_TYPES } from "@/lib/mgr/enums";
import { formatDate } from "@/lib/date-format";

/**
 * Appends an inventory movement through its security-definer RPC. `binId` is
 * required: every ledger row names a bin and there is no default bin. `bbl`
 * is not supplied: the DB trigger (enforce_bbl_integrity, 00001_baseline.sql)
 * computes it from `qty * skus.bbl_per_unit`.
 */
export function insertMovement(ctx: Ctx, input: z.infer<typeof movementInput>, execution: CommandExecution) {
  return unwrap(ctx.db.rpc("record_inventory_movement", {
    p_brewery: ctx.breweryId, p_sku: input.skuId, p_location: input.locationId, p_bin: input.binId, p_qty: input.qty,
    p_type: input.type, p_sale_channel: input.saleChannelId ?? null, p_dest_state: input.destState ?? null,
    p_note: input.note ?? null, p_lot: input.lotId ?? null, p_request_id: execution.requestId, p_counted_on: input.countedOn,
    p_origin: execution.origin ?? "ui", p_conversation: execution.conversationId ?? null, p_preview_token: execution.previewToken ?? null,
  }));
}

defineCommand({
  name: "record_movement", description: "Adjust stock, or record beer lost, broken or sampled, by appending one inventory movement (immutable; corrections are reversals); depletion names a saleChannelId, which no other supported type may carry; an adjustment counted on an earlier day takes countedOn",
  compensation: "Reverse with reverse_inventory_movement for a standalone adjustment, loss, depletion, destruction, sample or festival removal; other types cannot be reversed.",
  input: movementInput, roles: ["admin", "warehouse"],
  risk: "append_only", requiresConfirmation: true,
  idempotency: "dedupe", offlineReplay: false, atomicity: "rpc",
  preview: async (ctx, input, conversationId) => {
    // The preview has no day, so refuse one rather than record the count as today's.
    if (input.countedOn) throw new CommandError("Ask MGR cannot date a count. Use Record movement on Inventory and set Counted on.");
    const preview = await unwrap(ctx.db.rpc("preview_inventory_movement", {
      p_brewery: ctx.breweryId, p_sku: input.skuId, p_location: input.locationId, p_bin: input.binId, p_qty: input.qty,
      p_type: input.type, p_sale_channel: input.saleChannelId ?? null, p_dest_state: input.destState ?? null,
      p_note: input.note ?? null, p_lot: input.lotId ?? null, p_conversation: conversationId,
    }));
    if (!preview) throw new CommandError("Inventory preview unavailable", 500);
    return preview;
  },
  handler: (ctx, input, execution) => insertMovement(ctx, input, execution),
});

defineCommand({
  name: "reverse_inventory_movement", description: "Reverse one standalone adjustment, loss, depletion, destruction, sample or festival removal with an exact linked opposite entry, which reports count on the day it is saved; compound movements and taproom counts keep their correction owner",
  compensation: "Cannot be undone; a reversal cannot be reversed, so enter the movement again with record_movement.",
  input: z.object({ movementId: z.string().uuid(), note: z.string().trim().min(1) }), roles: ["admin", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("reverse_inventory_movement", {
    p_brewery: ctx.breweryId, p_movement: i.movementId, p_note: i.note, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "record_bin_count", description: "Record one count of the beer in a warehouse bin: whole packages per SKU and lot, posting an adjustment for each line that differs and nothing for one that matches; refuses all of it, naming every beer at fault, when stock changed since qtyBefore was read or is a part package, a counted beer (any of its packages) is on a started packaging run, in unreconciled tank packaging, on an open transfer (unless its route has not departed), or refused at a delivery and not yet returned, or the bin holds the taproom's beer (record_taproom_count)",
  compensation: "Record a corrected count with record_bin_count and the same countedOn. A line counted today can instead be reversed with reverse_inventory_movement.",
  input: z.object({
    binId: z.string().uuid(), countedOn: z.string().date().optional().describe("The brewery-local day of the count; left out means today. An earlier day is refused for beer that moved since"),
    lines: z.array(z.object({
      skuId: z.string().uuid(), lotId: z.string().uuid().nullable().describe("The lot counted; null for stock recorded without one"),
      qtyBefore: z.number().describe("The quantity get_bin_move_stock showed for this SKU and lot"),
      qty: z.number().int().nonnegative().describe("Whole packages counted"),
    })).min(1),
  }),
  roles: ["admin", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_bin_count", {
    p_brewery: ctx.breweryId, p_bin: i.binId, p_counted_on: i.countedOn ?? null, p_request_id: execution.requestId,
    p_lines: i.lines.map(line => ({ sku_id: line.skuId, lot_id: line.lotId, qty_before: line.qtyBefore, qty: line.qty })),
  })),
});

/** A beer in a bin that record_bin_count would refuse because of an unfinished entry, and the reason it gives. */
export type BinCountBlock = { sku_id: string; reason: string };
defineQuery({
  name: "get_bin_count_blocks", description: "The beers in one bin that record_bin_count would refuse because of an unfinished entry, each with the reason: an open packaging run, unreconciled tank packaging, an unfinished transfer, or a refused delivery with no return recorded. Read it before counting; a beer not listed can still be refused for the other reasons record_bin_count gives",
  input: z.object({ binId: z.string().uuid() }), roles: ["admin", "warehouse"],
  handler: async (ctx, i): Promise<BinCountBlock[]> => (await unwrap(ctx.db.rpc("bin_count_blocks", { p_brewery: ctx.breweryId, p_bin: i.binId }))) ?? [],
});

defineCommand({
  name: "set_taproom_par", description: "Set a taproom par for an active SKU, or use zero to remove it. A switched-off SKU keeps its par and refuses changes until switched back on.",
  compensation: "Reverse with set_taproom_par and the previous quantity.",
  input: z.object({ locationId: z.string().uuid(), skuId: z.string().uuid(), parQty: z.number().nonnegative().multipleOf(0.01).describe("Units to keep at this location, to two decimal places; 0 removes the par") }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_taproom_par", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_sku: i.skuId,
    p_par_qty: i.parQty, p_request_id: execution.requestId,
  })),
});

/**
 * Sets (or releases) the standing taproom allocation for a SKU at a location —
 * inventory reserved against ATP without an order line (e.g. house pours,
 * events). Find-then-write (open row may need update, insert, or release), so
 * it is one plpgsql function per iron rule 5 (set_standing_allocation_impl,
 * latest in 20261021095000_raise_atp_lock.sql). qty 0 releases the open
 * allocation, if any.
 */
defineCommand({
  name: "set_standing_allocation", description: "Set or release a standing taproom allocation (source 'taproom_standing') for a SKU at a location; returns an ATP soft warning. A hold on a switched-off SKU reserves existing stock without restoring sales or replenishment.",
  compensation: "Reverse with set_standing_allocation and the previous quantity, or 0 to release it.",
  input: z.object({ locationId: z.string().uuid(), skuId: z.string().uuid(), qty: z.number().nonnegative().multipleOf(0.01).describe("Units of the SKU to hold for this location, to two decimal places; 0 releases the allocation") }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_standing_allocation", {
    p_location: i.locationId, p_sku: i.skuId, p_qty: i.qty, p_request_id: execution.requestId,
  })),
});

const bySku = z.object({ skuId: z.string().uuid().optional() });
const readRoles = ["admin", "sales", "warehouse"] as const;

type OnHandRow = { brewery_id: string; sku_id: string; location_id: string; qty: number };
type BinOnHandRow = OnHandRow & { bin_id: string };
type AtpRow = { brewery_id: string; sku_id: string; qty: number; on_tap: number };

defineQuery({
  name: "get_on_hand", description: "Physical on-hand quantity per SKU and location. Pass skuId for one SKU; omit it for every SKU. Use it for where stock sits; use get_atp for what can still be promised, since on-hand ignores open allocations.",
  input: bySku, roles: [...readRoles],
  handler: async (ctx, i) => {
    const rows = await completeRows<OnHandRow>("On-hand stock", async (_, after) => {
      let q = ctx.db.from("on_hand").select("brewery_id, sku_id, location_id, qty").eq("brewery_id", ctx.breweryId);
      let counted = ctx.db.from("on_hand").select("sku_id", { count: "exact", head: true }).eq("brewery_id", ctx.breweryId);
      if (i.skuId) q = q.eq("sku_id", i.skuId);
      if (i.skuId) counted = counted.eq("sku_id", i.skuId);
      if (after) q = q.or(`sku_id.gt.${after.sku_id},and(sku_id.eq.${after.sku_id},location_id.gt.${after.location_id})`);
      const [result, count] = await Promise.all([q.order("sku_id").order("location_id").limit(PAGE_SIZE), counted]);
      return { ...result, count: count.count, error: result.error ?? count.error };
    }, row => `${row.sku_id}\0${row.location_id}`);
    const labels = await inChunks([...new Set(rows.map(row => row.location_id))],
      async chunk => (await unwrap(ctx.db.from("locations").select("id, name").eq("brewery_id", ctx.breweryId).in("id", chunk))) ?? []);
    const names = new Map(labels.map(label => [label.id, label.name]));
    return rows.map(row => {
      const name = names.get(row.location_id);
      if (name === undefined) throw new CommandError("Location labels changed while loading. Reload and try again.", 409, "conflict");
      return { ...row, locations: { name } };
    });
  },
});

// A bin move inside one location: paired ledger rows, no document (spec
// 2026-09-06 Decision 5). Two locations is create_stock_transfer; the RPC says so.
defineCommand({
  name: "move_stock_bin", description: "Move stock between two bins of one location: paired ledger rows, no transfer document; a cross-location pair is refused",
  compensation: "Reverse with move_stock_bin in the opposite direction.",
  roles: ["admin", "warehouse"],
  input: stockLine.safeExtend({ materialLotId: z.string().uuid().optional(), skuLotId: z.string().uuid().optional() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("move_stock_bin", {
    p_brewery: ctx.breweryId, p_sku: i.skuId ?? null, p_material: i.materialId ?? null, p_keg_pool: i.kegPoolId ?? null, p_keg_size: i.kegSize ?? null,
    p_material_lot: i.materialLotId ?? null, p_sku_lot: i.skuLotId ?? null, p_qty: i.qty, p_from_bin: i.fromBinId, p_to_bin: i.toBinId, p_note: i.note ?? null, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "get_bin_on_hand", description: "On-hand quantity per SKU, location and bin, optionally for one SKU or location; use it to see which bin holds stock, and get_on_hand for totals by location",
  input: z.object({ skuId: z.string().uuid().optional(), locationId: z.string().uuid().optional() }), roles: [...readRoles],
  handler: (ctx, i) => completeRows<BinOnHandRow>("Bin stock", async (_, after) => {
    let q = ctx.db.from("bin_on_hand").select("brewery_id, sku_id, location_id, bin_id, qty").eq("brewery_id", ctx.breweryId);
    let counted = ctx.db.from("bin_on_hand").select("sku_id", { count: "exact", head: true }).eq("brewery_id", ctx.breweryId);
    if (i.skuId) q = q.eq("sku_id", i.skuId);
    if (i.skuId) counted = counted.eq("sku_id", i.skuId);
    if (i.locationId) q = q.eq("location_id", i.locationId);
    if (i.locationId) counted = counted.eq("location_id", i.locationId);
    if (after) q = q.or(`sku_id.gt.${after.sku_id},and(sku_id.eq.${after.sku_id},location_id.gt.${after.location_id}),and(sku_id.eq.${after.sku_id},location_id.eq.${after.location_id},bin_id.gt.${after.bin_id})`);
    const [result, count] = await Promise.all([q.order("sku_id").order("location_id").order("bin_id").limit(PAGE_SIZE), counted]);
    return { ...result, count: count.count, error: result.error ?? count.error };
  }, row => `${row.sku_id}\0${row.location_id}\0${row.bin_id}`),
});

defineQuery({
  name: "get_atp", description: "Available-to-promise per SKU: on-hand minus open allocations and minus our own kegs on tap (on_tap), across all locations. Pass skuId for one SKU; omit it for every SKU. Use it to answer whether an order can be filled; use get_on_hand for where stock sits by location.",
  input: bySku, roles: [...readRoles],
  handler: (ctx, i) => completeRows<AtpRow>("Available stock", async (_, after) => {
    let q = ctx.db.from("atp").select("brewery_id, sku_id, qty, on_tap").eq("brewery_id", ctx.breweryId);
    let counted = ctx.db.from("atp").select("sku_id", { count: "exact", head: true }).eq("brewery_id", ctx.breweryId);
    if (i.skuId) q = q.eq("sku_id", i.skuId);
    if (i.skuId) counted = counted.eq("sku_id", i.skuId);
    if (after) q = q.gt("sku_id", after.sku_id);
    const [result, count] = await Promise.all([q.order("sku_id").limit(PAGE_SIZE), counted]);
    return { ...result, count: count.count, error: result.error ?? count.error };
  }, row => row.sku_id),
});

export type InventoryValue = Pick<Database["public"]["Views"]["inventory_value"]["Row"], "value_cents" | "uncosted_qty">;

defineQuery({
  name: "get_inventory_value", description: "Current finished-goods value at frozen packaging-close cost, with the units lacking a cost",
  input: z.object({}), roles: ["admin", "sales"],
  handler: async (ctx): Promise<InventoryValue> => {
    const row = await unwrap(ctx.db.from("inventory_value").select("value_cents, uncosted_qty").eq("brewery_id", ctx.breweryId).maybeSingle());
    // The view groups stock rows by brewery; no row means no stock, worth nothing.
    return row ?? { value_cents: 0, uncosted_qty: 0 };
  },
});

/** Resolve polymorphic movement references only to documents visible to this caller, each with the customer it is for, if any. */
export async function movementReferences(ctx: Ctx, references: (string | null)[]) {
  const refs = [...new Set(references.filter((ref): ref is string => ref !== null))];
  const labels = new Map<string, { ref_label: string; ref_kind: "order" | "run" | "transfer" | "invoice" | "delivery" | "count"; customer?: string }>();
  if (!refs.length) return labels;
  const [orders, runs, transfers, invoices, deliveries, counts] = await Promise.all([
    inChunks(refs, async chunk => (await unwrap(ctx.db.from("orders").select("id, order_no, customers(name)").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []),
    inChunks(refs, async chunk => (await unwrap(ctx.db.from("packaging_runs").select("id, run_no").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []),
    inChunks(refs, async chunk => (await unwrap(ctx.db.from("stock_transfers").select("id, transfer_no").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []),
    inChunks(refs, async chunk => (await unwrap(ctx.db.from("invoices").select("id, invoice_no, customers(name)").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []),
    inChunks(refs, async chunk => (await unwrap(ctx.db.from("deliveries").select("id, shipments(orders(order_no, customers(name)))").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []),
    inChunks(refs, async chunk => (await unwrap(ctx.db.from("taproom_counts").select("id, counted_on").eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []),
  ]);
  for (const row of orders) labels.set(row.id, { ref_label: docNo("ORD", row.order_no, "Order"), ref_kind: "order", customer: row.customers?.name });
  for (const row of runs) labels.set(row.id, { ref_label: runNo(row.run_no), ref_kind: "run" });
  for (const row of transfers) labels.set(row.id, { ref_label: trfNo(row.transfer_no), ref_kind: "transfer" });
  for (const row of invoices) labels.set(row.id, { ref_label: docNo("CM", row.invoice_no, "Credit memo"), ref_kind: "invoice", customer: row.customers?.name });
  for (const row of deliveries) {
    const order = row.shipments?.orders;
    if (order) labels.set(row.id, { ref_label: `Refused delivery · ${docNo("ORD", order.order_no, "Order")}`, ref_kind: "delivery", customer: order.customers?.name });
  }
  for (const row of counts) labels.set(row.id, { ref_label: `Count ${formatDate(row.counted_on)}`, ref_kind: "count" });
  return labels;
}

defineQuery({
  name: "list_movements", description: "Immutable movements newest-first as { rows, nextCursor }, plus total for a numbered page, with location (name and uses), bin and lot labels, resolved source document ref_label and ref_kind, and reversal links; type keeps one movement type; movementId selects an original and its exact compensation",
  input: numberedHistorySchema({ skuId: z.string().uuid().optional(), type: z.enum(Constants.public.Enums.movement_type).optional().describe("Keep only movements of this type"), movementId: z.string().uuid().optional() }),
  roles: [...readRoles],
  handler: async (ctx, i) => {
    let q = ctx.db.from("inventory_movements").select("*, locations(name, uses), bins(name), lots!inventory_movements_lot_fk(code)", { count: i.page === undefined ? undefined : "exact" }).eq("brewery_id", ctx.breweryId)
      .limit(i.limit + 1);
    if (i.skuId) q = q.eq("sku_id", i.skuId);
    if (i.type) q = q.eq("type", i.type);
    if (i.movementId) q = q.or(`id.eq.${i.movementId},compensates_id.eq.${i.movementId}`);
    const page = await readHistory<Database["public"]["Tables"]["inventory_movements"]["Row"] & HistoryRow>(q, i);
    const rows = page.rows;
    if (!rows.length) return page;
    const [corrections, references] = await Promise.all([
      unwrap(ctx.db.from("inventory_movements").select("id, compensates_id")
        .eq("brewery_id", ctx.breweryId).in("compensates_id", rows.map(r => r.id))),
      movementReferences(ctx, rows.map(row => row.ref)),
    ]);
    return { ...page, rows: rows.map(row => {
      const reference = references.get(row.ref ?? "");
      return { ...row, ref_label: reference?.ref_label ?? null, ref_kind: reference?.ref_kind ?? null, reversed_by: corrections?.find(c => c.compensates_id === row.id)?.id ?? null };
    }) };
  },
});

defineQuery({
  name: "get_inventory_sku", description: "One inventory SKU with brand and format, including inactive and zero-stock history",
  input: z.object({ skuId: z.string().uuid() }), roles: [...readRoles],
  handler: async (ctx, i) => {
    const row = await unwrap(ctx.db.from("skus").select("id, name, active, brands(name), formats(name)")
      .eq("brewery_id", ctx.breweryId).eq("id", i.skuId).maybeSingle());
    if (!row) throw new CommandError("SKU not found", 404, "not_found");
    return row;
  },
});

defineQuery({
  name: "get_inventory_lot", description: "The display code of one existing finished-goods lot, including lots with no remaining stock; null when not visible",
  input: z.object({ lotId: z.string().uuid().describe("The finished-goods lot to read") }), roles: [...readRoles],
  handler: (ctx, i) => unwrap(ctx.db.from("lots").select("id, code")
    .eq("brewery_id", ctx.breweryId).eq("id", i.lotId).maybeSingle()),
});

defineQuery({
  // Brewers read SKUs too: the packaging pages pick the SKU a run fills.
  name: "list_skus", description: "SKUs with their brand (name and alias) and format, alphabetical; saleChannelId keeps only SKUs active and priced on that channel, each with its unit_price_cents there; packageType keeps only SKUs whose format is that package; brandId keeps only one brand's",
  input: z.object({
    saleChannelId: z.string().uuid().optional().describe("Keep only SKUs a wholesale order on this sale channel can price"),
    active: z.boolean().optional().describe("Keep only active or inactive SKUs when supplied"),
    packageType: z.enum(PACKAGE_TYPES).optional().describe("Keep only SKUs whose format packages this type"),
    brandId: z.string().uuid().optional().describe("Keep only SKUs of this brand"),
  }), roles: STAFF_ROLES,
  handler: async (ctx, i) => {
    // `formats!inner` turns the format embed into a filter; the count joins the same way, or paging waits for rows the filter removed.
    const formats = i.packageType ? "formats!inner" : "formats";
    const rows = await completeRows("SKU list", async (_, after?: { id: string }) => {
      let query = ctx.db.from("skus")
        .select(`id, name, active, brand_id, format_id, brands(name, alias), ${formats}(name, bbl_per_unit, package_type), format_volume:format_volumes(bbl_per_unit)`)
        .eq("brewery_id", ctx.breweryId).order("id").limit(PAGE_SIZE);
      if (after) query = query.gt("id", after.id);
      let count = ctx.db.from("skus").select(i.packageType ? "id, formats!inner(package_type)" : "id", { count: "exact", head: true }).eq("brewery_id", ctx.breweryId);
      for (const [column, value] of [["active", i.active], ["formats.package_type", i.packageType], ["brand_id", i.brandId]] as const) {
        if (value !== undefined) { query = query.eq(column, value); count = count.eq(column, value); }
      }
      const [result, counted] = await Promise.all([query, count]);
      return { ...result, count: counted.count, error: result.error ?? counted.error };
    }, row => row.id);
    const sorted = rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const channel = i.saleChannelId;
    if (!channel) return sorted;
    // sku_prices is the same resolution create_order prices a line with. Row security on channel_prices, which it reads,
    // admits only Admin, Sales and Pricing manager, so any other role gets an empty list and no price (tests/pricing.test.ts).
    const priced = await completeRows("SKU prices", start => ctx.db.from("sku_prices").select("sku_id, unit_price_cents", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("sale_channel_id", channel).eq("active", true)
      .order("sku_id").range(start, start + PAGE_SIZE - 1));
    const prices = new Map(priced.map(p => [p.sku_id, p.unit_price_cents]));
    return sorted.filter(sku => prices.has(sku.id)).map(sku => ({ ...sku, unit_price_cents: prices.get(sku.id) }));
  },
});

defineQuery({
  // Brewers read locations too: a packaging run puts its output somewhere.
  name: "list_locations", description: "Locations and what each is used for, alphabetical; `use` keeps only the places put to that use (a place with several uses answers to each of them)",
  input: z.object({ use: z.enum(LOCATION_USES).optional() }), roles: STAFF_ROLES,
  handler: async (ctx, i) => {
    // Postgres does the membership test (`uses @> {use}`): asking for taprooms
    // and scanning the answer would spend the row cap on locations the caller
    // is about to throw away. The count is filtered the same way, or the page
    // loop would wait for rows the filter already removed.
    const rows = await completeRows("Location list", async (_, after?: { id: string }) => {
      let query = ctx.db.from("locations").select("id, name, uses").eq("brewery_id", ctx.breweryId).order("id").limit(PAGE_SIZE);
      if (i.use) query = query.contains("uses", [i.use]);
      if (after) query = query.gt("id", after.id);
      let count = ctx.db.from("locations").select("id", { count: "exact", head: true }).eq("brewery_id", ctx.breweryId);
      if (i.use) count = count.contains("uses", [i.use]);
      const [result, counted] = await Promise.all([query, count]);
      return { ...result, count: counted.count, error: result.error ?? counted.error };
    }, row => row.id);
    return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  },
});

defineQuery({
  name: "list_standing_allocations", description: "Open standing taproom allocations (source 'taproom_standing'), with SKU names",
  input: z.object({ locationId: z.string().uuid().optional() }), roles: [...readRoles],
  handler: (ctx, i) => completeRows("Standing allocations", start => {
    let q = ctx.db.from("allocations").select("id, sku_id, qty, ref, skus(name)", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("source", "taproom_standing").eq("status", "open");
    if (i.locationId) q = q.eq("ref", i.locationId);
    return q.order("id").range(start, start + PAGE_SIZE - 1);
  }),
});

export type BinMoveStock = {
  bin_id: string; kind: "sku" | "material" | "keg"; stock_id: string; lot_id: string | null;
  keg_size: string | null; name: string; unit: string; lot_code: string | null; qty: number;
};
defineQuery({
  name: "get_bin_move_stock", description: "Stock by bin and explicit lot identity at one location, including untracked stock and empty keg sizes",
  input: z.object({ locationId: z.string().uuid() }), roles: ["admin", "warehouse"],
  // Read all grouped sources, not just PostgREST's first 1,000 rows.
  handler: async (ctx, i) => await completeRows("Bin stock", start => ctx.db.from("bin_move_stock").select("bin_id, kind, stock_id, lot_id, keg_size, name, unit, lot_code, qty", { count: "exact" })
    .eq("brewery_id", ctx.breweryId).eq("location_id", i.locationId).gt("qty", 0)
    .order("bin_id").order("kind").order("stock_id").order("lot_id").order("keg_size").range(start, start + PAGE_SIZE - 1)) as BinMoveStock[],
});

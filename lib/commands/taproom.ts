// lib/commands/taproom.ts — keg pools and the keg event ledger (Program 7).
// A pool is a mutable row (name, kind, vendor, deposit); everything else is
// keg_events, an append-only count ledger where qty is always positive and
// `reason` is the direction. What a bin physically holds is keg_bin_on_hand
// ("36 in the taproom, 40 in storage" is two rows; shipped kegs have left,
// so a keg lost at a customer comes off the customer, not the bin),
// the fleet total is keg_fleet_totals (shipped kegs are still the fleet),
// and what a customer holds is keg_customer_balances plus
// keg_deposit_balances. Tap board writes
// and durable physical counts are implemented below.
import { z } from "zod";
import type { QueryData } from "@supabase/supabase-js";
import { isoDate, cents, completeRows, defineCommand, defineQuery, inChunks, PAGE_SIZE, unwrap, CommandError, type Ctx } from "./registry";
import { historyInput, readHistory } from "./history";
import { kegDepositRows, type DepositBalanceRow, type KegBalanceRow } from "@/lib/keg-deposits";
import { KEG_SIZES, KEG_POOL_KINDS, KEG_EVENT_REASONS } from "@/lib/mgr/enums";
import { trfNo } from "@/lib/mgr/doc-no";

// The option arrays live in lib/mgr/enums.ts so a "use client" form can read
// them without importing this module and registering every command in it.

const ROLES: ("admin" | "warehouse")[] = ["admin", "warehouse"];

defineCommand({
  name: "create_keg_pool", description: "Add a keg pool: owned, leased from a vendor, or pay-per-fill, with its per-keg deposit",
  compensation: "Cannot be deleted; take it out of service with update_keg_pool.",
  input: z.object({
    name: z.string().trim().min(1).describe("The keg pool's name"), kind: z.enum(KEG_POOL_KINDS).describe("How the brewery holds these kegs: owned, leased or pay per fill"), vendorId: z.string().uuid().optional(),
    perFillCents: cents.optional(), depositCents: cents.optional(),
  }),
  roles: ROLES,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_keg_pool", {
    p_brewery: ctx.breweryId, p_name: i.name, p_kind: i.kind, p_vendor: i.vendorId ?? null,
    p_per_fill_cents: i.perFillCents ?? null, p_deposit_cents: i.depositCents ?? null, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "update_keg_pool", description: "Rename a keg pool, change its vendor, per-fill cost or deposit, or take it out of service; omitted fields keep their value",
  compensation: "Reverse with update_keg_pool and the previous values; a blank vendor, fill cost or deposit cannot be restored.",
  input: z.object({
    poolId: z.string().uuid(), name: z.string().trim().min(1).optional().describe("The keg pool's new name; omit to keep it"), vendorId: z.string().uuid().optional(),
    perFillCents: cents.optional(), depositCents: cents.optional(), active: z.boolean().optional(),
  }),
  roles: ROLES,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_keg_pool", {
    p_brewery: ctx.breweryId, p_id: i.poolId, p_name: i.name ?? null, p_vendor: i.vendorId ?? null,
    p_per_fill_cents: i.perFillCents ?? null, p_deposit_cents: i.depositCents ?? null, p_active: i.active ?? null,
    p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "record_keg_event",
  description: "Record kegs acquired, retired, shipped to or returned from a customer, lost or found, at a location and bin; shipped and returned need the customer, found never has one; retired, shipped, or lost at the bin cannot exceed what the bin holds, and returned or lost at a customer cannot exceed what the customer holds",
  compensation: "Reverse by recording the opposite event with record_keg_event.",
  input: z.object({
    poolId: z.string().uuid(), kegSize: z.enum(KEG_SIZES), qty: z.number().int().positive().describe("How many whole kegs"), reason: z.enum(KEG_EVENT_REASONS).describe("What happened to the kegs"),
    locationId: z.string().uuid(), binId: z.string().uuid(), customerId: z.string().uuid().optional(), note: z.string().optional(),
  }),
  roles: ROLES,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_keg_event", {
    p_brewery: ctx.breweryId, p_pool: i.poolId, p_keg_size: i.kegSize, p_qty: i.qty, p_reason: i.reason,
    p_location: i.locationId, p_bin: i.binId, p_customer: i.customerId ?? null, p_note: i.note ?? null,
    p_request_id: execution.requestId,
  })),
});

const listPools = (ctx: Ctx) => completeRows("Keg pools", start => ctx.db.from("keg_pools")
  .select("id, name, kind, vendor_id, per_fill_cents, deposit_cents, active", { count: "exact" })
  .eq("brewery_id", ctx.breweryId).order("name").order("id").range(start, start + PAGE_SIZE - 1));

defineQuery({
  name: "list_keg_pools", description: "Keg pools, alphabetical, active and retired alike", input: z.object({}), roles: ["admin", "warehouse", "sales"],
  handler: (ctx) => listPools(ctx),
});

async function kegShortages(ctx: Ctx) {
  const rows = await completeRows("Keg shortages", start => ctx.db.from("keg_location_shortages").select("pool, keg_size, location, short", { count: "exact" })
    .eq("brewery_id", ctx.breweryId).order("pool_id").order("keg_size").order("location_id").range(start, start + PAGE_SIZE - 1));
  return rows.map(r => ({ ...r, short: Number(r.short) }));
}

// The Keg fleet page: every pool, what each bin physically holds per pool ×
// size, each pool/size/location netting below zero, and the customers holding kegs, in total and per pool × size. Zero rows are kept so a bin that
// emptied still shows; a customer with nothing out is not listed. Page every
// balance and label read past the row cap; order views by their full grain (#726).
defineQuery({
  name: "get_keg_fleet", description: "Keg pools, kegs on hand per pool, size, location and bin, shell shortages per pool, size and location, customers with kegs out, and each customer's kegs out per pool and size", input: z.object({}), roles: ROLES,
  handler: async (ctx) => {
    const [pools, rows, shortages, locations, bins, out, customers] = await Promise.all([
      listPools(ctx),
      completeRows("Keg fleet", start => ctx.db.from("keg_bin_on_hand").select("pool_id, keg_size, location_id, bin_id, qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("pool_id").order("keg_size").order("location_id").order("bin_id").range(start, start + PAGE_SIZE - 1)),
      kegShortages(ctx),
      completeRows("Keg fleet locations", start => ctx.db.from("locations").select("id, name", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Keg fleet bins", start => ctx.db.from("bins").select("id, name", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Kegs out", start => ctx.db.from("keg_customer_balances").select("customer_id, pool_id, keg_size, qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("customer_id").order("pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
      completeRows("Keg fleet customers", start => ctx.db.from("customers").select("id, name", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const name = (list: { id: string; name: string }[] | null, id: string) => list?.find((x) => x.id === id)?.name ?? "";
    // Per pool and size, so Record keg event can hold a return or a loss at a customer to what that customer holds.
    const balances = (out ?? []).map((o) => ({ customer_id: o.customer_id as string, pool_id: o.pool_id as string, keg_size: o.keg_size as string, qty: Number(o.qty) }))
      .filter((b) => b.qty !== 0);
    const kegsOut = new Map<string, number>();
    for (const b of balances) kegsOut.set(b.customer_id, (kegsOut.get(b.customer_id) ?? 0) + b.qty);
    return {
      pools: pools ?? [],
      rows: (rows ?? []).map((r) => ({ ...r, qty: Number(r.qty), location_name: name(locations, r.location_id as string), bin_name: name(bins, r.bin_id as string) })),
      shortages,
      customers: [...kegsOut].filter(([, n]) => n !== 0).map(([customer_id, kegs_out]) => ({ customer_id, name: name(customers, customer_id), kegs_out }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      balances,
    };
  },
});

defineQuery({
  name: "list_keg_events", description: "One page of keg event history, newest first by when each event happened, optionally for one pool or one customer; with the total, and the ID of every customer who has any keg event",
  input: z.object({
    poolId: z.string().uuid().optional(), customerId: z.string().uuid().optional(),
    page: z.number().int().min(1).max(1_000_000).default(1).describe("The 1-based page to read"), limit: historyInput.limit,
  }),
  roles: ROLES,
  handler: async (ctx, i) => {
    let q = ctx.db.from("keg_events")
      .select("id, pool_id, keg_size, qty, reason, location_id, bin_id, customer_id, shipment_id, at, note, created_at, locations(name), bins(name)", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).order("at", { ascending: false }).order("id").limit(i.limit);
    if (i.poolId) q = q.eq("pool_id", i.poolId);
    if (i.customerId) q = q.eq("customer_id", i.customerId);
    const [page, balances] = await Promise.all([
      readHistory<QueryData<typeof q>[number]>(q, { page: i.page, limit: i.limit }),
      // One row for every customer, pool and size with an event, including a balance back at zero.
      completeRows("Keg history customers", start => ctx.db.from("keg_customer_balances").select("customer_id", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("customer_id").order("pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
    ]);
    // UUID notes remain receipt lookup keys at rest, including for a rolled-back
    // app. Resolve only this page's generated transfer notes through tenant RLS.
    const receiptId = (row: typeof page.rows[number]) => {
      if (row.reason !== "transferred_out" && row.reason !== "transferred_in") return null;
      return /^transfer ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(row.note ?? "")?.[1] ?? null;
    };
    const ids = [...new Set(page.rows.map(receiptId).filter((id): id is string => id !== null))];
    const transfers = await inChunks(ids, async chunk => (await unwrap(ctx.db.from("stock_transfers")
      .select("id, transfer_no, received_at, stock_transfer_lines(keg_pool_id, keg_size, from_bin_id, to_bin_id)")
      .eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []);
    const byId = new Map(transfers.map(transfer => [transfer.id, transfer]));
    const rows = page.rows.map(row => {
      const id = receiptId(row);
      if (!id) return row;
      const transfer = byId.get(id);
      const receipt = transfer?.received_at === row.at && !row.customer_id && !row.shipment_id
        && transfer.stock_transfer_lines.some(line => line.keg_pool_id === row.pool_id && line.keg_size === row.keg_size
          && (row.reason === "transferred_out" ? line.from_bin_id : line.to_bin_id) === row.bin_id);
      // An unavailable document must not turn a stored lookup key into a UUID
      // on screen. Similar free-text notes do not match the reserved key form.
      return { ...row, note: receipt ? `empty kegs ${trfNo(transfer.transfer_no)}` : "Stock transfer" };
    });
    // readHistory's cursor follows created_at, but this list is in order of `at`, so only pages are offered.
    return { ...page, rows, nextCursor: null, customerIds: [...new Set(balances.map(row => row.customer_id))] };
  },
});

// What one customer holds: net shipped − returned − lost per pool × size from
// the ledger, and the deposit invoiced for those kegs from keg_deposit_balances
// (zero when no deposit line was ever invoiced). The refund and the Returned
// event are separate records (#577), so each row carries both counts and
// kegDepositRows flags the refunded ones that disagree once kegs lost at the
// customer are counted; a deposit held with no keg out is a row too.
defineQuery({
  name: "get_customer_keg_balance", description: "Kegs a customer has out per pool and size, with the deposit held for them and whether the kegs on deposit disagree with the kegs out",
  // Sales refunds deposits, so Return shows them these counts (#2750). The keg pages stay closed to Sales.
  input: z.object({ customerId: z.string().uuid() }), roles: [...ROLES, "sales"],
  handler: async (ctx, i) => {
    const [kegs, deposits, pools, lost] = await Promise.all([
      completeRows("Customer keg balances", start => ctx.db.from("keg_customer_balances").select("customer_id, pool_id, keg_size, qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("customer_id", i.customerId).order("pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
      completeRows("Customer keg deposits", start => ctx.db.from("keg_deposit_balances").select("customer_id, keg_pool_id, keg_size, kegs_on_deposit, deposit_cents, refunded", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("customer_id", i.customerId).order("keg_pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
      listPools(ctx),
      completeRows("Customer keg losses", start => ctx.db.from("keg_events").select("id, customer_id, pool_id, keg_size, qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("customer_id", i.customerId).eq("reason", "lost").order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const poolById = new Map(pools.map(pool => [pool.id, pool]));
    const rows = kegDepositRows(kegs as KegBalanceRow[], deposits as DepositBalanceRow[], lost as KegBalanceRow[]).map(r => {
      const pool = poolById.get(r.pool_id);
      if (!pool) throw new CommandError("Keg pools changed while loading. Reload and try again.", 409, "conflict");
      return { ...r, pool_name: pool.name, pool_active: pool.active };
    }).sort((a, b) => a.pool_name.localeCompare(b.pool_name) || a.keg_size.localeCompare(b.keg_size));
    return { rows, kegs_out: rows.reduce((n, r) => n + r.kegs_out, 0), deposit_cents: rows.reduce((n, r) => n + r.deposit_cents, 0) };
  },
});

// The Keg report (issue #278): utilization per pool × size — kegs at
// customers over the fleet from keg_fleet_totals — and database-owned FIFO
// aging of what customers still hold. Deposits are the pool's deposit per
// unreturned keg, not what was invoiced; the balance page has that.
// Mismatches are every customer × pool × size with a refunded deposit whose
// kegs on deposit disagree with kegs out plus kegs lost (#577, kegDepositRows).
const AGE_BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
defineQuery({
  name: "get_keg_report", description: "Keg fleet utilization per pool and size, shell shortages by location, unreturned kegs by age bucket with deposits at risk, the customers holding kegs over 90 days, customers whose kegs on deposit disagree with their kegs out, and how many pools are in service",
  input: z.object({}), roles: ROLES,
  handler: async (ctx) => {
    const [pools, shortages, totals, aged, kegs, deposits] = await Promise.all([
      listPools(ctx),
      kegShortages(ctx),
      completeRows("Keg report totals", start => ctx.db.from("keg_fleet_totals").select("pool_id, keg_size, qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
      unwrap(ctx.db.rpc("get_keg_report_aging", { p_brewery: ctx.breweryId })),
      // Each balance view has one row per customer × pool × size.
      completeRows("Keg report", start => ctx.db.from("keg_customer_balances").select("customer_id, pool_id, keg_size, qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("customer_id").order("pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
      completeRows("Keg report", start => ctx.db.from("keg_deposit_balances").select("customer_id, keg_pool_id, keg_size, kegs_on_deposit, deposit_cents, refunded", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("customer_id").order("keg_pool_id").order("keg_size").range(start, start + PAGE_SIZE - 1)),
    ]);
    if (!aged) throw new Error("Keg aging report returned no data");
    const poolById = new Map((pools ?? []).map((p) => [p.id as string, p]));
    const customerName = new Map(aged.customerNames.map(c => [c.id, c.name]));
    const outBySize = new Map(aged.bySize.map(s => [`${s.pool_id}|${s.keg_size}`, s.qty]));
    const aging = AGE_BUCKETS.map(bucket => aged.aging.find(a => a.bucket === bucket) ?? { bucket, kegs: 0, deposit_cents: 0 });
    const bySize = (totals ?? []).map((t) => ({
      pool_id: t.pool_id as string, pool_name: poolById.get(t.pool_id as string)?.name ?? "", keg_size: t.keg_size as string,
      out: outBySize.get(`${t.pool_id}|${t.keg_size}`) ?? 0, total: Number(t.qty),
    })).sort((a, b) => a.pool_name.localeCompare(b.pool_name) || a.keg_size.localeCompare(b.keg_size));
    const out = bySize.reduce((n, r) => n + r.out, 0), total = bySize.reduce((n, r) => n + r.total, 0);
    return {
      fleet: { out, total, utilization: total ? out / total : null }, bySize, aging, shortages,
      activePools: (pools ?? []).filter((p) => p.active).length,
      customers: aged.customers.sort((a, b) => b.over_90 - a.over_90 || a.name.localeCompare(b.name)),
      mismatches: kegDepositRows((kegs ?? []) as KegBalanceRow[], (deposits ?? []) as DepositBalanceRow[], aged.lost)
        .filter((r) => r.mismatch)
        .map((r) => ({ customer_id: r.customer_id, name: customerName.get(r.customer_id) ?? "", pool_id: r.pool_id, pool_name: poolById.get(r.pool_id)?.name ?? "", keg_size: r.keg_size, kegs_out: r.kegs_out, kegs_on_deposit: r.kegs_on_deposit }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.pool_name.localeCompare(b.pool_name) || a.keg_size.localeCompare(b.keg_size)),
    };
  },
});

const COUNT_ROLES = ["admin", "warehouse", "taproom"] as const;
defineQuery({
  name: "get_taproom_count_snapshot", description: "Prepare today's complete taproom count of the location's taproom bin, or of every bin when none is named (set_taproom_bin), by bin, SKU and explicit lot UUID or null; leaves out buckets at zero and includes safe brand/package-volume labels, prior count and revision, without POS or lot-label access",
  input: z.object({ locationId: z.string().uuid() }), roles: [...COUNT_ROLES],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_taproom_count_snapshot", { p_brewery: ctx.breweryId, p_location: i.locationId })),
});
defineQuery({
  name: "get_taproom_print_labels", description: "Printable labels for current positive stock in one exact Taproom count snapshot: original worksheet row, safe bin/SKU/brand/package labels, tracked lot code or untracked, and quantity; excludes zero and historical stock",
  input: z.object({ locationId: z.string().uuid(), revision: z.string().min(1) }), roles: [...COUNT_ROLES],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_taproom_print_labels", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_revision: i.revision,
  })),
});
defineQuery({
  name: "get_taproom_count", description: "Read one logical saved taproom count resolved to its effective observations, correction audit, safe bin and SKU labels, current beer identity and name, prior count, movement identity and frozen depletion BBL",
  input: z.object({ countId: z.string().uuid() }), roles: [...COUNT_ROLES],
  handler: async (ctx, i) => {
    const receipt = (await unwrap(ctx.db.rpc("get_taproom_count", { p_brewery: ctx.breweryId, p_count: i.countId })))!;
    const skus = await inChunks([...new Set(receipt.lines.map(line => line.sku_id))], chunk =>
      completeRows("Saved count beers", start => ctx.db.from("skus")
        .select("id, brand_id, brands(name)", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("id", chunk)
        .order("id").range(start, start + PAGE_SIZE - 1)));
    const bySku = new Map(skus.map(sku => [sku.id, sku]));
    return { ...receipt, lines: receipt.lines.map(line => {
      const sku = bySku.get(line.sku_id);
      // Missing catalog metadata must not remove a saved physical observation.
      return { ...line, brand_id: sku?.brand_id ?? null, brand_name: sku?.brands?.name ?? null };
    }) };
  },
});
defineQuery({
  name: "list_taproom_counts", description: "Newest 50 logical physical-count occurrences at one owned taproom, with effective correction, observation, movement and depleted-unit totals",
  input: z.object({ locationId: z.string().uuid() }), roles: [...COUNT_ROLES],
  handler: (ctx, i) => unwrap(ctx.db.rpc("list_taproom_counts", { p_brewery: ctx.breweryId, p_location: i.locationId })),
});
defineCommand({
  name: "record_taproom_count", description: "Save today's complete explicit-bucket count of remaining whole packaged units using the prepared revision; partial kegs count as one until gone. Matches and excesses leave stock unchanged. Excesses keep the physical count for Warehouse on Today. Shortages post sold depletion by default or destruction when explicitly classified. Stale, incomplete and duplicate counts are refused, and so is a count that takes a beer below its own kegs on tap: kick the empty ones first",
  compensation: "Reverse with correct_taproom_count while it is the latest count and its stock is unused.",
  input: z.object({ locationId: z.string().uuid(), countedOn: isoDate, revision: z.string().min(1),
    lines: z.array(z.object({ binId: z.string().uuid(), skuId: z.string().uuid(), lotId: z.string().uuid().nullable().describe("The finished-goods lot counted; null for stock with no lot"), qtyCounted: z.number().int().nonnegative().describe("Whole units left in this bin for this SKU and lot"), disposition: z.enum(["sold", "destroyed"]).optional().describe("What happened to missing units: sold by default, or destroyed") })) }),
  roles: [...COUNT_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_taproom_count", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_counted_on: i.countedOn, p_revision: i.revision,
    // Omit the default key so pre-disposition requests retain their exact replay hash.
    p_lines: i.lines.map(l => ({ bin_id: l.binId, sku_id: l.skuId, lot_id: l.lotId, qty_counted: l.qtyCounted, ...(l.disposition === "destroyed" ? { disposition: "destroyed" } : {}) })), p_request_id: execution.requestId,
  })),
});
defineCommand({
  name: "correct_taproom_count", description: "Admin-only replacement for the latest uncorrected Taproom count. Send changed root-line quantities in either direction plus a reason; the original stays immutable and linked depletion entries preserve reporting. Refused when it would take a beer below its own kegs on tap now",
  compensation: "Cannot be undone; a count can be corrected only once.",
  input: z.object({ countId: z.string().uuid(), corrections: z.array(z.object({ lineId: z.string().uuid().describe("The root count line to correct"), qtyCounted: z.number().int().nonnegative().describe("The corrected count, in whole units") })).min(1), reason: z.string().trim().min(1).describe("Why the count is corrected") }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("correct_taproom_count", {
    p_brewery: ctx.breweryId, p_count: i.countId,
    p_corrections: i.corrections.map(line => ({ line_id: line.lineId, qty_counted: line.qtyCounted })),
    p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

const openingFill = z.union([z.literal(.25), z.literal(.5), z.literal(.6), z.literal(1)]);
const closingFill = z.union([z.literal(0), z.literal(.25), z.literal(.5), z.literal(.75), z.literal(1)]);
const kegIdentity = z.union([
  z.object({ skuId: z.string().uuid(), label: z.never().optional().describe("Not used for an own keg"), nominalBbl: z.never().optional() }),
  z.object({ skuId: z.never().optional(), label: z.string().trim().min(1).max(200).describe("The guest keg's name"), nominalBbl: z.number().positive().finite() }),
]);
// Preserve the old input contract so committed requests can reach replay.
// The database validates new tap numbers only after claiming/replaying them.
const tapNumber = z.string().trim().min(1).max(80).optional();
defineCommand({
  name: "tap_keg", description: "Open a keg interval at an owned taproom. keg is {skuId} for an own packaged keg or {label, nominalBbl} for a guest; freezes size. Optional tap numbers may repeat. When the location's taproom bin has no spare keg of that beer, one moves into it from another bin there, oldest lot first, never a keg picked for an order or transfer. not_in_inventory is true for a guest keg, and when the location had no free keg",
  compensation: "Close a mistaken tap with kick_keg, reason Tapped by mistake, and the truthful closeFill (.25, .5, .75 or 1 when beer remains). A nonzero fill leaves stock alone; 0 would remove a keg. Return a keg the tap moved with move_stock_bin.",
  input: z.object({ locationId: z.string().uuid(), keg: kegIdentity, tapNumber, openingFill }), roles: [...COUNT_ROLES],
  handler: (ctx,i,e) => unwrap(ctx.db.rpc("tap_keg", { p_brewery: ctx.breweryId, p_location: i.locationId, p_sku: i.keg.skuId ?? null,
    p_label: i.keg.label ?? null, p_nominal_bbl: i.keg.nominalBbl ?? null, p_tap_number: i.tapNumber ?? null, p_opening_fill: i.openingFill, p_request_id: e.requestId })),
});
defineCommand({
  name: "kick_keg", description: "Close an open keg interval with estimated remaining fill (empty, quarter, half, three quarters or full) and a reason. An own keg closed empty leaves finished goods as one taproom depletion: from the taproom bin first, oldest lot first, then from another bin there, never a keg picked for an open order or transfer, or held by another tap. movement_id is that depletion, or null when nothing left stock: a keg with beer remaining or a guest keg, or no such keg free. An already-closed conflict returns its safe closer label and timestamp",
  compensation: "Reverse the stock with reverse_inventory_movement on movement_id, and open a new interval with tap_keg.",
  input: z.object({ openIntervalId: z.string().uuid(), closeFill: closingFill, reason: z.string().trim().min(1).max(200).describe("Why the keg came off tap") }), roles: [...COUNT_ROLES],
  handler: (ctx,i,e) => unwrap(ctx.db.rpc("kick_keg", { p_brewery: ctx.breweryId, p_interval: i.openIntervalId, p_closing_fill: i.closeFill, p_reason: i.reason, p_request_id: e.requestId })),
});
defineCommand({
  name: "swap_keg", description: "Atomically close the outgoing interval and open its replacement at the same location. incomingKeg is {skuId} or {label, nominalBbl}; omission defaults to the outgoing own SKU, while guests require explicit identity. Exact retries return the original pair; an already-closed conflict returns its safe closer label and timestamp. An own outgoing keg closed empty leaves finished goods as in kick_keg, with its depletion in outgoing.movement_id; an own incoming keg moves stock as in tap_keg",
  compensation: "Reverse the stock with reverse_inventory_movement on outgoing.movement_id if it removed a keg, then swap back to the outgoing beer with reason Tapped by mistake and the truthful closeFill (.25, .5, .75 or 1 when beer remains). Return a keg the swap moved with move_stock_bin.",
  input: z.object({ openIntervalId: z.string().uuid(), incomingKeg: kegIdentity.optional(), tapNumber, incomingOpeningFill: openingFill,
    closeFill: closingFill, reason: z.string().trim().min(1).max(200).describe("Why the keg came off tap") }), roles: [...COUNT_ROLES],
  handler: (ctx,i,e) => unwrap(ctx.db.rpc("swap_keg", { p_brewery: ctx.breweryId, p_interval: i.openIntervalId, p_closing_fill: i.closeFill, p_reason: i.reason,
    p_sku: i.incomingKeg?.skuId ?? null, p_label: i.incomingKeg?.label ?? null, p_nominal_bbl: i.incomingKeg?.nominalBbl ?? null,
    p_tap_number: i.tapNumber ?? null, p_opening_fill: i.incomingOpeningFill, p_request_id: e.requestId })),
});
defineQuery({
  name: "list_open_taps", description: "All open intervals at one taproom in tap number order, unnumbered last; frozen size, fill, safe SKU and brand labels, stock flag and opening actor ID/name/time. Missing actor names read staff. No POS yield or remaining-volume estimate",
  input: z.object({ locationId: z.string().uuid() }), roles: [...COUNT_ROLES],
  handler: async (ctx,i) => {
    const taps = await unwrap(ctx.db.rpc("list_open_taps", { p_brewery: ctx.breweryId, p_location: i.locationId })) as unknown as { tap_number: string | null }[];
    // The function sorts tap numbers as text: 1, 10, 2. Numbers go first, then old labels such as "abc", then kegs with neither.
    const group = ({ tap_number }: { tap_number: string | null }) => tap_number === null ? 2 : /^\d/.test(tap_number) ? 0 : 1;
    // Two kegs on one tap keep the function's order, oldest first.
    return taps.toSorted((a, b) => group(a) - group(b)
      || (a.tap_number ?? "").localeCompare(b.tap_number ?? "", undefined, { numeric: true }));
  },
});
defineQuery({
  name: "list_tap_history", description: "The latest 50 closed intervals at one taproom with opening and closing actor IDs, names (staff when missing), times, frozen nominal size, fill and reason",
  input: z.object({ locationId: z.string().uuid() }), roles: [...COUNT_ROLES],
  handler: (ctx,i) => unwrap(ctx.db.rpc("list_tap_history", { p_brewery: ctx.breweryId, p_location: i.locationId })),
});


defineQuery({
  name: "get_taproom_variance", description: "Current brand comparison over completed count pairs ending in the last 4 or 12 brewery-local calendar weeks. Whole periods use (prior observed_at, current observed_at]; first counts lack a baseline. Actual is effective frozen count depletion, expected is frozen POS serving volume. Missing coverage stays null; explicitly complete empty observations permit zero. Mapped lines contribute despite mapping gaps. Timestamp-active equal-share tap estimates retain excluded out-of-stock shares; guest identity is never inferred. Late reconciled sales may change expected, never inventory. Returns bounds, as_of, coverage, mapping gaps and unattributed volume",
  input: z.object({ locationId: z.string().uuid(), weeks: z.union([z.literal(4), z.literal(12)]) }), roles: [...COUNT_ROLES],
  handler: (ctx,i) => unwrap(ctx.db.rpc("get_taproom_variance", { p_brewery: ctx.breweryId, p_location: i.locationId, p_weeks: i.weeks })),
});
defineQuery({
  name: "get_taproom_draft_projection", description: "Expected consumption since the latest saved taproom count through the server as-of, grouped by brand for a draft recount. Returns the prior count identity and exact bounds, nullable expected BBL, coverage source bounds and completeness, mapping gaps, ignored lines, excluded shares and unattributed volume. Complete empty observation may mean zero; no baseline or usable observation stays null. Late reconciled sales may change this read, which never posts inventory or allocates physical lots",
  input: z.object({ locationId: z.string().uuid() }), roles: [...COUNT_ROLES],
  handler: (ctx,i) => unwrap(ctx.db.rpc("get_taproom_draft_projection", { p_brewery: ctx.breweryId, p_location: i.locationId })),
});

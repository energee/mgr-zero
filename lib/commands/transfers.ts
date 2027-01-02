// lib/commands/transfers.ts — stock transfers: an internal move of finished
// goods, materials or empty kegs between two locations (spec 2026-09-06
// Decision 3). Never a priced document. Every write is one RPC through the
// command-request claim; a move inside one location is move_stock_bin
// (inventory.ts), and create_stock_transfer refuses same-location pairs.
import { z } from "zod";
import { trfNo } from "@/lib/mgr/doc-no";
import { fromTicks, toTicks } from "@/lib/mgr/quantity-input";
import { isoDate, completeRows, defineCommand, defineQuery, inChunks, PAGE_SIZE, unwrap, type Ctx } from "./registry";
import { stockLine } from "./stock-line";

const roles = ["admin", "warehouse"] as const;
const readRoles = ["admin", "sales", "warehouse"] as const;

defineCommand({
  name: "create_stock_transfer", description: "Create a submitted stock transfer between two locations: sku, material or keg-pool lines, each with a from-bin and a to-bin; record its pick next",
  compensation: "Reverse with cancel_stock_transfer before it is received.",
  roles: [...roles],
  input: z.object({
    fromLocationId: z.string().uuid(), toLocationId: z.string().uuid(),
    requestedDate: isoDate.optional(), note: z.string().optional(), lines: z.array(stockLine).min(1),
  }),
  handler: async (ctx, i, execution) => {
    const r = await unwrap(ctx.db.rpc("create_stock_transfer", {
      p_brewery: ctx.breweryId, p_from: i.fromLocationId, p_to: i.toLocationId,
      p_requested: i.requestedDate ?? null, p_note: i.note ?? null,
      p_lines: i.lines.map((l) => ({
        sku_id: l.skuId ?? null, material_id: l.materialId ?? null, keg_pool_id: l.kegPoolId ?? null, keg_size: l.kegSize ?? null,
        qty: l.qty, from_bin_id: l.fromBinId, to_bin_id: l.toBinId, note: l.note ?? null,
      })),
      p_request_id: execution.requestId,
    })) as { transfer_id: string };
    return { transferId: r.transfer_id };
  },
});

defineCommand({
  name: "record_stock_transfer_pick", description: "Record picked quantities per transfer line; the transfer becomes picked",
  compensation: "Record the right quantities with record_stock_transfer_pick, or reverse with cancel_stock_transfer.",
  roles: [...roles],
  input: z.object({ transferId: z.string().uuid(), picks: z.array(z.object({ lineId: z.string().uuid().describe("The stock transfer line picked"), qty: z.number().nonnegative().describe("How much was picked: units of the SKU, the material's base units, or whole kegs") })).min(1) }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_stock_transfer_pick", {
    p_transfer: i.transferId, p_picks: i.picks.map((p) => ({ line_id: p.lineId, qty: p.qty })), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "receive_stock_transfer", description: "Receive a picked transfer: paired volume-neutral ledger rows per line (FG, material or kegs) in one transaction, with the shells of full returnable kegs, which move whole; the transfer becomes received",
  compensation: "Cannot be undone; send the stock back with a new create_stock_transfer.",
  roles: [...roles], requiresConfirmation: true,
  input: z.object({ transferId: z.string().uuid(), lines: z.array(z.object({ lineId: z.string().uuid().describe("The stock transfer line received"), qty: z.number().nonnegative().describe("How much was received: units of the SKU, the material's base units, or whole kegs"), sources: z.array(z.object({ lotId: z.string().uuid().nullable().describe("The lot received: finished goods on a SKU line, material on a material line; null for no lot"), qty: z.number().positive().describe("How much came from this lot, in the line's units") })).optional() })) }),
  handler: async (ctx, i, execution) => {
    const r = await unwrap(ctx.db.rpc("receive_stock_transfer", {
      p_transfer: i.transferId, p_lines: i.lines.map((l) => ({ line_id: l.lineId, qty: l.qty, ...(l.sources === undefined ? {} : { sources: l.sources.map(s => ({ lot_id: s.lotId, qty: s.qty })) }) })), p_request_id: execution.requestId,
    })) as { transfer_id: string };
    return { transferId: r.transfer_id };
  },
});

defineCommand({
  name: "cancel_stock_transfer", description: "Cancel an unreceived stock transfer with a reason; its picks are released and no stock moves, since a pick never left the source bin. Refused while the transfer is an open route stop",
  compensation: "Cannot be undone; start again with create_stock_transfer.",
  roles: [...roles], requiresConfirmation: true,
  input: z.object({ transferId: z.string().uuid(), reason: z.string().trim().min(1).max(500).describe("Why the transfer is cancelled") }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("cancel_stock_transfer", { p_transfer: i.transferId, p_reason: i.reason, p_request_id: execution.requestId })),
});

type TransferLine = { sku_id: string | null; material_id: string | null; keg_pool_id: string | null; keg_size: string | null; from_bin_id: string; to_bin_id: string; qty: number; qty_picked: number | null };

/** What each line of a received transfer moved, read from the rows its receipt wrote: one out of the source bin and one into the destination bin.
 *  A line takes up to its pick from what both bins recorded. Lines with the same item and the same two bins share those rows, in entry order.
 *  The rows do not name their line. When one item's lines cross between several source and destination bins, a line these bin totals cannot settle reads null. */
async function receivedPerLine(ctx: Ctx, transfer: { id: string; transfer_no: number | null; received_at: string | null }, lines: TransferLine[]): Promise<(number | null)[]> {
  const receivedAt = transfer.received_at!;
  const [skus, materials, kegs] = await Promise.all([
    // Beer rows carry the clock, not the transaction's start, so they come just after received_at. The next day bounds the scan.
    lines.some(line => line.sku_id) ? completeRows("Received beer", start => ctx.db.from("inventory_movements").select("sku_id, bin_id, qty", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).gte("created_at", receivedAt).lt("created_at", new Date(Date.parse(receivedAt) + 86_400_000).toISOString())
      .eq("ref", transfer.id).order("id").range(start, start + PAGE_SIZE - 1)) : [],
    lines.some(line => line.material_id) ? completeRows("Received materials", start => ctx.db.from("material_movements").select("material_id, bin_id, qty", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("created_at", receivedAt).eq("note", `transfer ${transfer.id}`).order("id").range(start, start + PAGE_SIZE - 1)) : [],
    lines.some(line => line.keg_pool_id) ? completeRows("Received kegs", start => ctx.db.from("keg_events").select("pool_id, keg_size, bin_id, qty", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("at", receivedAt).in("reason", ["transferred_out", "transferred_in"])
      .in("note", [`transfer ${transfer.id}`, `empty kegs ${trfNo(transfer.transfer_no)}`]).order("id").range(start, start + PAGE_SIZE - 1)) : [],
  ]);
  // A transfer is between two locations, so a bin is only ever a source or a destination.
  const left = new Map<string, number>();
  const key = (item: string | null, kegSize: string | null, binId: string | null) => [item, kegSize, binId].join();
  const add = (at: string, qty: number) => left.set(at, (left.get(at) ?? 0) + toTicks(Math.abs(qty)));
  for (const row of skus) add(key(row.sku_id, null, row.bin_id), row.qty);
  for (const row of materials) add(key(row.material_id, null, row.bin_id), row.qty);
  for (const row of kegs) add(key(row.pool_id, row.keg_size, row.bin_id), row.qty);
  const waiting = lines.map((line, index) => {
    const item = line.sku_id ?? line.material_id ?? line.keg_pool_id;
    const bins = [key(item, line.keg_size, line.from_bin_id), key(item, line.keg_size, line.to_bin_id)];
    return { index, picked: line.qty_picked !== null, most: toTicks(line.qty_picked ?? line.qty), bins };
  }).sort((a, b) => Number(b.picked) - Number(a.picked)); // An unpicked line takes only what the picked ones leave.
  /** One bin settles a line when it recorded nothing, recorded the full pick of every line using it, or serves this pair of bins alone. */
  const settles = (bin: string, pair: string[]) => {
    const sharing = waiting.filter(line => line.bins.includes(bin));
    const recorded = left.get(bin) ?? 0;
    return recorded === 0 || recorded >= sharing.reduce((sum, line) => sum + line.most, 0) || sharing.every(line => line.bins.join() === pair.join());
  };
  const received = lines.map((): number | null => null);
  for (;;) {
    const next = waiting.findIndex(({ bins }) => bins.some(bin => settles(bin, bins)));
    if (next < 0) break;
    const [{ index, most, bins }] = waiting.splice(next, 1);
    const moved = Math.min(most, ...bins.map(bin => left.get(bin) ?? 0));
    for (const bin of bins) left.set(bin, (left.get(bin) ?? 0) - moved);
    received[index] = fromTicks(moved);
  }
  return received;
}

defineQuery({
  name: "get_stock_transfer", description: "One stock transfer with its lines, location and bin names, and what each line received",
  roles: [...readRoles],
  input: z.object({ transferId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const [transfer, lines] = await Promise.all([
      unwrap(ctx.db.from("stock_transfers")
        .select("*, deliveries(delivered_at), from_location:locations!stock_transfers_from_location_id_brewery_id_fkey(name), to_location:locations!stock_transfers_to_location_id_brewery_id_fkey(name)")
        .eq("id", i.transferId).single()),
      completeRows("Transfer lines", start => ctx.db.from("stock_transfer_lines")
        .select("*, skus(name, formats(package_type)), materials(name, base_uom), keg_pools(name)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("transfer_id", i.transferId).order("seq").range(start, start + PAGE_SIZE - 1)),
    ]);
    // Submitted transfers still offer to pick the request. After picking, an omitted line moves nothing.
    const { status } = transfer!;
    if (status === "picked" || status === "in_transit") {
      for (const line of lines) line.qty_picked ??= 0;
    }
    const binIds = [...new Set(lines.flatMap(line => [line.from_bin_id, line.to_bin_id]))];
    const bins = await inChunks(binIds, async chunk => (await unwrap(ctx.db.from("bins").select("id, name")
      .eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []);
    if (status !== "received") return { transfer, lines, bins };
    const received = await receivedPerLine(ctx, transfer!, lines);
    return { transfer, lines: lines.map((line, index) => ({ ...line, qty_received: received[index] })), bins };
  },
});

defineQuery({
  name: "list_stock_transfers", description: "Stock transfers, newest first, with their lines",
  roles: [...readRoles],
  input: z.object({ status: z.enum(["submitted", "picked", "in_transit", "received", "cancelled"]).optional().describe("Only transfers in this status") }),
  // Paged past PostgREST's 1000-row cap (#759); id breaks created_at ties so pages never overlap.
  handler: (ctx, i) => completeRows("Stock transfers", start => {
    let q = ctx.db.from("stock_transfers").select("*, stock_transfer_lines(*)", { count: "exact" }).eq("brewery_id", ctx.breweryId);
    if (i.status) q = q.eq("status", i.status);
    return q.order("created_at", { ascending: false }).order("id").range(start, start + PAGE_SIZE - 1);
  }),
});

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { admin, closePgSessions, ins, makeBrewery, makeStaffCtx, pgSession, seedCatalog, seedLocation, sql, staffSession } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

afterEach(closePgSessions);

const migration = readFileSync(new URL("../supabase/migrations/20270102040100_preserve_empty_keg_receipt_keys.sql", import.meta.url), "utf8");
// Recreate the immutable pre-repair writer only inside the replay transaction.
const previousWriter = `do $restore$ declare definition text := pg_get_functiondef('private.receive_stock_transfer_impl(uuid,jsonb)'::regprocedure); begin
  definition := replace(definition, 'v_qty::int, ''transferred_out'', ''transfer '' || t.id', 'v_qty::int, ''transferred_out'', ''empty kegs '' || private.doc_no(''TRF'', t.transfer_no)');
  definition := replace(definition, 'v_qty::int, ''transferred_in'',  ''transfer '' || t.id', 'v_qty::int, ''transferred_in'',  ''empty kegs '' || private.doc_no(''TRF'', t.transfer_no)');
  execute definition;
end $restore$;`;

type Detail = { transfer: { received_at: string }; lines: { id: string; sku_id: string | null; qty_received: number }[] };
type History = { rows: { id: string; note: string | null; qty: number; reason: string }[] };

async function fixture() {
  const b = await makeBrewery();
  const ctx = await makeStaffCtx(b.id, "warehouse");
  const from = await seedLocation(b.id, { name: "Source" });
  const to = await seedLocation(b.id, { name: "Destination" });
  const pool = await ins("keg_pools", { brewery_id: b.id, name: "Owned", kind: "owned" });
  const { skuId } = await seedCatalog(b.id, { packageType: "keg", bblPerUnit: .5 });
  await admin.from("skus").update({ container_source: "owned_fleet", keg_pool_id: pool.id }).eq("id", skuId).throwOnError();
  await runCommand("record_keg_event", { poolId: pool.id, kegSize: "half_bbl", qty: 20, reason: "acquired", locationId: from.id, binId: from.binId }, ctx);
  await runCommand("record_movement", { skuId, locationId: from.id, binId: from.binId, qty: 5, type: "opening_balance" }, ctx);
  const { transferId } = await runCommand("create_stock_transfer", {
    fromLocationId: from.id, toLocationId: to.id,
    lines: [{ skuId, qty: 2, fromBinId: from.binId, toBinId: to.binId },
      { kegPoolId: pool.id, kegSize: "half_bbl", qty: 3, fromBinId: from.binId, toBinId: to.binId }],
  }, ctx) as { transferId: string };
  const lines = (await admin.from("stock_transfer_lines").select("id, sku_id, qty").eq("transfer_id", transferId).order("seq").throwOnError()).data;
  await runCommand("record_stock_transfer_pick", { transferId, picks: lines.map(line => ({ lineId: line.id, qty: Number(line.qty) })) }, ctx);
  const input = { transferId, lines: lines.map(line => ({ lineId: line.id, qty: line.sku_id ? 1 : 2 })) };
  const read = () => runCommand("get_stock_transfer", { transferId }, ctx) as Promise<Detail>;
  const history = () => runCommand("list_keg_events", { poolId: pool.id }, ctx) as Promise<History>;
  return { b, ctx, from, pool, transferId, input, read, history };
}

/** The exact persisted lookup made by the production main reader on rollback. */
async function productionReceipt(f: { ctx: Ctx; b: { id: string }; transferId: string; read: () => Promise<Detail> }) {
  const detail = await f.read();
  return (await f.ctx.db.from("keg_events").select("qty").eq("brewery_id", f.b.id)
    .eq("at", detail.transfer.received_at).eq("note", `transfer ${f.transferId}`).order("id").throwOnError()).data.map(row => row.qty);
}

/** Run the new migration against the earlier writer without changing committed migrations. */
async function repair() {
  const session = await pgSession();
  await session.query("begin");
  await session.query(previousWriter);
  await session.query(migration);
  return session;
}

describe("empty-keg receipt compatibility", () => {
  it("keeps production rollback reads and new partial receipts correct, without full-shell double counting or replay duplicates", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const execution = { requestId, correlationId: requestId };
    const result = await runCommand("receive_stock_transfer", f.input, f.ctx, execution);
    expect(await runCommand("receive_stock_transfer", f.input, f.ctx, execution)).toEqual(result);
    expect((await f.read()).lines.map(line => line.qty_received)).toEqual([1, 2]);
    expect(await productionReceipt(f)).toEqual([2, 2]);
    const history = await f.history();
    expect(history.rows.filter(row => row.note === "empty kegs TRF-0001").map(row => row.qty)).toEqual([2, 2]);
    expect(history.rows.filter(row => row.note === "full kegs TRF-0001").map(row => row.qty)).toEqual([1, 1]);
    expect(history.rows.some(row => row.note?.includes(f.transferId))).toBe(false);
    expect(sql(`select count(*) from keg_events where brewery_id='${f.b.id}'`, true)).toEqual(["5"]);
    await expect(runCommand("receive_stock_transfer", f.input, f.ctx)).rejects.toThrow(/received/);
  });

  it("reads either stored form and repairs only generated pairs, preserving all other ledger facts and custom notes", async () => {
    const f = await fixture();
    await runCommand("receive_stock_transfer", f.input, f.ctx);
    sql(`update keg_events set note='empty kegs TRF-0001' where brewery_id='${f.b.id}' and note='transfer ${f.transferId}'`);
    expect((await f.read()).lines.map(line => line.qty_received)).toEqual([1, 2]);
    // A receipt can straddle a repair too: one row in each representation
    // remains one receipt, not zero or a duplicate count.
    sql(`update keg_events set note='transfer ${f.transferId}' where brewery_id='${f.b.id}' and note='empty kegs TRF-0001' and reason='transferred_out'`);
    expect((await f.read()).lines.map(line => line.qty_received)).toEqual([1, 2]);
    sql(`update keg_events set note='empty kegs TRF-0001' where brewery_id='${f.b.id}' and note='transfer ${f.transferId}'`);
    const custom = await ins("keg_events", { brewery_id: f.b.id, pool_id: f.pool.id, keg_size: "half_bbl", location_id: f.from.id,
      bin_id: f.from.binId, qty: 1, reason: "transferred_out", note: "empty kegs TRF-0001", created_by: f.ctx.userId });
    const typed = await ins("keg_events", { brewery_id: f.b.id, pool_id: f.pool.id, keg_size: "half_bbl", location_id: f.from.id,
      bin_id: f.from.binId, qty: 1, reason: "found", note: "transfer checked by forklift driver", created_by: f.ctx.userId });
    const before = sql(`select to_jsonb(e)-'note' from keg_events e where brewery_id='${f.b.id}' order by id`, true);
    const session = await repair();
    expect((await session.query("select note from keg_events where brewery_id=$1 and note=$2", [f.b.id, `transfer ${f.transferId}`])).rows).toHaveLength(2);
    expect((await session.query("select note from keg_events where id=$1", [custom.id])).rows[0].note).toBe("empty kegs TRF-0001");
    expect((await session.query("select to_jsonb(e)-'note' as facts from keg_events e where brewery_id=$1 order by id", [f.b.id])).rows.map(row => JSON.stringify(row.facts)))
      .toEqual(before.map(row => JSON.stringify(JSON.parse(row))));
    await session.query("commit");
    expect(await productionReceipt(f)).toEqual([2, 2]);
    expect((await f.read()).lines.map(line => line.qty_received)).toEqual([1, 2]);
    expect((await f.history()).rows.find(row => row.id === typed.id)?.note).toBe("transfer checked by forklift driver");
  });

  it("does not relabel or repair a full-shell pair, an unrelated bin pair, or another tenant with the same transfer number", async () => {
    const f = await fixture();
    await runCommand("receive_stock_transfer", f.input, f.ctx);
    const other = await fixture();
    await runCommand("receive_stock_transfer", other.input, other.ctx);
    const otherHistory = await other.history();
    expect(otherHistory.rows.filter(row => row.note === "empty kegs TRF-0001").map(row => row.qty)).toEqual([2, 2]);
    expect(otherHistory.rows.some(row => row.note?.includes(f.transferId))).toBe(false);
    await expect(runCommand("get_stock_transfer", { transferId: f.transferId }, other.ctx)).rejects.toThrow();
    expect((await runCommand("list_keg_events", { poolId: f.pool.id }, other.ctx) as History).rows).toEqual([]);
    const customIds = sql(`insert into keg_events(brewery_id,pool_id,keg_size,location_id,bin_id,qty,reason,note,created_by,at,created_at)
      select '${f.b.id}','${f.pool.id}','half_bbl','${f.from.id}','${f.from.binId}',1,reason::keg_event_reason,'empty kegs TRF-0001','${f.ctx.userId}',t.received_at,t.received_at
      from stock_transfers t cross join (values ('transferred_out'),('transferred_in')) reasons(reason) where t.id='${f.transferId}' returning id`, true);
    const session = await repair();
    expect((await session.query("select note from keg_events where id=any($1::uuid[])", [customIds])).rows.map(row => row.note)).toEqual(["empty kegs TRF-0001", "empty kegs TRF-0001"]);
    expect((await session.query("select count(*)::int n from keg_events where brewery_id=$1 and note='full kegs TRF-0001'", [f.b.id])).rows[0].n).toBe(2);
    await session.query("commit");
    expect(await productionReceipt(other)).toEqual([2, 2]);
  });

  it("redacts a reserved UUID lookup note when the document is unavailable instead of leaking a cross-tenant number", async () => {
    const f = await fixture();
    const other = await fixture();
    const row = await ins("keg_events", { brewery_id: f.b.id, pool_id: f.pool.id, keg_size: "half_bbl", location_id: f.from.id,
      bin_id: f.from.binId, qty: 1, reason: "transferred_out", note: `transfer ${other.transferId}`, created_by: f.ctx.userId });
    expect((await f.history()).rows.find(event => event.id === row.id)?.note).toBe("Stock transfer");
  });

  it("a legacy receipt committing after the repair snapshot needs no backfill and is visible to both readers", async () => {
    const f = await fixture();
    const legacy = await staffSession(f.ctx.userId);
    // Post the receipt in an open transaction: the repair cannot see its rows.
    await legacy.query("select receive_stock_transfer($1,$2::jsonb,$3)", [f.transferId,
      JSON.stringify(f.input.lines.map(line => ({ line_id: line.lineId, qty: line.qty }))), crypto.randomUUID()]);
    const session = await repair();
    await session.query("commit");
    await legacy.query("commit");
    expect(await productionReceipt(f)).toEqual([2, 2]);
    expect((await f.read()).lines.map(line => line.qty_received)).toEqual([1, 2]);
    expect((await f.history()).rows.filter(row => row.note === "empty kegs TRF-0001")).toHaveLength(2);
  });

  it("serializes competing receives, and an invalid receipt rolls back without adding any ledger entries", async () => {
    const f = await fixture();
    await expect(runCommand("receive_stock_transfer", { transferId: f.transferId, lines: f.input.lines.map(line => ({ ...line, qty: 99 })) }, f.ctx)).rejects.toThrow(/received quantity/);
    expect(sql(`select count(*) from keg_events where brewery_id='${f.b.id}'`, true)).toEqual(["1"]);
    const first = await staffSession(f.ctx.userId);
    const second = await staffSession(f.ctx.userId);
    const observer = await pgSession();
    const args = [f.transferId, JSON.stringify(f.input.lines.map(line => ({ line_id: line.lineId, qty: line.qty }))), crypto.randomUUID()];
    await first.query("select receive_stock_transfer($1,$2::jsonb,$3)", args);
    const pid = (await second.query("select pg_backend_pid() pid")).rows[0].pid;
    const competing = second.query("select receive_stock_transfer($1,$2::jsonb,$3)", [...args.slice(0, 2), crypto.randomUUID()])
      .then(() => null, error => error as Error);
    await expect.poll(async () => (await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type).toBe("Lock");
    await first.query("commit");
    expect(await competing).toMatchObject({ message: expect.stringMatching(/received/) });
    expect(await productionReceipt(f)).toEqual([2, 2]);
    expect(sql(`select count(*) from keg_events where brewery_id='${f.b.id}'`, true)).toEqual(["5"]);
  });
});

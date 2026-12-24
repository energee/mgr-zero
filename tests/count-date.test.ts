// record_movement's countedOn: a finished-goods count typed in late is dated the day it was counted.
import { beforeAll, expect, it } from "vitest";
import { ins, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

const ZONE = "Pacific/Kiritimati";
const today = `(now() at time zone '${ZONE}')::date`;
/** The brewery's day, `back` days ago. */
const day = (back: number) => sql(`select (${today} - ${back})::text`, true)[0];

type Fixture = { breweryId: string; ctx: Ctx; skuId: string; lotId: string; place: { locationId: string; binId: string } };

/** A brewery with 10 half-barrel kegs of one lot on hand since `stockedOn`. */
async function fixture(stockedOn: string): Promise<Fixture> {
  const { id: breweryId } = await makeBrewery();
  sql(`update breweries set timezone='${ZONE}' where id='${breweryId}'`);
  const ctx = await makeStaffCtx(breweryId);
  const { id: locationId, binId } = await seedLocation(breweryId);
  const { skuId, brandId } = await seedCatalog(breweryId, { bblPerUnit: 0.5, packageType: "keg" });
  const run = await ins("packaging_runs", { brewery_id: breweryId, brand_id: brandId, planned_on: stockedOn, created_by: ctx.userId });
  const { id: lotId } = await ins("lots", { brewery_id: breweryId, packaging_run_id: run.id, brand_id: brandId, code: "COUNT-LOT", packaged_on: stockedOn });
  const f = { breweryId, ctx, skuId, lotId, place: { locationId, binId } };
  await stock(f, 10, stockedOn);
  return f;
}
const stock = (f: Fixture, qty: number, occurredOn: string) =>
  ins("inventory_movements", { brewery_id: f.breweryId, sku_id: f.skuId, location_id: f.place.locationId, bin_id: f.place.binId, lot_id: f.lotId,
    qty, type: qty > 0 ? "opening_balance" : "loss", occurred_on: occurredOn, created_by: f.ctx.userId });
const adjustment = (f: Fixture, qty: number, countedOn?: string) => ({ skuId: f.skuId, lotId: f.lotId, ...f.place, qty, type: "adjustment" as const, countedOn });
const adjustments = (f: Fixture) => sql(`select occurred_on from inventory_movements where brewery_id='${f.breweryId}' and type='adjustment' order by created_at`, true);

let f: Fixture;
beforeAll(async () => { f = await fixture(day(20)); });

it("puts a count typed in after the period ended in that period, and names its day in the ledger and lot trace", async () => {
  const [lastStart, lastEnd, thisStart, thisEnd] = sql(`select unnest(array[date_trunc('month', ${today}) - interval '1 month', date_trunc('month', ${today}) - interval '1 day',
    date_trunc('month', ${today}), date_trunc('month', ${today}) + interval '1 month - 1 day']::date[])::text`, true);
  const g = await fixture(lastStart);
  const { id } = await runCommand("record_movement", adjustment(g, -2, lastEnd), g.ctx) as { id: string };
  expect(sql(`select concat_ws('|', occurred_on, created_at > now() - interval '1 hour') from inventory_movements where id='${id}'`, true)).toEqual([`${lastEnd}|t`]);

  const kegs = async (periodStart: string, periodEnd: string) => (await runCommand("generate_compliance_report", { jurisdiction: "TTB", periodStart, periodEnd }, g.ctx) as
    { figures: { lines: { class: string }[] } }).figures.lines.find(line => line.class === "keg");
  expect(await kegs(lastStart, lastEnd)).toMatchObject({ in: 5, out: 1, end: 4 });
  expect(await kegs(thisStart, thisEnd)).toMatchObject({ begin: 4, in: 0, out: 0, end: 4 });

  const log = await runCommand("list_movements", { movementId: id }, g.ctx) as { rows: object[] };
  expect(log.rows).toEqual([expect.objectContaining({ id, occurred_on: lastEnd })]);
  const trace = await runCommand("trace_lot", { lotId: g.lotId }, g.ctx) as { movements: object[] };
  expect(trace.movements).toContainEqual(expect.objectContaining({ id, occurred_on: lastEnd }));
});

it("replays one dated request, refuses its id for another day, and keeps the identity of a request without a day", async () => {
  const send = (requestId: string, countedOn?: string) => runCommand("record_movement", adjustment(f, 1, countedOn), f.ctx, { requestId, correlationId: requestId });
  const dated = crypto.randomUUID(), undated = crypto.randomUUID();
  const saved = await send(dated, day(3));
  expect(await send(dated, day(3))).toEqual(saved);
  await expect(send(dated, day(2))).rejects.toMatchObject({ status: 409 });
  await expect(send(dated)).rejects.toMatchObject({ status: 409 });

  expect(await send(undated)).toMatchObject({ occurred_on: day(0) });
  // The payload hashed before countedOn existed.
  expect(sql(`select payload_hash = extensions.digest(jsonb_build_object('brewery', '${f.breweryId}'::uuid, 'sku', '${f.skuId}'::uuid,
      'location', '${f.place.locationId}'::uuid, 'bin', '${f.place.binId}'::uuid, 'qty', 1::numeric, 'type', 'adjustment', 'sale_channel', null,
      'dest_state', null, 'note', null, 'lot', '${f.lotId}'::uuid)::text, 'sha256')
    from private.command_requests where request_id='${undated}'`, true)).toEqual(["t"]);
});

it("takes a day only for an adjustment, and never a future one", async () => {
  const before = adjustments(f);
  await expect(runCommand("record_movement", { ...adjustment(f, -1, day(1)), type: "loss" }, f.ctx)).rejects.toThrow("only an adjustment takes a counted day");
  await expect(runCommand("record_movement", adjustment(f, 1, day(-1)), f.ctx)).rejects.toThrow("a count cannot be dated in the future");
  expect(adjustments(f)).toEqual(before);
  await runCommand("record_movement", adjustment(f, 1, day(0)), f.ctx);
  expect(adjustments(f)).toEqual([...before, day(0)]);
});

it("refuses a day in or before a filed period, and before the books opened", async () => {
  const g = await fixture(day(20));
  await ins("report_filings", { brewery_id: g.breweryId, jurisdiction: "PA", period_start: day(12), period_end: day(8), figures: {}, filed_at: new Date().toISOString(), filed_by: g.ctx.userId });
  for (const back of [15, 10, 8]) {
    await expect(runCommand("record_movement", adjustment(g, 1, day(back)), g.ctx)).rejects.toThrow("a report is filed for a period ending on or after");
  }
  sql(`update breweries set books_opened_on='${day(5)}' where id='${g.breweryId}'`);
  await expect(runCommand("record_movement", adjustment(g, 1, day(6)), g.ctx)).rejects.toThrow("the books opened on");
  expect(adjustments(g)).toEqual([]);
  await runCommand("record_movement", adjustment(g, 1, day(5)), g.ctx);
});

it("refuses taking out stock that was not on hand that day or on a later one, but adds stock on any open day", async () => {
  const g = await fixture(day(6));
  await expect(runCommand("record_movement", adjustment(g, -1, day(7)), g.ctx)).rejects.toThrow(/had only 0 on hand on .*; choose a later date or another lot/);
  // 10 held, 8 lost three days ago, 8 found today: on hand now, but not on the days between.
  await stock(g, -8, day(3));
  await stock(g, 8, day(0));
  await expect(runCommand("record_movement", adjustment(g, -4, day(5)), g.ctx)).rejects.toThrow(/had only 2 on hand on/);
  expect(adjustments(g)).toEqual([]);
  await runCommand("record_movement", adjustment(g, 4, day(7)), g.ctx);
  await runCommand("record_movement", adjustment(g, -4, day(5)), g.ctx);
  expect(adjustments(g)).toEqual([day(7), day(5)]);
});

it("sends a dated count proposed in Ask MGR to the form instead of dropping its day", async () => {
  const requestId = crypto.randomUUID();
  const { id: conversationId } = await runCommand("create_chat_conversation", {}, f.ctx, { requestId, correlationId: requestId }) as { id: string };
  await expect(runCommand("preview_command", { name: "record_movement", input: adjustment(f, 1, day(1)), conversationId }, f.ctx)).rejects.toThrow("Ask MGR cannot date a count");
});

// tests/return-ship-deadlock.test.ts — issue #2822: recording a return and
// shipping another order in one brewery must not deadlock. Shipping locks the
// inventory ledger, then the keg ledger, then takes an invoice number. A third
// session holds the keg ledger, so the shipment pauses while it holds the
// inventory ledger. The return then runs; when the keg ledger is released, the
// two either deadlock (40P01) or the return waits for the shipment.
import { afterEach, describe, expect, it } from "vitest";
import { closePgSessions, makeBrewery, makeStaffCtx, pgSession, priceSku, seedCatalog, seedCustomer, seedLocation, staffSession } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

afterEach(closePgSessions);

/** A brewery with one shipped and invoiced order and one picked order. */
async function invoicedAndPicked() {
  const b = await makeBrewery();
  const ctx = await makeStaffCtx(b.id, "admin");
  const wh = await seedLocation(b.id);
  const { customerId, shipToId, saleChannelId } = await seedCustomer(b.id);
  const { skuId, brandId, formatId } = await seedCatalog(b.id);
  await priceSku(b.id, { saleChannelId, brandId, formatId, cents: 3600 });
  await runCommand("record_movement", { skuId, locationId: wh.id, binId: wh.binId, qty: 10, type: "opening_balance" }, ctx);
  const db = await pgSession();
  const picked = async () => {
    const { order_id: orderId } = await runCommand("create_order", { kind: "wholesale", customerId, shipToId, fromLocationId: wh.id, lines: [{ skuId, qty: 2 }] }, ctx) as { order_id: string };
    await runCommand("submit_order", { orderId }, ctx);
    await runCommand("confirm_order", { orderId }, ctx);
    const lineId = (await db.query("select id from public.order_lines where order_id=$1", [orderId])).rows[0].id as string;
    await runCommand("record_pick", { orderId, picks: [{ lineId, qty: 2 }] }, ctx);
    return { orderId, lineId };
  };
  const first = await picked();
  const { invoice_id: invoiceId } = await runCommand("ship_order", { orderId: first.orderId, ship: [{ lineId: first.lineId, qty: 2 }] }, ctx) as { invoice_id: string };
  const invoiceLineId = (await db.query("select id from public.invoice_lines where invoice_id=$1 and kind='sku'", [invoiceId])).rows[0].id as string;
  return { breweryId: b.id, userId: ctx.userId, locationId: wh.id, db, next: await picked(), invoiceId, returned: JSON.stringify([{ invoice_line_id: invoiceLineId, qty: 1 }]) };
}

describe("a return racing a shipment of another order (#2822)", { concurrent: false }, () => {
  it.each(["return_shipment", "create_credit_memo"])("%s waits for the shipment, and both finish", async fn => {
    const f = await invoicedAndPicked();
    const waiting = (pid: number) => expect.poll(async () =>
      (await f.db.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 5000 }).toBe("Lock");
    const pidOf = async (c: typeof f.db) => (await c.query("select pg_backend_pid() pid")).rows[0].pid as number;
    const [holder, shipping, returning] = [await pgSession(), await staffSession(f.userId), await staffSession(f.userId)];
    const [shippingPid, returningPid] = [await pidOf(shipping), await pidOf(returning)];

    await holder.query("begin");
    await holder.query("select private.lock_ledger($1,'keg_events')", [f.breweryId]);
    const ship = shipping.query("select public.ship_order($1,$2,null,null,$3) result", [f.next.orderId, JSON.stringify([{ line_id: f.next.lineId, qty_shipped: 2 }]), crypto.randomUUID()]);
    ship.catch(() => {});
    await waiting(shippingPid);
    const back = returning.query(`select public.${fn}($1,$2,$3,'unsold',$4) result`, [f.invoiceId, f.returned, f.locationId, crypto.randomUUID()]);
    back.catch(() => {});
    await waiting(returningPid);

    await holder.query("commit");
    const shipped = (await ship).rows[0].result as { invoice_id: string };
    await shipping.query("commit");
    await back;
    await returning.query("commit");
    const numbered = await f.db.query("select kind, invoice_no from public.invoices where brewery_id=$1 order by invoice_no", [f.breweryId]);
    expect(numbered.rows.map(row => row.kind)).toEqual(["invoice", "invoice", "credit_memo"]);
    expect(shipped.invoice_id).toBeTruthy();
    const onHand = await f.db.query("select sum(qty) qty from public.inventory_movements where brewery_id=$1", [f.breweryId]);
    expect(Number(onHand.rows[0].qty)).toBe(7);
  });
});

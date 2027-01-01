// tests/portal-discard-draft.test.ts — a buyer discards a saved draft of their own account (#2533).
// Refusals go straight to portal_discard_draft as a signed-in buyer, so the database is what refuses.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, closePgSessions, makeBrewery, makeCustomerUser, makeStaffCtx, orderLineBaseline, pgSession, priceSku, seedCatalog, seedCustomer, seedLocation, sql, staffSession } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import { toPortalOrdersViewProps, type PortalOrdersSnapshot } from "../lib/mgr/portal-orders-view";
import "../lib/commands/all";

type Buyer = { db: Awaited<ReturnType<typeof asUser>>; userId: string; breweryId: string; roles: ["customer"]; customerId: string };
type Account = { breweryId: string; customerId: string; shipToId: string; skuId: string; staff: Awaited<ReturnType<typeof makeStaffCtx>>; warehouseId: string; buyer: Buyer };

/** A brewery that sells one beer, with one customer account and its buyer. */
async function seedAccount(): Promise<Account> {
  const breweryId = (await makeBrewery()).id;
  const staff = await makeStaffCtx(breweryId, "admin");
  const warehouse = await seedLocation(breweryId);
  await runCommand("set_portal_fulfillment_source", { locationId: warehouse.id }, staff);
  const { skuId, brandId, formatId } = await seedCatalog(breweryId);
  const customer = await seedCustomer(breweryId);
  await priceSku(breweryId, { saleChannelId: customer.saleChannelId, brandId, formatId, cents: 3600 });
  return { breweryId, customerId: customer.customerId, shipToId: customer.shipToId, skuId, staff, warehouseId: warehouse.id, buyer: await makeBuyer(breweryId, customer.customerId) };
}

async function makeBuyer(breweryId: string, customerId: string): Promise<Buyer> {
  const user = await makeCustomerUser(customerId);
  return { db: await asUser(user.email), userId: user.id, breweryId, roles: ["customer"], customerId };
}

const saveDraft = async (a: Account, buyer = a.buyer) =>
  (await runCommand("portal_create_order", { shipToId: a.shipToId, lines: [{ skuId: a.skuId, qty: 2 }] }, buyer) as { order_id: string }).order_id;

const discard = (buyer: Buyer, orderId: string, scope: { breweryId: string; customerId: string } = buyer, requestId = crypto.randomUUID()) =>
  buyer.db.rpc("portal_discard_draft", { p_brewery: scope.breweryId, p_customer: scope.customerId, p_order: orderId, p_request_id: requestId });

const statusOf = async (orderId: string) => (await admin.from("orders").select("status").eq("id", orderId).single().throwOnError()).data!.status;
const cancellations = async (orderId: string) =>
  (await admin.from("order_events").select("actor, payload").eq("order_id", orderId).eq("event", "cancelled").throwOnError()).data;

let a: Account;
beforeAll(async () => { a = await seedAccount(); });

describe("discarding a draft", () => {
  it("cancels it, keeps it in Order history, and says who did it", async () => {
    const orderId = await saveDraft(a);
    await runCommand("portal_discard_draft", { orderId }, a.buyer);

    const { rows } = await runCommand("portal_orders", {}, a.buyer) as { rows: PortalOrdersSnapshot["orders"] };
    const row = toPortalOrdersViewProps({ breweryName: "B", orders: rows }).rows.find(r => r.key === orderId);
    expect(row).toMatchObject({ detail: "Cancelled", verb: undefined, actionHref: undefined });
    expect(await cancellations(orderId)).toEqual([{ actor: a.buyer.userId, payload: { reason: "Discarded by the customer" } }]);
  });

  it("lets a coworker on the same account discard it", async () => {
    const orderId = await saveDraft(a);
    await runCommand("portal_discard_draft", { orderId }, await makeBuyer(a.breweryId, a.customerId));
    expect(await statusOf(orderId)).toBe("cancelled");
  });

  it("takes a draft the brewery started for the account, which the buyer can already edit and place", async () => {
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "wholesale", customerId: a.customerId, shipToId: a.shipToId, fromLocationId: a.warehouseId, lines: [{ skuId: a.skuId, qty: 1 }],
    }, a.staff) as { order_id: string };
    await runCommand("portal_discard_draft", { orderId }, a.buyer);
    expect(await statusOf(orderId)).toBe("cancelled");
  });

  it("answers a repeated request without cancelling twice", async () => {
    const orderId = await saveDraft(a);
    const requestId = crypto.randomUUID();
    const first = await discard(a.buyer, orderId, a.buyer, requestId);
    expect(first).toMatchObject({ error: null, data: { order_id: orderId } });
    expect((await discard(a.buyer, orderId, a.buyer, requestId)).data).toEqual(first.data);
    expect(await cancellations(orderId)).toHaveLength(1);
    // The same request id cannot discard a different draft.
    const other = await saveDraft(a);
    expect((await discard(a.buyer, other, a.buyer, requestId)).error?.code).toBe("MG409");
    expect(await statusOf(other)).toBe("draft");
  });

  it("emails and notifies nobody", async () => {
    const orderId = await saveDraft(a);
    await runCommand("portal_discard_draft", { orderId }, a.buyer);
    expect(sql(`select count(*) from private.order_email_deliveries where order_id = '${orderId}'`)).toEqual(["0"]);
    expect(sql(`select count(*) from public.notification_occurrences where subject_id = '${orderId}'`)).toEqual(["0"]);
  });
});

describe("the database refuses", () => {
  it.each(["submitted", "confirmed"])("an order that is already %s", async status => {
    const orderId = await saveDraft(a);
    await runCommand("submit_order", { orderId }, a.staff);
    if (status === "confirmed") await runCommand("confirm_order", { orderId }, a.staff);
    expect((await discard(a.buyer, orderId)).error?.message).toBe(`order is ${status}`);
    expect(await statusOf(orderId)).toBe(status);
  });

  it("another customer's draft, whichever account the buyer names", async () => {
    const other = await seedCustomer(a.breweryId, { name: "Other account" });
    const orderId = (await admin.from("orders").insert({
      brewery_id: a.breweryId, kind: "wholesale", customer_id: other.customerId, ship_to_id: other.shipToId,
      sale_channel_id: other.saleChannelId, from_location_id: a.warehouseId, created_by: a.staff.userId,
    }).select("id").single().throwOnError()).data!.id;
    expect((await discard(a.buyer, orderId)).error?.message).toBe("order not found");
    expect((await discard(a.buyer, orderId, { breweryId: a.breweryId, customerId: other.customerId })).error?.code).toBe("42501");
    expect(await statusOf(orderId)).toBe("draft");
  });

  it("another brewery's draft, whichever brewery the buyer names", async () => {
    const elsewhere = await seedAccount();
    const orderId = await saveDraft(elsewhere);
    expect((await discard(a.buyer, orderId)).error?.message).toBe("order not found");
    expect((await discard(a.buyer, orderId, elsewhere)).error?.code).toBe("42501");
    expect((await discard(a.buyer, orderId, { breweryId: a.breweryId, customerId: elsewhere.customerId })).error?.code).toBe("42501");
    expect(await statusOf(orderId)).toBe("draft");
  });

  it("a draft taproom transfer, which has no customer and no buyer can see", async () => {
    const taproom = await seedLocation(a.breweryId, { name: "Taproom", uses: ["taproom"] });
    const { order_id: orderId } = await runCommand("create_order", {
      kind: "taproom_transfer", fromLocationId: a.warehouseId, toLocationId: taproom.id, lines: [{ skuId: a.skuId, qty: 1 }],
    }, a.staff) as { order_id: string };
    await expect(runCommand("portal_order", { orderId }, a.buyer)).rejects.toMatchObject({ code: "not_found" });
    expect((await discard(a.buyer, orderId)).error?.message).toBe("order not found");
    expect(await statusOf(orderId)).toBe("draft");
  });

  it("staff, who cancel orders with a reason instead", async () => {
    const orderId = await saveDraft(a);
    expect((await discard({ ...a.buyer, db: a.staff.db }, orderId)).error?.code).toBe("42501");
    expect(await statusOf(orderId)).toBe("draft");
  });
});

describe("a tab that still has the discarded draft open", () => {
  it("cannot save, place or discard it, and says the order is cancelled", async () => {
    const orderId = await saveDraft(a);
    const expectedLines = orderLineBaseline(orderId);
    const cart = { shipToId: a.shipToId, lines: [{ skuId: a.skuId, qty: 5 }] };
    const { quoteId } = await runCommand("portal_quote_order", cart, a.buyer) as { quoteId: string };
    await runCommand("portal_discard_draft", { orderId }, a.buyer);

    await expect(runCommand("portal_update_draft_order", { orderId, expectedLines, ...cart }, a.buyer)).rejects.toThrow("order is cancelled");
    await expect(runCommand("portal_submit_quote", { quoteId, orderId, expectedLines }, a.buyer)).rejects.toThrow("order is cancelled");
    await expect(runCommand("portal_submit_order", { orderId }, a.buyer)).rejects.toThrow();
    await expect(runCommand("portal_discard_draft", { orderId }, a.buyer)).rejects.toThrow("order is cancelled");
    expect(await statusOf(orderId)).toBe("cancelled");
    expect((await admin.from("order_lines").select("qty_ordered").eq("order_id", orderId)).data).toEqual([{ qty_ordered: 2 }]);
  });
});

describe("discarding a draft while it is being placed", () => {
  afterEach(closePgSessions);

  // Same race as portal-adjust-deadlock.test.ts: placing locks the draft, then the
  // brewery, then the source location. Holding the location pauses it with the draft locked.
  it("waits for the order to be placed instead of deadlocking, and is then refused", async () => {
    const orderId = await saveDraft(a);
    const { quoteId } = await runCommand("portal_quote_order", { shipToId: a.shipToId, lines: [{ skuId: a.skuId, qty: 2 }] }, a.buyer) as { quoteId: string };
    const holder = await pgSession(), observer = await pgSession();
    const placing = await staffSession(a.buyer.userId), discarding = await staffSession(a.buyer.userId);
    const pidOf = async (c: typeof placing) => (await c.query("select pg_backend_pid() pid")).rows[0].pid as number;
    const [placingPid, discardingPid] = [await pidOf(placing), await pidOf(discarding)];
    const waits = (pid: number) => expect.poll(async () =>
      (await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 5000 }).toBe("Lock");

    await holder.query("begin");
    await holder.query("select 1 from public.locations where id=$1 for update", [a.warehouseId]);
    const placed = placing.query("select public.portal_submit_quote($1,$2,$3,$4,$5,$6)", [a.breweryId, a.customerId, quoteId, orderId, crypto.randomUUID(), JSON.stringify(orderLineBaseline(orderId))])
      .then(() => "placed", (e: Error) => e.message);
    await waits(placingPid);
    const discarded = discarding.query("select public.portal_discard_draft($1,$2,$3,$4)", [a.breweryId, a.customerId, orderId, crypto.randomUUID()])
      .then(() => "discarded", (e: Error) => e.message);
    await waits(discardingPid);

    await holder.query("commit");
    expect(await placed).toBe("placed");
    await placing.query("commit");
    expect(await discarded).toBe("order is submitted");
    expect(await statusOf(orderId)).toBe("submitted");
  });
});

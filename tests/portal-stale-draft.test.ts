// #2934: saved changes from another buyer must survive stale saves and checkouts.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, closePgSessions, makeBrewery, makeCustomerUser, makeStaffCtx, orderLineBaseline, pgSession, priceSku, seedCatalog, seedCustomer, seedLocation, sql, staffSession } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

let f: Awaited<ReturnType<typeof setup>>;
async function setup() {
  const brewery = await makeBrewery();
  const staff = await makeStaffCtx(brewery.id);
  const source = await seedLocation(brewery.id);
  const customer = await seedCustomer(brewery.id);
  const catalog = await seedCatalog(brewery.id);
  await priceSku(brewery.id, { saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 3600 });
  await runCommand("set_portal_fulfillment_source", { locationId: source.id }, staff);
  const buyers = await Promise.all([1, 2].map(async () => {
    const user = await makeCustomerUser(customer.customerId);
    return { db: await asUser(user.email), userId: user.id, breweryId: brewery.id, roles: ["customer"] as ["customer"], customerId: customer.customerId };
  }));
  return { brewery, staff, customer, catalog, buyers };
}
beforeAll(async () => { f = await setup(); });
afterEach(closePgSessions);
const fields = (qty = 2, note = "original") => ({ shipToId: f.customer.shipToId, note, lines: [{ skuId: f.catalog.skuId, qty }] });
const draft = async () => (await runCommand("portal_create_order", fields(), f.buyers[0]) as { order_id: string }).order_id;
const quote = async (qty = 2, note = "stale note", buyer = f.buyers[0]) => (await runCommand("portal_quote_order", fields(qty, note), buyer) as { quoteId: string }).quoteId;
async function saved(orderId: string) {
  return {
    order: (await admin.from("orders").select("status,note").eq("id", orderId).single().throwOnError()).data,
    lines: (await admin.from("order_lines").select("id,qty_ordered").eq("order_id", orderId).throwOnError()).data,
    events: (await admin.from("order_events").select("id,event").eq("order_id", orderId).order("id").throwOnError()).data,
  };
}

describe("saved portal draft baseline", () => {
  it.each(["save", "place"])("refuses stale %s without changing the other buyer's saved draft", async action => {
    const orderId = await draft();
    const expectedLines = orderLineBaseline(orderId);
    const quoteId = await quote(2, "stale note", f.buyers[1]);
    await runCommand("portal_update_draft_order", { orderId, expectedLines, ...fields(4, "other buyer") }, f.buyers[0]);
    const before = await saved(orderId);
    const command = action === "save" ? "portal_update_draft_order" : "portal_submit_quote";
    const input = action === "save" ? { orderId, expectedLines, ...fields(2, "stale note") } : { orderId, expectedLines, quoteId };
    await expect(runCommand(command, input, f.buyers[1])).rejects.toThrow(/This draft was changed after you opened it/);
    expect(await saved(orderId)).toEqual(before);
    expect(before.order).toEqual({ status: "draft", note: "other buyer" });
    expect(before.lines).toEqual([{ id: expect.any(String), qty_ordered: 4 }]);
  });

  it("also detects a header-only save with the same quantities", async () => {
    const orderId = await draft();
    const expectedLines = orderLineBaseline(orderId);
    await runCommand("portal_update_draft_order", { orderId, expectedLines, ...fields(2, "new note") }, f.buyers[0]);
    await expect(runCommand("portal_update_draft_order", { orderId, expectedLines, ...fields() }, f.buyers[1])).rejects.toThrow(/This draft was changed/);
    expect((await saved(orderId)).order?.note).toBe("new note");
  });

  it.each(["save", "place"])("replays the exact %s result before checking a now-outdated baseline", async action => {
    const orderId = await draft();
    const expectedLines = orderLineBaseline(orderId);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const command = action === "save" ? "portal_update_draft_order" : "portal_submit_quote";
    const input = action === "save" ? { orderId, expectedLines, ...fields(3) } : { orderId, expectedLines, quoteId: await quote(3) };
    const first = await runCommand(command, input, f.buyers[0], execution);
    if (action === "save") await runCommand(command, { orderId, expectedLines: orderLineBaseline(orderId), ...fields(4, "later save") }, f.buyers[1]);
    const before = await saved(orderId);
    expect(await runCommand(command, input, f.buyers[0], execution)).toEqual(first);
    expect(await saved(orderId)).toEqual(before);
    await expect(runCommand(command, { ...input, expectedLines: {} }, f.buyers[0], execution)).rejects.toThrow(/different payload/);
  });

  it("requires a baseline from old portal clients, including direct updates omitting customer scope", async () => {
    const orderId = await draft();
    const before = await saved(orderId);
    await expect(runCommand("portal_update_draft_order", { orderId, ...fields(9) }, f.buyers[0])).rejects.toThrow(/Reload this draft/);
    const direct = await f.buyers[0].db.rpc("update_draft_order", {
      p_order: orderId, p_ship_to: null, p_requested: null, p_po: null, p_note: null,
      p_lines: [{ sku_id: f.catalog.skuId, qty: 9 }], p_request_id: crypto.randomUUID(),
    });
    expect(direct.error?.message).toMatch(/Reload this draft/);
    await expect(runCommand("portal_submit_quote", { orderId, quoteId: await quote() }, f.buyers[0])).rejects.toThrow(/Reload this draft/);
    expect(await saved(orderId)).toEqual(before);
  });

  it.each(["save", "place"])("compares a %s after waiting for a concurrent save to commit", async action => {
    const orderId = await draft();
    const expectedLines = orderLineBaseline(orderId);
    const writer = await staffSession(f.buyers[0].userId);
    await writer.query("select public.update_draft_order($1,null,null,null,$2,$3,$4,false,$5,$6,null,$7)",
      [orderId, "concurrent save", JSON.stringify([{ sku_id: f.catalog.skuId, qty: 4 }]), crypto.randomUUID(), f.brewery.id, f.customer.customerId, JSON.stringify(expectedLines)]);
    const reader = await staffSession(f.buyers[1].userId);
    const pid = (await reader.query("select pg_backend_pid() pid")).rows[0].pid;
    const observer = await pgSession();
    const outcome = (action === "place"
      ? reader.query("select public.portal_submit_quote($1,$2,$3,$4,$5,$6)",
        [f.brewery.id, f.customer.customerId, await quote(2, "stale note", f.buyers[1]), orderId, crypto.randomUUID(), JSON.stringify(expectedLines)])
      : reader.query("select public.update_draft_order($1,null,null,null,$2,$3,$4,false,$5,$6,null,$7)",
        [orderId, "stale save", JSON.stringify([{ sku_id: f.catalog.skuId, qty: 2 }]), crypto.randomUUID(), f.brewery.id, f.customer.customerId, JSON.stringify(expectedLines)]))
      .then(() => "saved", (error: Error) => error.message);
    try {
      await expect.poll(async () => (await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type).toBe("Lock");
      await writer.query("commit");
      expect(await outcome).toMatch(/This draft was changed/);
      expect((await saved(orderId)).order).toEqual({ status: "draft", note: "concurrent save" });
    } finally { await reader.query("rollback"); await writer.query("rollback"); }
  });

  it.each(["save", "place"])("replays completed legacy %s requests that had no baseline", async action => {
    const orderId = await draft();
    const quoteId = action === "place" ? await quote() : null;
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    // A pre-upgrade completion has the old payload hash, with no expected_lines key.
    const payload = action === "place"
      ? { brewery: f.brewery.id, customer: f.customer.customerId, quoteId, orderId }
      : { order: orderId, ship_to: null, requested: null, po: null, note: null, lines: [{ sku_id: f.catalog.skuId, qty: 2 }], clear_requested: false, expected_brewery: f.brewery.id, expected_customer: f.customer.customerId };
    sql(`select set_config('request.jwt.claim.sub','${f.buyers[0].userId}',true);
      select private.claim_command_request('${f.brewery.id}','${action === "place" ? "portal_submit_quote" : "update_draft_order"}','${execution.requestId}','${JSON.stringify(payload)}'::jsonb);
      select private.complete_command_request('${execution.requestId}','${JSON.stringify({ order_id: orderId })}'::jsonb);`);
    await runCommand("portal_update_draft_order", { orderId, expectedLines: orderLineBaseline(orderId), ...fields(4, "newer save") }, f.buyers[1]);
    const before = await saved(orderId);
    const input = action === "place" ? { orderId, quoteId } : { orderId, lines: fields().lines };
    expect(await runCommand(action === "place" ? "portal_submit_quote" : "portal_update_draft_order", input, f.buyers[0], execution)).toEqual({ order_id: orderId });
    expect(await saved(orderId)).toEqual(before);
  });

  it("does not let a dual staff/buyer omit the baseline when acting through the portal", async () => {
    const orderId = await draft();
    await admin.from("customer_users").insert({ customer_id: f.customer.customerId, user_id: f.staff.userId }).throwOnError();
    await expect(runCommand("portal_update_draft_order", { orderId, ...fields(9) }, { ...f.staff, roles: ["customer"], customerId: f.customer.customerId })).rejects.toThrow(/Reload this draft/);
    expect((await saved(orderId)).lines).toEqual([{ id: expect.any(String), qty_ordered: 2 }]);
  });

  it("places a current draft's first split group and new orders without a draft baseline", async () => {
    const orderId = await draft();
    const first = await runCommand("portal_submit_quote", { orderId, expectedLines: orderLineBaseline(orderId), quoteId: await quote(1) }, f.buyers[0]);
    expect(first).toEqual({ order_id: orderId });
    const next = await f.buyers[1].db.rpc("portal_submit_quote", {
      p_brewery: f.brewery.id, p_customer: f.customer.customerId, p_quote: await quote(1, "stale note", f.buyers[1]), p_order: null, p_request_id: crypto.randomUUID(),
    });
    expect(next.error).toBeNull();
    expect(next.data).toMatchObject({ order_id: expect.not.stringMatching(orderId) });
  });
});

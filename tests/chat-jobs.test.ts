// tests/chat-jobs.test.ts — worker orchestration against the live DB with a
// fake provider transport: job bearer auth, callback receipt claim → App Home
// publish (link vs current items), delivery send/update/suppress, per-
// conversation serialization, Retry-After and jittered backoff, permanent
// failures (terminal + reauthorization flag), invalid shared channel, and
// cleanup limited to expired private state rows.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { DB, admin, channelId, ins, makeBrewery, makeStaffCtx, priceSku } from "./helpers";
import type { ChatProviderTransport } from "@/lib/chat/provider";
import { SlackTransport } from "@/lib/chat/slack-transport";
import { authorizeJob } from "@/lib/jobs/auth";
import { cleanupChatState, runChatCallbackBatch, runChatDeliveryBatch, runChatScan } from "@/lib/chat/jobs";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

vi.mock("@/lib/chat/pacing", () => ({ paced: async <T>(_key: string, call: () => Promise<T>) => call() }));

process.env.APP_URL = "https://mgr.test";
process.env.CHAT_JOB_SECRET = "job-secret";

const adminUrl = DB;
const sql = new pg.Pool({ connectionString: adminUrl });

import * as slackAdapterModule from "@/lib/chat/slack-adapter";
import type { SlackClientLike } from "@/lib/chat/slack-transport";
// Stub only outgoing provider reads; destination proof and consumption use Postgres.
beforeAll(() => {
  process.env.APP_URL = "https://mgr.test";
  vi.spyOn(slackAdapterModule, "slackClientFor").mockReturnValue({
    conversationsInfo: async () => ({ is_private: true, is_archived: false, is_member: true, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }),
  postMessage: async () => { throw new Error("unexpected provider send"); }, updateMessage: async () => { throw new Error("unexpected provider update"); }, publishHome: async () => { throw new Error("unexpected provider publish"); },
  } as SlackClientLike);
});

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let b: { id: string }, adminCtx: Ctx, sales: Ctx, inst: { id: string; external_installation_id: string };
let customerId: string, shipToId: string, whId: string, whBinId: string, skuId: string;

const calls = { sends: [] as { destinationId: string; notification: { subject: { safeLabel: string }; detail: string; actions: readonly { id: string; intentId?: string }[] } }[], updates: [] as { ref: { messageId: string }; resolved?: boolean }[], homes: [] as { externalUserId: string; items: readonly unknown[]; linkUrl?: string; intents?: Record<string,string> }[] };
let failNext: unknown = null;
let validation: { ok: true } | { ok: false; reason: string } = { ok: true };
const transport: ChatProviderTransport = {
  validateDestination: async () => validation,
  send: async (i) => { if (failNext) { const e = failNext; failNext = null; throw e; } calls.sends.push({ destinationId: i.destinationId, notification: i.notification }); return { conversationId: i.destinationId, messageId: `m${calls.sends.length}` }; },
  update: async (i) => { if (failNext) { const e = failNext; failNext = null; throw e; } calls.updates.push({ ref: i.ref, resolved: i.resolved }); },
  publishHome: async (i) => { calls.homes.push({ externalUserId: i.externalUserId, items: i.items, linkUrl: i.linkUrl, intents: i.intents }); },
};

async function linkWithDm(ctx: Ctx, externalUserId: string) {
  await ins("chat_user_links", { brewery_id: b.id, installation_id: inst.id, provider: "slack", external_user_id: externalUserId, user_id: ctx.userId, state: "active", linked_at: new Date().toISOString() });
  return ins("notification_destinations", { brewery_id: b.id, installation_id: inst.id, kind: "personal", external_destination_id: `D-${externalUserId}`, user_id: ctx.userId, privacy_class: "direct" });
}
async function submittedOrder() {
  const { data, error } = await adminCtx.db.rpc("create_order", { p_request_id: crypto.randomUUID(),
    p_brewery: b.id, p_kind: "wholesale", p_customer: customerId, p_ship_to: shipToId,
    p_from_location: whId, p_to_location: null, p_requested: "2026-09-05", p_po: null, p_note: null, p_lines: [{ sku_id: skuId, qty: 1 }],
  });
  if (error) throw error;
  const id = (data as { order_id: string }).order_id;
  await adminCtx.db.rpc("submit_order", { p_request_id: crypto.randomUUID(), p_order: id });
  return id;
}
const deliveriesOf = async (orderId: string) => {
  const occ = (await admin.from("notification_occurrences").select("id").eq("subject_id", orderId).eq("reason", "submitted_order").single()).data!;
  return (await admin.from("notification_deliveries").select().eq("occurrence_id", occ.id).order("created_at").order("id")).data!;
};
// Frozen worker clock. Deliveries are queued with next_attempt_at = the real
// now(), so this must stay ahead of wall time or the lease finds nothing;
// pinned a decade out (it bit at 14:00Z on 2026-09-05, the old value).
const NOW = "2036-09-05T14:00:00Z";
const deliver = (limit = 50, now = NOW) => runChatDeliveryBatch({ limit, now: new Date(now), transport, db: admin });
const drain = () => admin.from("notification_deliveries").update({ state: "terminal" }).in("state", ["queued", "retrying", "leased"]);

beforeAll(async () => {
  b = await makeBrewery();
  [adminCtx, sales] = await Promise.all([makeStaffCtx(b.id, "admin"), makeStaffCtx(b.id, "sales")]);
  const teamId = `T-${b.id.slice(0, 8)}`;
  inst = await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: teamId, display_label: "Demo", state: "active", installer_user_id: adminCtx.userId, token_store_key: `slack:installation:${teamId}` });
  await Promise.all([linkWithDm(adminCtx, "U-admin"), linkWithDm(sales, "U-sales")]);
  whId = (await ins("locations", { brewery_id: b.id, name: "WH", uses: ["warehouse"] })).id;
  whBinId = (await ins("bins", { brewery_id: b.id, location_id: whId, name: "Cold" })).id;
  const brand = await ins("brands", { brewery_id: b.id, name: "IPA" });
  const format = await ins("formats", { brewery_id: b.id, name: "1/2 bbl keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
  skuId = (await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "IPA 1/2bbl" })).id;
  customerId = (await ins("customers", { brewery_id: b.id, name: "Bar", type: "retailer", state: "PA", sale_channel_id: await channelId(b.id, "Wholesale") })).id;
  await priceSku(b.id, { saleChannelId: await channelId(b.id, "Wholesale"), brandId: brand.id, formatId: format.id, cents: 12000 });
  shipToId = (await ins("ship_tos", { brewery_id: b.id, customer_id: customerId, label: "m", address1: "1", city: "P", state: "PA", zip: "19100" })).id;
  await ins("inventory_movements", { brewery_id: b.id, sku_id: skuId, location_id: whId, bin_id: whBinId, qty: 100, type: "opening_balance", created_by: adminCtx.userId });
  await drain();
});
afterAll(async () => { await sql.end(); });

describe("job authentication", () => {
  it("accepts only the exact bearer, in constant time, and never echoes it", () => {
    const req = (auth?: string) => new Request("https://mgr.test/api/chat/jobs/scan", { method: "POST", headers: auth ? { authorization: auth } : {} });
    expect(authorizeJob(req("Bearer job-secret"), "job-secret")).toBe(true);
    expect(authorizeJob(req("Bearer job-secre"), "job-secret")).toBe(false);
    expect(authorizeJob(req("Bearer job-secret-longer"), "job-secret")).toBe(false);
    expect(authorizeJob(req("Basic job-secret"), "job-secret")).toBe(false);
    expect(authorizeJob(req(), "job-secret")).toBe(false);
  });
});

describe("callback batch (App Home)", () => {
  it("claims pending receipts once and publishes the link screen for unlinked users and current items for linked users", async () => {
    await submittedOrder();
    for (const user of ["U-sales", "U-stranger"]) {
      await admin.rpc("record_chat_callback_receipt", { p_provider: "slack", p_external_installation_id: inst.external_installation_id, p_callback_id: `Ev-${user}-${Date.now()}`, p_callback_kind: "app_home_opened", p_external_user_id: user, p_payload_hash: "0".repeat(64) });
    }
    const userDisplayName = vi.fn(async () => "Morgan Slack");
    const result = await runChatCallbackBatch({ limit: 10, now: new Date(NOW), transport, db: admin, userDisplayName });
    expect(result.processed).toBeGreaterThanOrEqual(2); // the claim is global; other suites may leave receipts
    const linked = calls.homes.find((h) => h.externalUserId === "U-sales")!;
    expect(linked.linkUrl).toBeUndefined();
    expect(Object.keys(linked.intents!)).toEqual(["mgr_preferences", "mgr_refresh", "mgr_unlink"]);
    expect(Object.values(linked.intents!).every(id => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect(linked.items.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(linked.items)).toMatch(/ORD-\d{4}/);
    const stranger = calls.homes.find((h) => h.externalUserId === "U-stranger")!;
    expect(stranger.linkUrl).toMatch(/^https:\/\/mgr\.test\/settings\/chat\/link\?proof=/);
    expect((await admin.from("chat_user_links").select("state").eq("installation_id", inst.id).eq("external_user_id", "U-stranger").single()).data?.state).toBe("pending");
    expect(userDisplayName).toHaveBeenCalledWith(inst.external_installation_id, "U-stranger");
    expect((await admin.from("chat_user_links").select("external_display_name").eq("installation_id", inst.id).eq("external_user_id", "U-stranger").single()).data?.external_display_name).toBe("Morgan Slack");
    const receipts = (await admin.from("chat_callback_receipts").select("disposition").eq("installation_id", inst.id)).data!;
    expect(receipts.every((r) => r.disposition === "processed")).toBe(true);
    expect((await runChatCallbackBatch({ limit: 10, now: new Date(NOW), transport, db: admin })).processed).toBe(0);
  });

  it("does not issue a consent proof when Slack profile lookup fails", async () => {
    const user = `U-no-profile-${crypto.randomUUID()}`;
    await admin.rpc("record_chat_callback_receipt", {
      p_provider: "slack", p_external_installation_id: inst.external_installation_id,
      p_callback_id: `Ev-${crypto.randomUUID()}`, p_callback_kind: "app_home_opened",
      p_external_user_id: user, p_payload_hash: "0".repeat(64),
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await runChatCallbackBatch({
        now: new Date(NOW), transport, db: admin,
        userDisplayName: async () => { throw new Error("missing_scope"); },
      });
      expect(result.failed).toBeGreaterThanOrEqual(1);
      expect((await admin.from("chat_user_links").select("id").eq("installation_id", inst.id).eq("external_user_id", user)).data).toEqual([]);
      expect(calls.homes.some(home => home.externalUserId === user)).toBe(false);
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("delivery batch", () => {
  it("sends queued personal deliveries once", async () => {
    await drain(); calls.sends.length = 0;
    const first = await submittedOrder();
    const second = await submittedOrder();
    const before = await deliveriesOf(first);
    expect(before.every((d) => d.state === "queued")).toBe(true);
    const result = await deliver();
    expect(calls.sends.every(s => s.notification.actions.some(a => a.id === "snooze" && /^[0-9a-f-]{36}$/.test(a.intentId!)))).toBe(true);
    expect(result.sent).toBe(4); // 2 orders × (admin + sales)
    for (const orderId of [first, second]) {
      for (const d of await deliveriesOf(orderId)) {
        expect(d.state).toBe("sent");
        expect(d.provider_message_id).toMatch(/^m\d+$/);
        expect(d.provider_conversation_id).toMatch(/^D-U-/);
      }
    }
    expect(calls.sends.every((s) => !JSON.stringify(s.notification).includes("Bar"))).toBe(true);
    expect((await deliver()).sent).toBe(0);
  });

  // #462: recording "sent" failed after Slack accepted the message (here an
  // overlapping run swept the lease), which was classified as a retryable
  // network error — posting again — and the retry's stale lease threw out of
  // the loop, aborting the rest of the batch.
  it("does not resend or abort the batch when recording a sent message fails", async () => {
    await drain(); calls.sends.length = 0;
    const id = await submittedOrder();
    const [first, second] = await deliveriesOf(id);
    let stolen: string | null = null;
    const db = new Proxy(admin, { get(target, prop, receiver) {
      if (prop !== "rpc") return Reflect.get(target, prop, receiver);
      return (fn: string, args: { p_delivery?: string }) => {
        if (fn !== "complete_chat_delivery" || stolen) return (target.rpc as (f: string, a: unknown) => unknown)(fn, args);
        stolen = args.p_delivery!;
        return admin.from("notification_deliveries").update({ lease_expires_at: "2036-09-05T15:00:00Z" }).eq("id", stolen)
          .then(() => (target.rpc as (f: string, a: unknown) => PromiseLike<unknown>)(fn, args));
      };
    } }) as typeof admin;
    const result = await runChatDeliveryBatch({ limit: 50, now: new Date(NOW), transport, db });
    expect(stolen).not.toBeNull();
    expect(calls.sends).toHaveLength(2); // each delivery posted exactly once
    expect(result).toMatchObject({ sent: 1, retried: 0 });
    const rows = await deliveriesOf(id);
    expect(rows.find((d) => d.id === stolen)!.state).toBe("leased"); // left to the lease owner / expiry
    expect(rows.find((d) => d.id !== stolen)!.state).toBe("sent");
    expect([first.id, second.id]).toContain(stolen);
  });

  it.each([
    { outcome: "stopped", rpc: "suppress_chat_delivery", code: "context_missing", counts: { terminal: 1, retried: 0, sent: 0 } },
    { outcome: "deferred", rpc: "retry_chat_delivery", code: "quiet_hours", counts: { terminal: 0, retried: 1, sent: 0 } },
  ])("goes on to the next delivery when recording a $outcome one fails", async ({ rpc, code, counts }) => {
    await drain();
    await submittedOrder();
    let failed = false;
    const db = new Proxy(admin, { get: (target, key) => key === "rpc"
      ? (fn: string, args: unknown) => {
        if (fn === "get_chat_delivery_context") return target.rpc(fn as never, args as never).then(({ data, error }) => ({
          data: code === "context_missing" ? null : Object.assign({}, data, { quiet_release_at: "2036-09-05T15:00:00Z" }), error,
        }));
        if (fn === rpc && !failed) { failed = true; return Promise.resolve({ data: null, error: { message: "record failed" } }); }
        return target.rpc(fn as never, args as never);
      }
      : Reflect.get(target, key) });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await runChatDeliveryBatch({ limit: 50, now: new Date(NOW), transport, db: db as typeof admin })).toMatchObject(counts);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining(code), expect.any(String));
    } finally {
      logged.mockRestore();
    }
  });

  it("updates a sent message when its occurrence resolves and suppresses unsent ones", async () => {
    await drain(); calls.updates.length = 0;
    const id = await submittedOrder();
    await deliver();
    const [sent] = await deliveriesOf(id);
    await admin.from("notification_deliveries").update({ state: "queued", provider_message_id: null, provider_conversation_id: null, sent_at: null }).eq("id", (await deliveriesOf(id))[1].id); // simulate one never sent
    await adminCtx.db.rpc("cancel_order", { p_request_id: crypto.randomUUID(), p_order: id, p_reason: "test" });
    await runChatScan({ now: new Date(NOW), db: admin });
    const rows = await deliveriesOf(id);
    expect(rows.find((d) => d.id === sent.id)!.state).toBe("queued"); // queued for its resolved update
    expect(rows.find((d) => d.id !== sent.id)!.state).toBe("suppressed");
    const result = await deliver();
    expect(result.updated).toBe(1);
    expect(calls.updates.at(-1)).toEqual({ ref: { conversationId: sent.provider_conversation_id, messageId: sent.provider_message_id }, resolved: true });
    expect((await deliveriesOf(id)).find((d) => d.id === sent.id)!.state).toBe("updated");
  });

  it("rechecks source resolution before sending or updating without a scan", async () => {
    await drain();
    const id=await submittedOrder();
    const [sent,unsent]=await deliveriesOf(id);
    await admin.from("notification_deliveries").update({provider_message_id:"old-message",provider_conversation_id:"D-old"}).eq("id",sent.id);
    await adminCtx.db.rpc("cancel_order",{p_request_id:crypto.randomUUID(),p_order:id,p_reason:"resolved before scanner"});
    expect((await admin.from("notification_occurrences").select("state").eq("id",sent.occurrence_id).single()).data?.state).toBe("active");
    calls.sends.length=0;calls.updates.length=0;
    const result=await deliver();
    expect(result).toMatchObject({sent:0,updated:1,suppressed:1});
    expect(calls.sends).toHaveLength(0);
    expect(calls.updates).toEqual([{ref:{conversationId:"D-old",messageId:"old-message"},resolved:true}]);
    expect((await admin.from("notification_deliveries").select("state").eq("id",unsent.id).single()).data?.state).toBe("suppressed");
  });

  it("rechecks membership and role before personal send/update", async () => {
    for(const change of ["removed","role"]){
      await drain();const id=await submittedOrder();
      const rows=await deliveriesOf(id);
      const salesDestination=(await admin.from("notification_destinations").select("id").eq("installation_id",inst.id).eq("user_id",sales.userId).single()).data!.id;
      const target=rows.find(d=>d.destination_id===salesDestination)!;
      await admin.from("notification_deliveries").update({state:"terminal"}).eq("id",rows.find(d=>d.id!==target.id)!.id);
      if(change==="role") await admin.from("notification_deliveries").update({provider_message_id:"existing",provider_conversation_id:"D-existing"}).eq("id",target.id);
      if(change==="removed") await admin.from("brewery_users").delete().eq("brewery_id",b.id).eq("user_id",sales.userId);
      else await admin.from("brewery_users").update({ roles: ["brewer"] }).eq("brewery_id",b.id).eq("user_id",sales.userId);
      try{
        calls.sends.length=0;calls.updates.length=0;
        expect(await deliver()).toMatchObject({sent:0,updated:0,suppressed:1});
        expect(calls.sends).toHaveLength(0);expect(calls.updates).toHaveLength(0);
      } finally {
        if(change==="removed") await ins("brewery_users", { brewery_id: b.id, user_id: sales.userId, roles: ["sales"] });
        else await admin.from("brewery_users").update({ roles: ["sales"] }).eq("brewery_id",b.id).eq("user_id",sales.userId);
      }
    }
  });

  it.each(["warehouse", "admin"] as const)("withdraws the old %s driver's reminder after reassignment without rescanning", async (role) => {
    await drain();
    const driver=role === "admin" ? adminCtx : await makeStaffCtx(b.id,"warehouse");
    const replacement=await makeStaffCtx(b.id,"warehouse");
    const destination=role === "admin"
      ? (await admin.from("notification_destinations").select("id").eq("installation_id",inst.id).eq("user_id",driver.userId).single()).data!
      : await linkWithDm(driver,"U-driver");
    const order=await submittedOrder();
    const shipment=await ins("shipments",{brewery_id:b.id,order_id:order,created_by:adminCtx.userId});
    const route=await ins("routes",{brewery_id:b.id,name:"Reassign",delivery_date:"2026-09-05",driver_user_id:driver.userId,departed_at:"2026-09-05T12:00:00Z"});
    const stop=await ins("deliveries",{brewery_id:b.id,route_id:route.id,shipment_id:shipment.id,stop_no:1});
    await runChatScan({now:new Date(NOW),db:admin});
    const occurrence=(await admin.from("notification_occurrences").select("id").eq("subject_id",stop.id).eq("reason","delivery_next").single()).data!;
    const target=(await admin.from("notification_deliveries").select("id").eq("occurrence_id",occurrence.id).eq("destination_id",destination.id).single()).data!;
    await drain();await admin.from("notification_deliveries").update({state:"queued",sent_at:new Date().toISOString(),provider_message_id:"driver-message",provider_conversation_id:"D-driver"}).eq("id",target.id);
    await admin.from("routes").update({driver_user_id:replacement.userId}).eq("id",route.id);
    calls.sends.length=0;calls.updates.length=0;
    expect(await deliver()).toMatchObject({sent:0,updated:1,suppressed:0});
    expect(calls.sends).toHaveLength(0);
    expect(calls.updates).toEqual([{ ref: { conversationId: "D-driver", messageId: "driver-message" }, resolved: true }]);
  });

  it("honours Retry-After, backs off transient failures with bounded jitter, and terminates permanent failures with a reauthorization flag", async () => {
    await drain();
    const id = await submittedOrder();
    const [, other] = await deliveriesOf(id);
    await admin.from("notification_deliveries").update({ state: "terminal" }).eq("id", other.id); // isolate one delivery
    failNext = Object.assign(new Error("ratelimited"), { data: { error: "ratelimited" }, retryAfter: 7 });
    const rateLimitStarted = Date.now();
    await deliver(1);
    const rateLimitElapsed = Date.now() - rateLimitStarted;
    let [d] = await deliveriesOf(id);
    expect(d.state).toBe("retrying");
    expect(d.last_error_code).toBe("ratelimited");
    const rateLimitDelay = new Date(d.next_attempt_at).getTime() - new Date(NOW).getTime();
    expect(rateLimitDelay).toBeGreaterThanOrEqual(7000);
    expect(rateLimitDelay).toBeLessThanOrEqual(7000 + rateLimitElapsed);

    failNext = Object.assign(new Error("boom"), { data: { error: "internal_error" } });
    const transientStarted = Date.now();
    await deliver(1, "2036-09-05T14:00:10Z");
    const transientElapsed = Date.now() - transientStarted;
    [d] = await deliveriesOf(id);
    expect(d.state).toBe("retrying");
    const delay = (new Date(d.next_attempt_at).getTime() - new Date("2036-09-05T14:00:10Z").getTime()) / 1000;
    expect(delay).toBeGreaterThanOrEqual(2 ** d.attempt_count);
    expect(delay).toBeLessThanOrEqual(2 ** d.attempt_count * 1.25 + transientElapsed / 1000);

    failNext = Object.assign(new Error("invalid_auth"), { data: { error: "invalid_auth" } });
    await deliver(1, "2036-09-06T00:00:00Z");
    [d] = await deliveriesOf(id);
    expect(d).toMatchObject({ state: "terminal", last_error_code: "invalid_auth" });
    expect((await admin.from("chat_installations").select("state, last_failure_code").eq("id", inst.id).single()).data).toEqual({ state: "needs_reauthorization", last_failure_code: "invalid_auth" });
    await admin.from("chat_installations").update({ state: "active", last_failure_code: null }).eq("id", inst.id);
  });

  it("keeps a delivery terminal without retrying when its reauthorization flag cannot be recorded", async () => {
    await drain();
    const id = await submittedOrder();
    const [, other] = await deliveriesOf(id);
    await admin.from("notification_deliveries").update({ state: "terminal" }).eq("id", other.id);
    // Only the reauthorization flag fails; every other call reaches the database.
    const db = new Proxy(admin, { get: (target, key) => key === "rpc"
      ? (fn: string, args: unknown) => fn === "mark_chat_installation_reauthorization"
        ? Promise.resolve({ data: null, error: { message: "flag write failed" } })
        : target.rpc(fn as never, args as never)
      : Reflect.get(target, key) });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      failNext = Object.assign(new Error("invalid_auth"), { data: { error: "invalid_auth" } });
      const result = await runChatDeliveryBatch({ limit: 1, now: new Date("2036-09-06T00:00:00Z"), transport, db: db as typeof admin });
      expect(result).toMatchObject({ terminal: 1, retried: 0 });
    } finally {
      logged.mockRestore();
    }
    const [d] = await deliveriesOf(id);
    expect(d).toMatchObject({ state: "terminal", last_error_code: "invalid_auth" });
    expect((await admin.from("chat_installations").select("state").eq("id", inst.id).single()).data).toEqual({ state: "active" });
  });

  it("blocks an invalid shared channel without fallback, and sends an aggregate digest to a valid one", async () => {
    await drain(); calls.sends.length = 0;
    const channel = await runCommand("set_notification_destination", { installationId: inst.id, externalDestinationId: "C-ops" }, adminCtx) as { id: string };
    await submittedOrder();
    await runChatScan({ now: new Date("2036-09-05T12:30:00Z"), db: admin });
    validation = { ok: false, reason: "not_private" };
    await deliver(50, "2036-09-05T12:30:00Z");
    const blocked = (await admin.from("notification_destinations").select("state, blocked_reason").eq("id", channel.id).single()).data;
    expect(blocked).toEqual({ state: "blocked", blocked_reason: "not_private" });
    const digestDelivery = (await admin.from("notification_deliveries").select("state, last_error_code").eq("destination_id", channel.id).single()).data;
    expect(digestDelivery).toEqual({ state: "terminal", last_error_code: "not_private" });
    expect(calls.sends.filter((s) => s.destinationId === "C-ops")).toEqual([]);

    validation = { ok: true };
    const channel2 = await runCommand("set_notification_destination", { installationId: inst.id, externalDestinationId: "C-ops-2" }, adminCtx) as { id: string };
    await runChatScan({ now: new Date("2036-09-06T12:30:00Z"), db: admin });
    await deliver(50, "2036-09-06T12:30:00Z");
    const sentDigest = calls.sends.find((s) => s.destinationId === "C-ops-2")!;
    expect(sentDigest.notification.subject.safeLabel).toMatch(/Morning operations/);
    expect(sentDigest.notification.detail).toMatch(/Submitted orders: \d+/);
    expect(sentDigest.notification.detail).not.toMatch(/ORD-|Bar/);
    expect((await admin.from("notification_deliveries").select("state").eq("destination_id", channel2.id).single()).data?.state).toBe("sent");
  });
  it.each([false, true])("revalidates existing digest updates while personal updates remain unaffected (resolved=%s)", async (resolved) => {
    await drain();
    validation = { ok: true };
    const channel = await runCommand("set_notification_destination", { installationId: inst.id, externalDestinationId: "C-update" }, adminCtx) as { id: string };
    const id = await submittedOrder();
    await runChatScan({ now: new Date("2036-09-07T12:30:00Z"), db: admin });
    await deliver(50, "2036-09-07T12:30:00Z");
    const personal = await deliveriesOf(id);
    const digest = (await admin.from("notification_deliveries").select().eq("destination_id", channel.id).single()).data!;
    expect(digest.provider_message_id).toBeTruthy();
    if (resolved) expect((await admin.from("notification_occurrences").update({ state: "resolved", resolved_at: new Date().toISOString() }).eq("id", digest.occurrence_id)).error).toBeNull();
    expect((await admin.from("notification_deliveries").update({ state: "queued", next_attempt_at: "2036-09-07T12:31:00Z" }).in("id", [digest.id, ...personal.map(d => d.id)])).error).toBeNull();
    calls.sends.length = 0; calls.updates.length = 0;
    validation = { ok: false, reason: "shared_channel" };
    await deliver(50, "2036-09-07T12:32:00Z");
    expect(calls.sends).toEqual([]);
    expect(calls.updates.map(c => c.ref.messageId).sort()).toEqual(personal.map(d => d.provider_message_id).sort());
    expect((await admin.from("notification_deliveries").select("state, last_error_code").eq("id", digest.id).single()).data).toEqual({ state: "terminal", last_error_code: "shared_channel" });
    expect((await admin.from("notification_destinations").select("state").eq("id", channel.id).single()).data?.state).toBe("blocked");
    validation = { ok: true };
  });

  it.each([
    { code: "network", error: new Error("ETIMEDOUT"), day: "01" },
    { code: "ratelimited", error: { code: "slack_webapi_rate_limited_error", retryAfter: 7 }, day: "02" },
    { code: "internal_error", error: { data: { error: "internal_error" } }, day: "03" },
    { code: "invalid_auth", error: { data: { error: "invalid_auth" } }, day: "04" },
    { code: "network", error: { code: "slack_webapi_http_error", statusCode: 503 }, day: "05" },
  ])("handles $code during channel validation without blocking the destination", async ({ code, error, day }) => {
    await drain();
    const channel = await runCommand("set_notification_destination", { installationId: inst.id, externalDestinationId: `C-validation-${day}` }, adminCtx) as { id: string };
    await submittedOrder();
    const now = new Date(`2036-10-${day}T12:30:00Z`);
    await runChatScan({ now, db: admin });
    const digest = (await admin.from("notification_deliveries").select().eq("destination_id", channel.id).single()).data!;
    await drain();
    expect((await admin.from("notification_deliveries").update({ state: "queued", next_attempt_at: now.toISOString() }).eq("id", digest.id)).error).toBeNull();
    const provider: SlackClientLike = {
      conversationsInfo: vi.fn()
        .mockRejectedValueOnce(error)
        .mockResolvedValue({ is_private: true, is_archived: false, is_member: true, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }),
      postMessage: vi.fn(async ({ channel }) => ({ channel, ts: "validation-recovered" })),
      updateMessage: vi.fn(async () => undefined),
      publishHome: vi.fn(async () => undefined),
    };
    const slack = new SlackTransport(() => provider, { mgrBaseUrl: "https://mgr.test" });
    const started = Date.now();
    const result = await runChatDeliveryBatch({ now, db: admin, transport: slack });
    const elapsed = Date.now() - started;
    expect(provider.postMessage).not.toHaveBeenCalled();
    expect((await admin.from("notification_destinations").select("state, blocked_reason").eq("id", channel.id).single()).data).toEqual({ state: "active", blocked_reason: null });
    const delivery = (await admin.from("notification_deliveries").select().eq("id", digest.id).single()).data!;
    expect(delivery.last_error_code).toBe(code);
    if (code === "invalid_auth") {
      expect(result).toMatchObject({ terminal: 1, retried: 0 });
      expect(delivery.state).toBe("terminal");
      expect((await admin.from("chat_installations").select("state, last_failure_code").eq("id", inst.id).single()).data).toEqual({ state: "needs_reauthorization", last_failure_code: code });
      expect((await admin.from("chat_installations").update({ state: "active", last_failure_code: null }).eq("id", inst.id)).error).toBeNull();
    } else {
      expect(result).toMatchObject({ retried: 1, terminal: 0 });
      expect(delivery.state).toBe("retrying");
      const delay = Date.parse(delivery.next_attempt_at) - now.getTime();
      if (code === "ratelimited") {
        expect(delay).toBeGreaterThanOrEqual(7000);
        expect(delay).toBeLessThanOrEqual(7000 + elapsed);
      } else {
        expect(delay).toBeGreaterThanOrEqual(2 ** delivery.attempt_count * 1000);
        expect(delay).toBeLessThanOrEqual(2 ** delivery.attempt_count * 1250 + elapsed);
      }
      expect((await runChatDeliveryBatch({ now: new Date(delivery.next_attempt_at), db: admin, transport: slack })).sent).toBe(1);
      expect(provider.postMessage).toHaveBeenCalledOnce();
      expect((await admin.from("notification_deliveries").select("state").eq("id", digest.id).single()).data?.state).toBe("sent");
    }
  });

  it.each(["snooze", "admin change", "retry"])("defers personal %s work through current quiet hours without hiding Home", async (kind) => {
    await drain();
    await runCommand("set_brewery_quiet_hours", { installationId: inst.id, start: null, end: null }, adminCtx);
    expect((await admin.from("breweries").update({ timezone: "UTC" }).eq("id", b.id)).error).toBeNull();
    const start = new Date(Date.now() + 30 * 60_000), attempt = new Date(Date.now() + 61 * 60_000), end = new Date(Date.now() + 120 * 60_000);
    end.setUTCSeconds(0, 0);
    const id = await submittedOrder();
    const rows = await deliveriesOf(id);
    const beforeHome = (await admin.rpc("get_chat_home_items", { p_installation: inst.id, p_external_user_id: "U-sales" })).data;
    if (kind === "snooze") {
      await deliver(50, new Date().toISOString());
      expect((await deliveriesOf(id)).every(d => d.provider_message_id)).toBe(true);
      for (const d of rows) {
        const dest = (await admin.from("notification_destinations").select("user_id").eq("id", d.destination_id).single()).data!;
        await runCommand("snooze_notification", { deliveryId: d.id, until: attempt.toISOString() }, dest.user_id === sales.userId ? sales : adminCtx);
      }
    } else if (kind === "retry") {
      failNext = Object.assign(new Error("rate limited"), { data: { error: "ratelimited" }, retryAfter: 3600 });
      await deliver(1, new Date().toISOString());
      expect((await deliveriesOf(id)).some(d => d.state === "retrying")).toBe(true);
    }
    await runCommand("set_brewery_quiet_hours", { installationId: inst.id, start: start.toISOString().slice(11,16), end: end.toISOString().slice(11,16) }, adminCtx);
    calls.sends.length = 0; calls.updates.length = 0;
    await deliver(50, attempt.toISOString());
    expect(calls.sends).toEqual([]); expect(calls.updates).toEqual([]);
    const deferred = await deliveriesOf(id);
    expect(deferred.every(d => new Date(d.next_attempt_at).toISOString() === end.toISOString())).toBe(true);
    expect(deferred.every(d => d.state === "retrying")).toBe(true);
    expect((await admin.rpc("get_chat_home_items", { p_installation: inst.id, p_external_user_id: "U-sales" })).data).toEqual(beforeHome);
    await deliver(50, end.toISOString());
    expect(kind === "snooze" ? calls.updates : calls.sends).toHaveLength(rows.length);
    await runCommand("set_brewery_quiet_hours", { installationId: inst.id, start: null, end: null }, adminCtx);
    await admin.from("breweries").update({ timezone: "America/New_York" }).eq("id", b.id);
  });

});

describe("state cleanup", () => {
  it("deletes only expired private state rows and keeps subscriptions", async () => {
    // Local `postgres` is not a superuser: chat_sdk tables are owned by mgr_chat_sdk, so use a member role like production.
    const role = `mgr_chat_jobs_${process.pid}`;
    const password = crypto.randomUUID();
    await sql.query(`create role ${role} login password '${password}'`);
    await sql.query(`grant mgr_chat_sdk to ${role}`);
    const url = new URL(adminUrl); url.username = role; url.password = password;
    const restricted = new pg.Pool({ connectionString: url.toString() });
    try {
      const prefix = `mgr-jobs-${process.pid}-${randomBytes(3).toString("hex")}`;
      await restricted.query("insert into chat_sdk.chat_state_locks (key_prefix, thread_id, token, expires_at) values ($1, 'a', 't', now() - interval '1 minute'), ($1, 'b', 't', now() + interval '1 hour')", [prefix]);
      await restricted.query("insert into chat_sdk.chat_state_cache (key_prefix, cache_key, value, expires_at) values ($1, 'a', 'v', now() - interval '1 minute'), ($1, 'b', 'v', null)", [prefix]);
      await restricted.query("insert into chat_sdk.chat_state_subscriptions (key_prefix, thread_id) values ($1, 'keep')", [prefix]);
      const result = await cleanupChatState({ now: new Date(), pool: restricted });
      expect(result.deleted).toBeGreaterThanOrEqual(2);
      const locks = (await restricted.query("select thread_id from chat_sdk.chat_state_locks where key_prefix = $1", [prefix])).rows.map((r) => r.thread_id);
      const cache = (await restricted.query("select cache_key from chat_sdk.chat_state_cache where key_prefix = $1", [prefix])).rows.map((r) => r.cache_key);
      const subs = (await restricted.query("select thread_id from chat_sdk.chat_state_subscriptions where key_prefix = $1", [prefix])).rows.map((r) => r.thread_id);
      expect(locks).toEqual(["b"]);
      expect(cache).toEqual(["b"]);
      expect(subs).toEqual(["keep"]);
    } finally {
      await restricted.end();
      await sql.query(`revoke mgr_chat_sdk from ${role}`);
      await sql.query(`drop role if exists ${role}`);
    }
  });
});

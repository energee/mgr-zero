import { rawDatabase } from "./raw-database";
import { assert } from "vitest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { DB, admin, ins, makeBrewery, makeStaffCtx, seedCustomer, seedLocation } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";
import * as slackAdapterModule from "@/lib/chat/slack-adapter";
import type { SlackClientLike } from "@/lib/chat/slack-transport";
import { issueChatLinkProof } from "@/lib/chat/linking";
import type { ChatLinkIntent } from "@/lib/commands/chat";


let ctx: Awaited<ReturnType<typeof makeStaffCtx>>, installation: string, delivery: string, occurrence: string, orderId: string;
const externalUser = "U-ACTIONS";
type Functions = import("@/lib/supabase/database").Database["public"]["Functions"];
async function rpc<Name extends keyof Functions>(name: Name, args: Functions[Name]["Args"]) {
  const r = await admin.rpc(name, args); if (r.error) throw r.error; return r.data;
}
async function intent(action: string, deliveryId: string | null = null) {
  return rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: externalUser, p_action: action, p_delivery: deliveryId });
}
async function receipt(token: string, action: string, user = externalUser, callback = crypto.randomUUID()) {
  return rpc("record_chat_callback_receipt", { p_provider: "slack", p_external_installation_id: installation,
    p_callback_id: callback, p_callback_kind: action, p_external_user_id: user, p_payload_hash: token });
}
beforeAll(async () => {
  const b = await makeBrewery(); ctx = await makeStaffCtx(b.id);
  installation = crypto.randomUUID();
  await ins("chat_installations", { id: installation, brewery_id: b.id, provider: "slack", external_installation_id: installation,
    display_label: "Test", state: "active", installer_user_id: ctx.userId, token_store_key: installation });
  await ins("chat_user_links", { brewery_id: b.id, installation_id: installation, provider: "slack", external_user_id: externalUser, user_id: ctx.userId, state: "active", linked_at: new Date().toISOString() });
  const destination = await ins("notification_destinations", { brewery_id: b.id, installation_id: installation, kind: "personal", external_destination_id: externalUser, user_id: ctx.userId, privacy_class: "direct" });
  const customer=await seedCustomer(b.id); const location=await seedLocation(b.id);
  orderId=(await ins("orders",{brewery_id:b.id,kind:"wholesale",status:"submitted",customer_id:customer.customerId,ship_to_id:customer.shipToId,
    sale_channel_id:customer.saleChannelId,from_location_id:location.id,created_by:ctx.userId})).id;
  await rpc("record_submitted_order_occurrence",{p_order:orderId});
  occurrence=(await admin.from("notification_occurrences").select("id").eq("subject_id",orderId).single()).data!.id;
  delivery=(await admin.from("notification_deliveries").select("id").eq("occurrence_id",occurrence).eq("destination_id",destination.id).single()).data!.id;

});
describe("chat integration state", () => {
  it("registers snooze and preserves request identity, due state, and monotonic extension", async () => {
    const requestId = crypto.randomUUID();
    const until = new Date(Date.now() + 3600000).toISOString();
    const input = { deliveryId: delivery, until };
    const dueBefore=await runCommand("get_today",{},ctx);
    const first = await runCommand("snooze_notification", input, ctx, { requestId, correlationId: requestId });
    expect(await runCommand("snooze_notification", input, ctx, { requestId, correlationId: requestId })).toEqual(first);
    await expect(runCommand("snooze_notification", { ...input, until: new Date(Date.now() + 7200000).toISOString() }, ctx, { requestId, correlationId: requestId })).rejects.toMatchObject({ code: "conflict" });
    await runCommand("snooze_notification", { ...input, until: new Date(Date.now() + 60000).toISOString() }, ctx);
    const d = (await admin.from("notification_deliveries").select().eq("id", delivery).single()).data!;
    expect(new Date(d.next_attempt_at).getTime()).toBe(new Date(until).getTime());
    expect((await admin.from("notification_occurrences").select("state").eq("id", occurrence).single()).data?.state).toBe("active");
    expect(await runCommand("get_today",{},ctx)).toEqual(dueBefore);
  });
  it("supports all reasons, quiet validation, preference replay and App Home independence", async () => {
    for (const reason of ["submitted_order","pick_due","restock_due","delivery_next","fermentation_reading_overdue","invoice_question","operations_digest"]) {
      expect(await runCommand("set_notification_preference", {reason,enabled:true}, ctx)).toEqual({ok:true});
    }
    const requestId = crypto.randomUUID();
    const input = { reason: "restock_due", enabled: false };
    expect(await runCommand("set_notification_preference", input, ctx, { requestId, correlationId: requestId })).toEqual({ ok: true });
    expect(await runCommand("set_notification_preference", input, ctx, { requestId, correlationId: requestId })).toEqual({ ok: true });
    await expect(runCommand("set_notification_preference", { ...input, enabled: true }, ctx, { requestId, correlationId: requestId })).rejects.toMatchObject({ code: "conflict" });
    await expect(runCommand("set_personal_quiet_hours", { start: "25:00", end: "08:00" }, ctx)).rejects.toThrow();
    await expect(runCommand("set_personal_quiet_hours", { start: "22:00", end: "08:00", timezone: "Imaginary/Zone" }, ctx)).rejects.toThrow();
    await runCommand("set_personal_quiet_hours", { start: "22:00", end: "08:00", timezone: "America/New_York" }, ctx);
    await runCommand("set_notification_preference", { reason: "submitted_order", enabled: false }, ctx);
    const home = await rpc("get_chat_home_items", { p_installation: installation, p_external_user_id: externalUser });
    assert(home !== null);
    expect(home.map((i: {id:string}) => i.id)).toContain(occurrence);
  });
  it.each([
    { label: "clearing uses the installation zone, not the supplied personal or brewery zone", personal: false, timezone: "UTC", installationZone: "Etc/GMT-12", breweryZone: "UTC", delayed: false },
    { label: "clearing falls back to the brewery zone when the installation zone is null", personal: false, timezone: "UTC", installationZone: null, breweryZone: "Etc/GMT-12", delayed: false },
    { label: "a personal window without a zone uses the brewery, not the installation zone", personal: true, timezone: null, installationZone: "Etc/GMT-12", breweryZone: "UTC", delayed: true },
    { label: "a personal window uses its explicitly selected zone", personal: true, timezone: "UTC", installationZone: "Etc/GMT-12", breweryZone: "Etc/GMT-12", delayed: true },
    { label: "clearing still delays through the installation window despite an outside personal zone", personal: false, timezone: "Etc/GMT-12", installationZone: "UTC", breweryZone: "Etc/GMT-12", delayed: true },
  ].flatMap(test => ["queued", "retrying"].map(state => ({ ...test, state }))))("$label ($state)", async ({ personal, timezone, installationZone, breweryZone, delayed, state }) => {
    const connection = new Client({ connectionString: DB });
    await connection.connect();
    try {
      // One transaction freezes now() for the RPC and expected times. Its UTC
      // window contains now; UTC+12 is outside it, even across midnight.
      await connection.query("begin");
      const { rows: [clock] } = await connection.query<{ start: string; end: string; now: Date; release: Date; floor: Date }>(`
        select ((now() at time zone 'UTC') - interval '1 hour')::time as start,
          ((now() at time zone 'UTC') + interval '1 hour')::time as "end",
          now() as now, now() + interval '1 hour' as release, now() + interval '2 days' as floor`);
      await connection.query("update public.breweries set timezone=$1 where id=$2", [breweryZone, ctx.breweryId]);
      await connection.query(`update public.chat_installations
        set quiet_hours_start=$1, quiet_hours_end=$2, quiet_hours_timezone=$3 where id=$4`,
      [clock.start, clock.end, installationZone, installation]);
      await connection.query(`update public.notification_deliveries
        set state=$1, next_attempt_at=now()-interval '1 hour', lease_expires_at=null where id=$2`, [state, delivery]);
      await connection.query("select set_config('request.jwt.claim.sub',$1,true)", [ctx.userId]);
      await connection.query("set local role authenticated");
      const requestId = crypto.randomUUID();
      const args = [ctx.breweryId, personal ? clock.start : null, personal ? clock.end : null, timezone, requestId];
      const save = "select public.set_personal_quiet_hours($1,$2,$3,$4,$5)";
      await connection.query(save, args);
      await connection.query("reset role");
      const saved = await connection.query("select state, next_attempt_at from public.notification_deliveries where id=$1", [delivery]);
      expect(saved.rows[0].state).toBe(state);
      expect(saved.rows[0].next_attempt_at.toISOString()).toBe((delayed ? clock.release : clock.now).toISOString());
      const preferences = await connection.query(`select quiet_hours_start, quiet_hours_end, quiet_hours_timezone, use_brewery_timezone
        from public.notification_preferences where brewery_id=$1 and user_id=$2 order by reason`, [ctx.breweryId, ctx.userId]);
      expect(preferences.rows).toHaveLength(7);
      for (const preference of preferences.rows) {
        expect(preference).toEqual({
          quiet_hours_start: personal ? clock.start : null,
          quiet_hours_end: personal ? clock.end : null,
          quiet_hours_timezone: timezone,
          use_brewery_timezone: timezone === null,
        });
      }

      // Neither a fresh save nor replay may shorten a retry/snooze floor.
      // Replaying the old request must also leave a newer timezone choice alone.
      await connection.query("update public.notification_deliveries set next_attempt_at=$1 where id=$2", [clock.floor, delivery]);
      await connection.query("set local role authenticated");
      await connection.query(save, [ctx.breweryId, null, null, "Etc/GMT+12", crypto.randomUUID()]);
      await connection.query(save, args);
      await connection.query("reset role");
      const later = await connection.query("select state, next_attempt_at from public.notification_deliveries where id=$1", [delivery]);
      expect(later.rows[0].state).toBe(state);
      expect(later.rows[0].next_attempt_at.toISOString()).toBe(clock.floor.toISOString());
      const latest = await connection.query(`select quiet_hours_start, quiet_hours_end, quiet_hours_timezone
        from public.notification_preferences where brewery_id=$1 and user_id=$2`, [ctx.breweryId, ctx.userId]);
      for (const preference of latest.rows) {
        expect(preference).toEqual({ quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "Etc/GMT+12" });
      }
    } finally {
      try { await connection.query("rollback"); } finally { await connection.end(); }
    }
  });
  it("issues opaque ten-minute actor-bound one-time intents and replays the recorded result", async () => {
    const token = await intent("mgr_mute_reason", delivery);
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    const row = (await admin.from("chat_action_intents").select().eq("id", token).single()).data!;
    expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBe(600000);
    const r = await receipt(token, "mgr_mute_reason");
    assert(r !== null);
    const args = { p_receipt: r.receipt_id, p_intent: token, p_action: "mgr_mute_reason", p_input: {} };
    const first = await rpc("consume_chat_action_intent", args);
    expect(first.disposition).toBe("processed");
    expect(await rpc("consume_chat_action_intent", args)).toEqual(first);
    const second = await receipt(token, "mgr_mute_reason");
    assert(second !== null);
    expect((await rpc("consume_chat_action_intent", { ...args, p_receipt: second.receipt_id })).disposition).toBe("ignored");
  });
  it("rejects snooze after the source resolves before the scanner runs", async () => {
    const token=await intent("mgr_snooze",delivery);
    const before=(await admin.from("notification_deliveries").select("next_attempt_at").eq("id",delivery).single()).data!;
    await admin.from("orders").update({status:"cancelled"}).eq("id",orderId);
    expect((await admin.from("notification_occurrences").select("state").eq("id",occurrence).single()).data?.state).toBe("active");
    const r=await receipt(token,"mgr_snooze");
    assert(r !== null);
    expect((await rpc("consume_chat_action_intent",{p_receipt:r.receipt_id,p_intent:token,p_action:"mgr_snooze",p_input:{}})).disposition).toBe("ignored");
    await expect(runCommand("snooze_notification",{deliveryId:delivery,until:new Date(Date.now()+7200000).toISOString()},ctx)).rejects.toMatchObject({status:403});
    expect((await admin.from("notification_deliveries").select("next_attempt_at").eq("id",delivery).single()).data).toEqual(before);
  });
  it("cannot reuse a personal intent in another installation or brewery", async () => {
    const token = await intent("mgr_refresh");
    const b = await makeBrewery(); const other = await makeStaffCtx(b.id);
    const otherInstall = await ins("chat_installations", { brewery_id:b.id,provider:"slack",external_installation_id:b.id,display_label:"Other",state:"active",installer_user_id:other.userId,token_store_key:b.id });
    await ins("chat_user_links", {brewery_id:b.id,installation_id:otherInstall.id,provider:"slack",external_user_id:externalUser,user_id:other.userId,state:"active",linked_at:new Date().toISOString()});
    const r=await rpc("record_chat_callback_receipt",{p_provider:"slack",p_external_installation_id:b.id,p_callback_id:crypto.randomUUID(),p_callback_kind:"mgr_refresh",p_external_user_id:externalUser,p_payload_hash:token});
    assert(r !== null);
    expect((await rpc("consume_chat_action_intent",{p_receipt:r.receipt_id,p_intent:token,p_action:"mgr_refresh",p_input:{}})).disposition).toBe("ignored");
    expect((await admin.from("chat_action_intents").select("consumed_at").eq("id",token).single()).data?.consumed_at).toBeNull();
  });
  it("binds unlink to selected brewery and rejects request reuse after switching breweries", async () => {
    const b=await makeBrewery();
    await ins("brewery_users",{brewery_id:b.id,user_id:ctx.userId,roles:["admin"]});
    const installationB=await ins("chat_installations",{brewery_id:b.id,provider:"slack",external_installation_id:b.id,display_label:"B",state:"active",installer_user_id:ctx.userId,token_store_key:b.id});
    const link=await ins("chat_user_links",{brewery_id:b.id,installation_id:installationB.id,provider:"slack",external_user_id:"U-B",user_id:ctx.userId,state:"active",linked_at:new Date().toISOString()});
    const input={linkId:link.id};
    await expect(runCommand("unlink_chat_user",input,ctx)).rejects.toMatchObject({status:403});
    expect((await admin.from("chat_user_links").select("state").eq("id",link.id).single()).data?.state).toBe("active");
    const execution={requestId:crypto.randomUUID(),correlationId:crypto.randomUUID()};
    const ctxB={...ctx,breweryId:b.id};
    const result=await runCommand("unlink_chat_user",input,ctxB,execution);
    expect(await runCommand("unlink_chat_user",input,ctxB,execution)).toEqual(result);
    await expect(runCommand("unlink_chat_user",input,ctx,execution)).rejects.toMatchObject({status:409,code:"conflict"});
  });
  it("rejects foreign users, expired intents, removed membership and ordinary callers", async () => {
    const token = await intent("mgr_refresh");
    const wrong = await receipt(token, "mgr_refresh", "U-OTHER");
    assert(wrong !== null);
    expect((await rpc("consume_chat_action_intent", { p_receipt: wrong.receipt_id, p_intent: token, p_action: "mgr_refresh", p_input: {} })).disposition).toBe("ignored");
    expect((await ctx.db.rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: externalUser, p_action: "mgr_refresh", p_delivery: null })).error).not.toBeNull();
    await admin.from("chat_action_intents").update({ expires_at: new Date(0).toISOString() }).eq("id", token);
    const expired = await receipt(token, "mgr_refresh");
    assert(expired !== null);
    expect((await rpc("consume_chat_action_intent", { p_receipt: expired.receipt_id, p_intent: token, p_action: "mgr_refresh", p_input: {} })).disposition).toBe("ignored");
    const removedToken = await intent("mgr_refresh");
    await admin.from("brewery_users").delete().eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId);
    const removed = await receipt(removedToken, "mgr_refresh");
    assert(removed !== null);
    expect((await rpc("consume_chat_action_intent", { p_receipt: removed.receipt_id, p_intent: removedToken, p_action: "mgr_refresh", p_input: {} })).disposition).toBe("ignored");
    await ins("brewery_users", { brewery_id: ctx.breweryId, user_id: ctx.userId, roles: ["admin"] });
  });
});

describe("live Chat settings", () => {
  it("reads bounded admin health and defaults, while staff access only their own preferences", async () => {
    const health = await runCommand("get_chat_integration_health", {}, ctx) as { installation: { id: string }; queue: Record<string, number> };
    expect(health.installation.id).toBe(installation);
    expect(JSON.stringify(health)).not.toMatch(/token_store_key|oauth_intent_hash|proof_hash/);
    expect(health.queue).toHaveProperty("retrying");
    expect(await runCommand("get_brewery_operating_defaults", {}, ctx)).toMatchObject({ fermentation_reading_due_hours: 24 });
    const sales = await makeStaffCtx(ctx.breweryId, "sales");
    await expect(runCommand("get_chat_integration_health", {}, sales)).rejects.toMatchObject({ status: 403 });
    await expect(runCommand("list_chat_user_links", {}, sales)).rejects.toMatchObject({ status: 403 });
    expect(await runCommand("get_notification_preferences", {}, sales)).toMatchObject({ preferences: expect.arrayContaining([expect.objectContaining({ reason: "submitted_order", enabled: true })]) });
    const requestId = crypto.randomUUID(), execution = { requestId, correlationId: requestId };
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 36 }, ctx, execution);
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48 }, ctx);
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 36 }, ctx, execution);
    expect(await runCommand("get_brewery_operating_defaults", {}, ctx)).toMatchObject({ fermentation_reading_due_hours: 48 });
  });
  it("rejects arbitrary destinations through the direct authenticated RPC", async () => {
    const r = await rawDatabase(ctx.db).rpc("set_notification_destination", { p_installation: installation, p_external_destination_id: "C-PUBLIC" });
    expect(r.error).not.toBeNull();
  });
  it("replays quiet hours without overwriting a newer change and rejects other selected breweries", async () => {
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const input = { installationId: installation, start: "21:00", end: "06:00" };
    await runCommand("set_brewery_quiet_hours", input, ctx, execution);
    await runCommand("set_brewery_quiet_hours", { ...input, start: "22:00" }, ctx);
    await runCommand("set_brewery_quiet_hours", input, ctx, execution);
    expect((await admin.from("chat_installations").select("quiet_hours_start").eq("id", installation).single()).data?.quiet_hours_start).toBe("22:00:00");
    const b = await makeBrewery();
    await ins("brewery_users", { brewery_id: b.id, user_id: ctx.userId, roles: ["admin"] });
    await expect(runCommand("set_brewery_quiet_hours", input, { ...ctx, breweryId: b.id })).rejects.toMatchObject({ status: 403 });
  });
});


it("previews actual identities without consuming and requires explicit, replay-safe consent", async () => {
  process.env.APP_URL = "https://mgr.test";
  const person = await makeStaffCtx(ctx.breweryId, "sales");
  const issued = await issueChatLinkProof(admin, installation, "U-CONSENT", "Morgan Slack");
  const preview = await runCommand("get_chat_link_intent", { proof: issued.proof }, person) as ChatLinkIntent;
  expect(preview.slackIdentity).toContain("Morgan Slack");
  expect(preview.slackIdentity).toContain("U-CONSENT");
  expect(preview.workspace).toContain("Test");
  expect(preview.brewery).toEqual(expect.any(String));
  expect(preview.mgrIdentity).toEqual(expect.any(String));
  expect((await admin.from("chat_user_links").select("state").eq("id", issued.linkId).single()).data?.state).toBe("pending");
  const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
  const result = await runCommand("consume_chat_link_proof", { proof: issued.proof }, person, execution);
  expect(await runCommand("consume_chat_link_proof", { proof: issued.proof }, person, execution)).toEqual(result);
  expect(await runCommand("get_chat_link_intent", { proof: issued.proof }, person)).toBeNull();
});

it("validates channel privacy on the server and binds durable proofs to actor, generation, tenant and request", async () => {
  process.env.APP_URL = "https://mgr.test";
  let info = { is_private: false, is_archived: false, is_member: true, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false };
  const read = vi.spyOn(slackAdapterModule, "slackClientFor").mockReturnValue({ conversationsInfo: async () => info, postMessage: async () => { throw new Error("unexpected provider send"); }, updateMessage: async () => { throw new Error("unexpected provider update"); }, publishHome: async () => { throw new Error("unexpected provider publish"); },
  } as SlackClientLike);
  try {
    const input = { installationId: installation, externalDestinationId: "C-VALIDATED" };
    await expect(runCommand("set_notification_destination", input, ctx)).rejects.toThrow(/private channel/);
    info = { ...info, is_private: true };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const result = await runCommand("set_notification_destination", input, ctx, execution);
    expect(await runCommand("set_notification_destination", input, ctx, execution)).toEqual(result);
    await expect(runCommand("set_notification_destination", { ...input, externalDestinationId: "C-CHANGED" }, ctx, execution)).rejects.toMatchObject({ status: 409, code: "conflict" });
    for (const flag of ["is_archived", "is_shared", "is_ext_shared", "is_pending_ext_shared"] as const) {
      info = { ...info, [flag]: true };
      await expect(runCommand("set_notification_destination", input, ctx)).rejects.toThrow(/private channel/);
      info = { ...info, [flag]: false };
    }
    info = { ...info, is_member: false };
    expect(await runCommand("set_notification_destination", input, ctx, execution)).toEqual(result);
    await expect(runCommand("set_notification_destination", input, ctx)).rejects.toThrow(/private channel/);
    expect((await ctx.db.rpc("chat_settings_request_completed", { p_brewery: ctx.breweryId, p_user: ctx.userId, p_request_id: execution.requestId })).error).not.toBeNull();
    const version = (await admin.from("chat_installations").select("updated_at").eq("id", installation).single()).data!.updated_at;
    const request = crypto.randomUUID();
    await runCommand("set_brewery_quiet_hours", { installationId: installation, start: "20:00", end: "06:00" }, ctx);
    const stale = await admin.rpc("set_notification_destination", {
      p_brewery: ctx.breweryId, p_installation: installation, p_external_destination_id: "C-STALE",
      p_request_id: request, p_actor: ctx.userId, p_version: version,
    });
    expect(stale.error?.message).toMatch(/changed|validated/);
    expect((await rawDatabase(ctx.db).rpc("set_notification_destination", {
      p_brewery: ctx.breweryId, p_installation: installation, p_external_destination_id: "C-STALE", p_request_id: request, p_actor: ctx.userId, p_version: version,
    })).error?.code).toBe("42501");
    expect((await admin.from("notification_destinations").select("external_destination_id").eq("installation_id", installation).eq("kind", "private_channel").eq("state", "active").single()).data?.external_destination_id).toBe("C-VALIDATED");
    await admin.from("brewery_users").update({ roles: ["sales"] }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId);
    read.mockClear();
    try {
      await expect(runCommand("set_notification_destination", input, ctx, execution)).rejects.toMatchObject({ status: 403 });
      expect(read).not.toHaveBeenCalled();
      expect((await admin.rpc("set_notification_destination", {
        p_brewery: ctx.breweryId, p_installation: installation, p_external_destination_id: "C-VALIDATED",
        p_request_id: execution.requestId, p_actor: ctx.userId, p_version: version,
      })).error?.code).toBe("42501");
    } finally { await admin.from("brewery_users").update({ roles: ["admin"] }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId); }

  } finally { read.mockRestore(); }
});


it("reports queue counts, successful timestamps and only redacted health fields", async () => {
  const stamp = "2026-09-08T09:00:00+00:00";
  await admin.from("chat_installations").update({ last_failure_code: "xoxb-sensitive", granted_capabilities: { scopes: ["chat:write", "xoxb-sensitive"] } }).eq("id", installation);
  await admin.from("notification_deliveries").update({ sent_at: stamp, state: "retrying" }).eq("id", delivery);
  await ins("chat_callback_receipts", { brewery_id: ctx.breweryId, installation_id: installation, provider: "slack", callback_id: crypto.randomUUID(), callback_kind: "app_home_opened", disposition: "processed", payload_hash: "fixture", received_at: stamp, completed_at: stamp });
  const health = await runCommand("get_chat_integration_health", {}, ctx) as { installation: { lastError: string; scopes: string[] }; queue: { retrying: number }; lastCallback: string; lastDelivery: string };
  expect(health.installation).toMatchObject({ lastError: "provider_error", scopes: ["chat:write"] });
  expect(health.queue.retrying).toBeGreaterThanOrEqual(1);
  expect(new Date(health.lastCallback).getTime()).toBeGreaterThanOrEqual(new Date(stamp).getTime());
  expect(new Date(health.lastDelivery).getTime()).toBe(new Date(stamp).getTime());
  expect(JSON.stringify(health)).not.toContain("xoxb-sensitive");
});

it("admits only current admins for disable and preserves completed lifecycle replay", async () => {
  const b = await makeBrewery(), owner = await makeStaffCtx(b.id), staff = await makeStaffCtx(b.id, "sales");
  const i = await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: b.id, display_label: "Lifecycle", state: "active", installer_user_id: owner.userId, token_store_key: b.id });
  const input = { installationId: i.id }, execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
  await expect(runCommand("disable_chat_installation", input, staff)).rejects.toMatchObject({ status: 403 });
  await expect(runCommand("disconnect_chat_installation", input, staff)).rejects.toMatchObject({ status: 403 });
  await runCommand("disable_chat_installation", input, owner, execution);
  expect(await runCommand("get_chat_integration_health", {}, owner)).toMatchObject({ installation: { state: "disabled" } });
  await admin.from("chat_installations").update({ state: "active" }).eq("id", i.id);
  await runCommand("disable_chat_installation", input, owner, execution);
  expect(await runCommand("get_chat_integration_health", {}, owner)).toMatchObject({ installation: { state: "active" } });
  const other = { ...owner, breweryId: ctx.breweryId };
  await ins("brewery_users", { brewery_id: ctx.breweryId, user_id: owner.userId, roles: ["admin"] });
  await expect(runCommand("disable_chat_installation", input, other)).rejects.toMatchObject({ status: 403 });
});

it("reads own saved preferences before linking and after unlinking without exposing another staff member’s rows", async () => {
  process.env.APP_URL = "https://mgr.test";
  const person = await makeStaffCtx(ctx.breweryId, "sales");
  await runCommand("set_notification_preference", { reason: "submitted_order", enabled: false }, person);
  await runCommand("set_personal_quiet_hours", { start: "22:00", end: "07:00", timezone: "America/New_York" }, person);
  const saved = { preferences: expect.arrayContaining([{ reason: "submitted_order", enabled: false }]), quietStart: "22:00:00", quietEnd: "07:00:00", timezone: "America/New_York", link: null };
  expect(await runCommand("get_notification_preferences", {}, person)).toMatchObject(saved);
  const proof = await issueChatLinkProof(admin, installation, "U-PRESERVED-PREFS", "Morgan Slack");
  await runCommand("consume_chat_link_proof", { proof: proof.proof }, person);
  await runCommand("unlink_chat_user", { linkId: proof.linkId }, person);
  expect(await runCommand("get_notification_preferences", {}, person)).toMatchObject(saved);
  const other = await makeStaffCtx(ctx.breweryId, "sales");
  expect((await other.db.from("notification_preferences").select("reason").eq("user_id", person.userId)).data).toEqual([]);
  await admin.from("brewery_users").delete().eq("brewery_id", ctx.breweryId).eq("user_id", person.userId);
  expect((await person.db.from("notification_preferences").select("reason")).data).toEqual([]);
});

it("replays a completed shared destination after replacing its installation without restoring it", async () => {
  process.env.APP_URL = "https://mgr.test";
  const owner = await makeStaffCtx((await makeBrewery()).id);
  const initial = await ins("chat_installations", { brewery_id: owner.breweryId, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Original", state: "active", installer_user_id: owner.userId, token_store_key: crypto.randomUUID() });
  const provider = vi.spyOn(slackAdapterModule, "slackClientFor").mockReturnValue({
    conversationsInfo: async () => ({ is_private: true, is_archived: false, is_member: true, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }),
    postMessage: async () => { throw new Error("unexpected provider send"); },
    updateMessage: async () => { throw new Error("unexpected provider update"); },
    publishHome: async () => { throw new Error("unexpected provider publish"); },
  } as SlackClientLike);
  try {
    const input = { installationId: initial.id, externalDestinationId: "C-ORIGINAL" };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const result = await runCommand("set_notification_destination", input, owner, execution);
    expect((await owner.db.rpc("disconnect_chat_installation", { p_brewery: owner.breweryId, p_installation: initial.id, p_request_id: crypto.randomUUID() })).error).toBeNull();
    const replacement = await owner.db.rpc("begin_chat_installation", { p_brewery: owner.breweryId, p_provider: "slack", p_redirect_uri: "https://mgr.test/api/chat/slack/oauth", p_state_hash: crypto.randomUUID(), p_request_id: crypto.randomUUID() });
    expect(replacement.error).toBeNull();
    const before = await admin.from("notification_destinations").select().eq("installation_id", initial.id);
    expect(before.data).toEqual([expect.objectContaining({ state: "blocked" })]);
    provider.mockClear();
    expect(await runCommand("set_notification_destination", input, owner, execution)).toEqual(result);
    assert(replacement.data !== null);
    await expect(runCommand("set_notification_destination", { ...input, installationId: replacement.data.installation_id }, owner, execution)).rejects.toMatchObject({ status: 409, code: "conflict" });
    expect((await admin.from("notification_destinations").select().eq("installation_id", initial.id)).data).toEqual(before.data);
    expect((await admin.from("notification_destinations").select().eq("installation_id", replacement.data.installation_id)).data).toEqual([]);
    expect((await admin.from("brewery_users").update({ roles: ["sales"] }).eq("brewery_id", owner.breweryId).eq("user_id", owner.userId)).error).toBeNull();
    await expect(runCommand("set_notification_destination", input, owner, execution)).rejects.toMatchObject({ status: 403 });
    expect((await admin.rpc("set_notification_destination", { p_brewery: owner.breweryId, p_installation: initial.id,
      p_external_destination_id: input.externalDestinationId, p_request_id: execution.requestId, p_actor: owner.userId, p_version: null })).error?.code).toBe("42501");
    expect(provider).not.toHaveBeenCalled();
  } finally { provider.mockRestore(); }
});

// #1208: every staff role reads the brewery's quiet hours and whether Slack is
// connected through get_notification_preferences, while chat_installations
// stays admin-only. The Operations digest switch is gone: personal delivery
// never sends that reason.
it("shows staff the brewery quiet hours and connection without widening installation reads", async () => {
  const brewery = await makeBrewery();
  const owner = await makeStaffCtx(brewery.id);
  const sales = await makeStaffCtx(brewery.id, "sales"), taproom = await makeStaffCtx(brewery.id, "taproom");
  expect(await runCommand("get_notification_preferences", {}, sales)).toMatchObject({ installationActive: false, breweryQuietHours: null });
  const pending = await ins("chat_installations", { brewery_id: brewery.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Workspace 1208",
    state: "pending", installer_user_id: owner.userId, token_store_key: crypto.randomUUID(), quiet_hours_start: "22:00", quiet_hours_end: "07:00" });
  expect(await runCommand("get_notification_preferences", {}, sales)).toMatchObject({ installationActive: false });
  await admin.from("chat_installations").update({ state: "active" }).eq("id", pending.id);
  for (const staff of [sales, taproom]) {
    const read = await runCommand("get_notification_preferences", {}, staff) as Record<string, unknown> & { preferences: { reason: string }[] };
    expect(read).toMatchObject({ installationActive: true, breweryQuietHours: { start: "22:00:00", end: "07:00:00", timezone: brewery.timezone } });
    expect(read.preferences.map(({ reason }) => reason)).not.toContain("operations_digest");
    expect(JSON.stringify(read)).not.toMatch(/Workspace 1208|token_store_key|installer|external_installation_id/);
  }
  expect((await sales.db.from("chat_installations").select("id")).data).toEqual([]);
  await admin.from("chat_installations").update({ quiet_hours_start: null, quiet_hours_end: null }).eq("id", pending.id);
  expect(await runCommand("get_notification_preferences", {}, sales)).toMatchObject({ installationActive: true, breweryQuietHours: null });
  const outsider = await makeStaffCtx((await makeBrewery()).id, "sales");
  expect((await rawDatabase(outsider.db).rpc("get_staff_chat_installation", { p_brewery: brewery.id })).error?.code).toBe("42501");
});

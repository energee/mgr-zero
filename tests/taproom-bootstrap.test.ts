import { beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { admin, asUser, ins, insertFixture, makeBrewery, makeCustomerUser, makeStaffCtx, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { publicEnv } from "@/lib/env/public";
import { createRequestAuthContext } from "@/lib/auth/request-context";
import { runCommand, type PreTenantCtx, type StaffRole } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { issueChatLinkProof } from "@/lib/chat/linking";
import { ctxForBearer } from "@/lib/commands/context";
import type { Database } from "@/lib/supabase/database";

let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
beforeAll(async () => {
  const brewery = await makeBrewery();
  ctx = await makeStaffCtx(brewery.id, "taproom" as StaffRole);
});
it("bootstraps own taproom membership without private brewery columns", async () => {
  const auth = createRequestAuthContext(async () => ctx.db);
  expect((await auth.getStaffMemberships()).find(m => m.breweryId === ctx.breweryId)).toMatchObject({ roles: ["taproom"], breweryId: ctx.breweryId });
  expect((await ctx.db.from("breweries").select().eq("id", ctx.breweryId)).data).toEqual([]);
  const projection = await ctx.db.from("staff_brewery").select().eq("id", ctx.breweryId).single();
  expect(projection.error).toBeNull();
  expect(Object.keys(projection.data!).sort()).toEqual(["ai_model", "gravity_unit", "id", "name", "timezone"]);
  expect(await runCommand("get_gravity_unit", {}, ctx)).toMatchObject({ effective: "plato" });
  expect(await runCommand("get_notification_preferences", {}, ctx)).toHaveProperty("timezone");
});
it("allows own gravity and reason preferences with replay, never quiet-hour writes", async () => {
  const requestId = crypto.randomUUID();
  const execution = { requestId, correlationId: requestId };
  const first = await runCommand("set_my_gravity_unit", { unit: "sg" }, ctx, execution);
  expect(await runCommand("set_my_gravity_unit", { unit: "sg" }, ctx, execution)).toEqual(first);
  expect(await runCommand("get_gravity_unit", {}, ctx)).toMatchObject({ effective: "sg" });
  await runCommand("set_notification_preference", { reason: "pick_due", enabled: false }, ctx);
  expect(await runCommand("get_notification_preferences", {}, ctx)).toMatchObject({
    preferences: expect.arrayContaining([expect.objectContaining({ reason: "pick_due", enabled: false })]),
  });
  await expect(runCommand("set_personal_quiet_hours", { start: "22:00", end: "08:00" }, ctx)).rejects.toMatchObject({ status: 403 });
  await expect(runCommand("set_notification_preference", { reason: "pick_due", enabled: true, quietHours: { start: "22:00", end: "08:00" } }, ctx)).rejects.toMatchObject({ status: 403 });
  const forbidden = await ctx.db.rpc("set_personal_quiet_hours", { p_brewery: ctx.breweryId, p_start: "22:00", p_end: "08:00", p_timezone: "UTC", p_request_id: crypto.randomUUID() });
  expect(forbidden.error?.code).toBe("42501");
});

it("selects only verified active own personal destinations and keeps other preference values", async () => {
  const installation = (await ins("chat_installations", { brewery_id: ctx.breweryId, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Local fixture", state: "active", installer_user_id: ctx.userId, token_store_key: crypto.randomUUID() })).id;
  await ins("chat_user_links", { brewery_id: ctx.breweryId, installation_id: installation, provider: "slack", external_user_id: "U-SELF", user_id: ctx.userId, state: "active" });
  const destination = (await ins("notification_destinations", { brewery_id: ctx.breweryId, installation_id: installation, kind: "personal", external_destination_id: "D-SELF", user_id: ctx.userId, privacy_class: "direct", validated_at: new Date().toISOString() })).id;
  const shared = (await ins("notification_destinations", { brewery_id: ctx.breweryId, installation_id: installation, kind: "private_channel", external_destination_id: "C-SHARED", privacy_class: "private_internal", validated_at: new Date().toISOString() })).id;
  const requestId = crypto.randomUUID();
  const input = { reason: "restock_due", personalDestinationId: destination };
  await runCommand("set_notification_preference", { reason: input.reason, enabled: false }, ctx);
  const first = await runCommand("set_notification_destination", input, ctx, { requestId, correlationId: requestId });
  expect(await runCommand("set_notification_destination", input, ctx, { requestId, correlationId: requestId })).toEqual(first);
  await expect(runCommand("set_notification_destination", { ...input, reason: "submitted_order" }, ctx, { requestId, correlationId: requestId })).rejects.toMatchObject({ status: 409, code: "conflict" });
  expect(sql(`select command_name || ':' || (payload_hash = extensions.digest(jsonb_build_object('reason','${input.reason}','personal_destination','${destination}'::uuid)::text,'sha256'))::text
    from private.command_requests where actor_id='${ctx.userId}' and request_id='${requestId}'`)).toEqual(["set_notification_destination:true"]);
  const pref = await admin.from("notification_preferences").select("enabled,personal_destination_id").eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId).eq("reason", input.reason).single();
  expect(pref.data).toEqual({ enabled: false, personal_destination_id: destination });
  await expect(runCommand("set_notification_destination", { ...input, personalDestinationId: shared }, ctx)).rejects.toMatchObject({ status: 403 });
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    await expect(runCommand("set_notification_destination", { installationId: installation, externalDestinationId: "C-SHARED" }, ctx)).rejects.toMatchObject({ status: 403 });
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
  const other = await makeStaffCtx(ctx.breweryId, "taproom");
  await ins("chat_user_links", { brewery_id: ctx.breweryId, installation_id: installation, provider: "slack", external_user_id: "U-OTHER", user_id: other.userId, state: "active" });
  const otherDestination = (await ins("notification_destinations", { brewery_id: ctx.breweryId, installation_id: installation, kind: "personal", external_destination_id: "D-OTHER", user_id: other.userId, privacy_class: "direct", validated_at: new Date().toISOString() })).id;
  await expect(runCommand("set_notification_destination", { ...input, personalDestinationId: otherDestination }, ctx)).rejects.toMatchObject({ status: 403 });
  const foreign = await makeBrewery();
  for (const [name, args] of [
    ["set_my_gravity_unit", { p_brewery: foreign.id, p_unit: "sg", p_request_id: crypto.randomUUID() }],
    ["set_notification_preference", { p_brewery: foreign.id, p_reason: input.reason, p_enabled: false, p_quiet_start: null, p_quiet_end: null, p_quiet_tz: null, p_set_quiet: false, p_request_id: crypto.randomUUID() }],
    ["set_personal_notification_destination", { p_brewery: foreign.id, p_reason: input.reason, p_personal_destination: destination, p_request_id: crypto.randomUUID() }],
  ] as const) expect((await ctx.db.rpc(name, args)).error?.code, name).toBe("42501");
  await admin.from("notification_destinations").update({ validated_at: null }).eq("id", destination);
  await expect(runCommand("set_notification_destination", input, ctx)).rejects.toMatchObject({ status: 403 });
  await admin.from("notification_destinations").update({ validated_at: new Date().toISOString() }).eq("id", destination);
  await admin.from("notification_destinations").update({ state: "blocked" }).eq("id", destination);
  await expect(runCommand("set_notification_destination", input, ctx)).rejects.toMatchObject({ status: 403 });
});

it("preserves cookie and bearer membership across own breweries and rejects a foreign selection", async () => {
  const own = await makeBrewery();
  const foreign = await makeBrewery();
  await ins("brewery_users", { brewery_id: own.id, user_id: ctx.userId, roles: ["taproom"] });
  const request = createRequestAuthContext(async () => ctx.db);
  // A fresh context per call: no memberships loaded, so getStaffRoles reads the one
  // brewery_users row under RLS. Reusing `request` would test only the cached branch.
  const fresh = () => createRequestAuthContext(async () => ctx.db);
  const memberships = await request.getStaffMemberships();
  for (const breweryId of [ctx.breweryId, own.id]) {
    expect(memberships.find(m => m.breweryId === breweryId)).toMatchObject({ breweryId, roles: ["taproom"] });
    expect(await request.getStaffRoles(breweryId)).toEqual(["taproom"]);
    expect(await fresh().getStaffRoles(breweryId)).toEqual(["taproom"]);
    expect(await ctxForBearer(ctx.db, ctx.userId, breweryId)).toMatchObject({ breweryId, roles: ["taproom"] });
  }
  expect(memberships.some(m => m.breweryId === foreign.id)).toBe(false);
  expect(await fresh().getStaffRoles(foreign.id)).toBeNull();
  await expect(ctxForBearer(ctx.db, ctx.userId, foreign.id)).rejects.toMatchObject({ status: 403 });
});
it("links and unlinks own Slack identity with replay and refuses other people's links", async () => {
  process.env.APP_URL ??= "https://mgr.test";
  const b = await makeBrewery();
  const staff = await makeStaffCtx(b.id, "taproom");
  const other = await makeStaffCtx(b.id, "taproom");
  const installation = (await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Local fixture", state: "active", installer_user_id: staff.userId, token_store_key: crypto.randomUUID() })).id;
  const proof = await issueChatLinkProof(admin, installation, "U-LINK", "Morgan Slack");
  const requestId = crypto.randomUUID(); const execution = { requestId, correlationId: requestId };
  const linked = await runCommand("consume_chat_link_proof", { proof: proof.proof }, staff, execution);
  expect(await runCommand("consume_chat_link_proof", { proof: proof.proof }, staff, execution)).toEqual(linked);
  expect((await staff.db.from("chat_user_links").select("id")).data).toEqual([{ id: proof.linkId }]);
  await expect(runCommand("unlink_chat_user", { linkId: proof.linkId }, other)).rejects.toMatchObject({ status: 403 });
  const unlinkId = crypto.randomUUID(); const unlinkExecution = { requestId: unlinkId, correlationId: unlinkId };
  expect(await runCommand("unlink_chat_user", { linkId: proof.linkId }, staff, unlinkExecution)).toEqual({ ok: true });
  expect(await runCommand("unlink_chat_user", { linkId: proof.linkId }, staff, unlinkExecution)).toEqual({ ok: true });
  expect((await admin.from("chat_user_links").select("state").eq("id", proof.linkId).single()).data?.state).toBe("unlinked");
});
it("honors a selected destination on new fanout while null keeps legacy routing", async () => {
  const b = await makeBrewery(); const staff = await makeStaffCtx(b.id, "sales");
  const installation = (await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Fanout fixture", state: "active", installer_user_id: staff.userId, token_store_key: crypto.randomUUID() })).id;
  await ins("chat_user_links", { brewery_id: b.id, installation_id: installation, provider: "slack", external_user_id: "U-FANOUT", user_id: staff.userId, state: "active" });
  const destinations = [];
  for (const external of ["D-A", "D-B"]) destinations.push((await ins("notification_destinations", { brewery_id: b.id, installation_id: installation, kind: "personal", external_destination_id: external, user_id: staff.userId, privacy_class: "direct", validated_at: new Date().toISOString() })).id);
  const occurrence = async (key: string) => (await ins("notification_occurrences", { brewery_id: b.id, reason: "submitted_order", subject_type: "order", subject_id: crypto.randomUUID(), source_version: "1", occurred_at: new Date().toISOString(), owner_query: "orders", urgency: "normal", payload: { recipient_roles: ["sales"] }, semantic_key: key })).id;
  const first = await occurrence("default");
  sql(`select public.chat_fanout_deliveries('${b.id}',now(),'${first}')`);
  expect((await admin.from("notification_deliveries").select("destination_id").eq("occurrence_id", first)).data?.map(r => r.destination_id).sort()).toEqual([...destinations].sort());
  await runCommand("set_notification_destination", { reason: "submitted_order", personalDestinationId: destinations[0] }, staff);
  const second = await occurrence("selected");
  sql(`select public.chat_fanout_deliveries('${b.id}',now(),'${second}')`);
  expect((await admin.from("notification_deliveries").select("destination_id").eq("occurrence_id", second)).data).toEqual([{ destination_id: destinations[0] }]);
});

it("rejects personal digest settings even with a verified destination and a direct RPC", async () => {
  const b = await makeBrewery();
  const staff = await makeStaffCtx(b.id, "admin");
  const installation = await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Digest", state: "active", installer_user_id: staff.userId, token_store_key: crypto.randomUUID() });
  await ins("chat_user_links", { brewery_id: b.id, installation_id: installation.id, provider: "slack", external_user_id: "U-DIGEST", user_id: staff.userId, state: "active" });
  const destination = await ins("notification_destinations", { brewery_id: b.id, installation_id: installation.id, kind: "personal", external_destination_id: "D-DIGEST", user_id: staff.userId, privacy_class: "direct", validated_at: new Date().toISOString() });
  const reason = "operations_digest";
  await expect(runCommand("set_notification_preference", { reason, enabled: false }, staff)).rejects.toMatchObject({ code: "invalid_input" });
  await expect(runCommand("set_notification_destination", { reason, personalDestinationId: destination.id }, staff)).rejects.toMatchObject({ code: "invalid_input" });
  const preference = await staff.db.rpc("set_notification_preference", {
    p_brewery: b.id, p_request_id: crypto.randomUUID(), p_reason: reason, p_enabled: false,
    p_set_quiet: false, p_quiet_start: null, p_quiet_end: null, p_quiet_tz: null,
  });
  expect(preference.error?.code).toBe("22023");
  const chosen = await staff.db.rpc("set_personal_notification_destination", {
    p_brewery: b.id, p_request_id: crypto.randomUUID(), p_reason: reason, p_personal_destination: destination.id,
  });
  expect(chosen.error?.code).toBe("22023");
  expect((await admin.from("notification_preferences").select("id").eq("brewery_id", b.id)).data).toEqual([]);
});

it("rejects quiet-hour changes through a verified Slack callback as well as the HTTP command", async () => {
  const b = await makeBrewery(); const staff = await makeStaffCtx(b.id, "sales");
  const installation = (await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Callback fixture", state: "active", installer_user_id: staff.userId, token_store_key: crypto.randomUUID() })).id;
  await ins("chat_user_links", { brewery_id: b.id, installation_id: installation, provider: "slack", external_user_id: "U-CALLBACK", user_id: staff.userId, state: "active" });
  const intent = await admin.rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: "U-CALLBACK", p_action: "mgr_save_preferences" });
  expect(intent.error).toBeNull();
  await admin.from("brewery_users").update({ roles: ["taproom"] }).eq("brewery_id", b.id).eq("user_id", staff.userId);
  const hidden = await admin.rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: "U-CALLBACK", p_action: "mgr_preferences" });
  expect(hidden.error).toBeNull(); expect(hidden.data).toBeNull();
  const receipt = await ins("chat_callback_receipts", { brewery_id: b.id, installation_id: installation, provider: "slack", callback_id: crypto.randomUUID(), callback_kind: "mgr_save_preferences", external_user_id: "U-CALLBACK", disposition: "pending", payload_hash: "fixture", received_at: new Date().toISOString() });
  const result = await admin.rpc("consume_chat_action_intent", { p_receipt: receipt.id, p_intent: intent.data, p_action: "mgr_save_preferences", p_input: { reason: "pick_due", enabled: true, start: "22:00", end: "08:00", timezone: "UTC" } });
  expect(result.error).toBeNull();
  expect(result.data).toEqual({ disposition: "ignored", code: "invalid_action" });
  expect((await admin.from("notification_preferences").select("id").eq("brewery_id", b.id)).data).toEqual([]);
});

it("allows quiet-hour callback consent for Taproom + Brewer and rechecks the union on consumption", async () => {
  const b = await makeBrewery();
  const staff = await makeStaffCtx(b.id, ["brewer", "taproom"]);
  const installation = (await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Multi-role callback", state: "active", installer_user_id: staff.userId, token_store_key: crypto.randomUUID() })).id;
  await ins("chat_user_links", { brewery_id: b.id, installation_id: installation, provider: "slack", external_user_id: "U-MIXED-CALLBACK", user_id: staff.userId, state: "active" });
  const intent = await admin.rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: "U-MIXED-CALLBACK", p_action: "mgr_save_preferences" });
  expect(intent.error).toBeNull();
  expect(intent.data).toMatch(/^[0-9a-f-]{36}$/);
  const receipt = await ins("chat_callback_receipts", { brewery_id: b.id, installation_id: installation, provider: "slack", callback_id: crypto.randomUUID(), callback_kind: "mgr_save_preferences", external_user_id: "U-MIXED-CALLBACK", disposition: "pending", payload_hash: "fixture", received_at: new Date().toISOString() });
  const saved = await admin.rpc("consume_chat_action_intent", { p_receipt: receipt.id, p_intent: intent.data, p_action: "mgr_save_preferences", p_input: { reason: "pick_due", enabled: true, start: "22:00", end: "08:00", timezone: "UTC" } });
  expect(saved.error).toBeNull();
  expect(saved.data).toEqual({ disposition: "processed" });
  const preference = await admin.from("notification_preferences").select("quiet_hours_start,quiet_hours_end").eq("brewery_id", b.id).eq("user_id", staff.userId).eq("reason", "pick_due").single();
  expect(preference.error).toBeNull();
  expect(preference.data).toEqual({ quiet_hours_start: "22:00:00", quiet_hours_end: "08:00:00" });
});

it("Beer reads only allowed taproom stock and never queries forbidden aggregates", async () => {
  const cat = await seedCatalog(ctx.breweryId);
  const taproom = await seedLocation(ctx.breweryId, { name: "Taproom", uses: ["taproom"] });
  const warehouse = await seedLocation(ctx.breweryId, { name: "Warehouse" });
  for (const location of [taproom, warehouse]) await ins("inventory_movements", { brewery_id: ctx.breweryId, sku_id: cat.skuId, location_id: location.id, bin_id: location.binId, qty: 7, type: "opening_balance", created_by: ctx.userId });
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    expect(await runCommand("get_beer_overview", {}, ctx)).toEqual({ taproomStock: [{ skuId: cat.skuId, locationId: taproom.id, sku: "IPA case", location: "Taproom", qty: 7, par: null, onOrder: 0 }] });
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname).sort()).toEqual(["/rest/v1/locations", "/rest/v1/on_hand", "/rest/v1/rpc/taproom_on_order", "/rest/v1/skus", "/rest/v1/taproom_pars"]);
    expect((await ctx.db.from("inventory_movements").select("id")).data).toEqual([]);
    expect((await ctx.db.from("atp").select("sku_id")).data).toEqual([]);
    expect((await ctx.db.from("pos_sales").select("id")).data).toEqual([]);
    expect((await ctx.db.from("keg_fleet_totals").select("pool_id")).data).toEqual([]);
    expect((await ctx.db.from("keg_customer_balances").select("customer_id")).data).toEqual([]);
  } finally { fetch.mockRestore(); }
  await expect(runCommand("get_brewery", {}, ctx)).rejects.toMatchObject({ status: 403 });
  await expect(runCommand("list_work", {}, ctx)).rejects.toMatchObject({ status: 403 });
  await expect(runCommand("search_entities", { q: "IPA" }, ctx)).rejects.toMatchObject({ status: 403 });
});
it("keeps authenticated provisioning separate from the actor's tenant role", async () => {
  const b = await makeBrewery(); const staff = await makeStaffCtx(b.id, "taproom");
  const requestId = crypto.randomUUID();
  const input = { name: `Provision-${requestId}`, timezone: "America/New_York" };
  const pretenant: PreTenantCtx = { db: staff.db, userId: staff.userId, breweryId: null, roles: [] };
  const result = await runCommand("provision_brewery", input, pretenant, { requestId, correlationId: requestId });
  expect(await runCommand("provision_brewery", input, pretenant, { requestId, correlationId: requestId })).toEqual(result);
  const memberships = await admin.from("brewery_users").select("brewery_id,roles").eq("user_id", staff.userId);
  expect(memberships.data).toHaveLength(2);
  expect(memberships.data).toContainEqual({ brewery_id: b.id, roles: ["taproom"] });
  expect(memberships.data?.filter(m => m.brewery_id !== b.id).map(m => m.roles)).toEqual([["admin"]]);
});

it("keeps direct table DML forbidden even on the role's readable tables", async () => {
  expect((await ctx.db.from("brands").insert({ brewery_id: ctx.breweryId, name: "Denied raw insert" })).error?.code).toBe("42501");
  expect((await ctx.db.from("notification_preferences").update({ enabled: true }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId)).error?.code).toBe("42501");
  expect((await ctx.db.from("inventory_movements").delete().eq("brewery_id", ctx.breweryId)).error?.code).toBe("42501");
});

it("rejects a real pending snooze callback after Sales becomes Taproom without changing delivery or due state", async () => {
  const b = await makeBrewery(); const staff = await makeStaffCtx(b.id, "sales");
  const installation = (await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: crypto.randomUUID(), display_label: "Snooze fixture", state: "active", installer_user_id: staff.userId, token_store_key: crypto.randomUUID() })).id;
  await ins("chat_user_links", { brewery_id: b.id, installation_id: installation, provider: "slack", external_user_id: "U-SNOOZE", user_id: staff.userId, state: "active" });
  const destination = await ins("notification_destinations", { brewery_id: b.id, installation_id: installation, kind: "personal", external_destination_id: "D-SNOOZE", user_id: staff.userId, privacy_class: "direct" });
  const customer = await seedCustomer(b.id); const location = await seedLocation(b.id);
  const order = await ins("orders", { brewery_id: b.id, kind: "wholesale", status: "submitted", customer_id: customer.customerId, ship_to_id: customer.shipToId, sale_channel_id: customer.saleChannelId, from_location_id: location.id, created_by: staff.userId });
  expect((await admin.rpc("record_submitted_order_occurrence", { p_order: order.id })).error).toBeNull();
  const occurrence = (await admin.from("notification_occurrences").select("id").eq("subject_id", order.id).single()).data!;
  const delivery = (await admin.from("notification_deliveries").select("id").eq("occurrence_id", occurrence.id).eq("destination_id", destination.id).single()).data!;
  const issue = async () => {
    const result = await admin.rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: "U-SNOOZE", p_action: "mgr_snooze", p_delivery: delivery.id });
    expect(result.error).toBeNull(); expect(result.data).toMatch(/^[0-9a-f-]{36}$/);
    return result.data as string;
  };
  const consume = async (intent: string) => {
    const receipt = await ins("chat_callback_receipts", { brewery_id: b.id, installation_id: installation, provider: "slack", callback_id: crypto.randomUUID(), callback_kind: "mgr_snooze", external_user_id: "U-SNOOZE", disposition: "pending", payload_hash: "fixture", received_at: new Date().toISOString() });
    const result = await admin.rpc("consume_chat_action_intent", { p_receipt: receipt.id, p_intent: intent, p_action: "mgr_snooze", p_input: {} });
    expect(result.error).toBeNull(); return result.data;
  };
  // Positive control: this exact delivery has current work and really can snooze.
  expect(await consume(await issue())).toEqual({ disposition: "processed" });
  const stale = await issue();
  const before = (await admin.from("notification_deliveries").select().eq("id", delivery.id).single()).data;
  const dueBefore = await runCommand("get_today", {}, staff);
  expect((dueBefore as unknown[]).length).toBeGreaterThan(0);
  expect((await admin.from("brewery_users").update({ roles: ["taproom"] }).eq("brewery_id", b.id).eq("user_id", staff.userId)).error).toBeNull();
  expect(await consume(stale)).toEqual({ disposition: "ignored", code: "invalid_action" });
  expect((await admin.from("notification_deliveries").select().eq("id", delivery.id).single()).data).toEqual(before);
  expect((await admin.from("notification_occurrences").select("state").eq("id", occurrence.id).single()).data).toEqual({ state: "active" });
  expect((await admin.from("notification_preferences").select().eq("brewery_id", b.id)).data).toEqual([]);
  expect((await admin.from("chat_action_intents").select("consumed_at").eq("id", stale).single()).data).toEqual({ consumed_at: null });
  expect((await admin.rpc("issue_chat_action_intent", { p_installation: installation, p_external_user_id: "U-SNOOZE", p_action: "mgr_snooze", p_delivery: delivery.id })).data).toBeNull();
});

it("shows Taproom the stock of a switched-off package without its par (#2878)", async () => {
  const brewery = await makeBrewery();
  const owner = await makeStaffCtx(brewery.id), staff = await makeStaffCtx(brewery.id, "taproom");
  const taproom = await seedLocation(brewery.id, { uses: ["taproom"] });
  const stocked = (await seedCatalog(brewery.id, { product: "Stocked", sku: "Stocked" })).skuId;
  const gone = (await seedCatalog(brewery.id, { product: "Gone", sku: "Gone" })).skuId;
  const move = (qty: number, type: "opening_balance" | "adjustment") => ins("inventory_movements",
    { brewery_id: brewery.id, sku_id: stocked, location_id: taproom.id, bin_id: taproom.binId, qty, type, created_by: owner.userId });
  await move(2, "opening_balance");
  for (const skuId of [stocked, gone]) await runCommand("set_taproom_par", { locationId: taproom.id, skuId, parQty: 8 }, owner);
  const switchPackages = async (active: boolean) => {
    for (const skuId of [stocked, gone]) await runCommand("update_sku", { skuId, active }, owner);
  };
  const stock = async () => (await runCommand("get_beer_overview", {}, staff) as { taproomStock: { sku: string; qty: number; par: number | null }[] })
    .taproomStock.map(({ sku, qty, par }) => ({ sku, qty, par })).toSorted((a, b) => a.sku.localeCompare(b.sku));

  await switchPackages(false);
  expect(await stock()).toEqual([{ sku: "Stocked", qty: 2, par: null }]);
  // Beer that ran out stays listed, as any SKU without a par does.
  await move(-2, "adjustment");
  expect(await stock()).toEqual([{ sku: "Stocked", qty: 0, par: null }]);
  await switchPackages(true);
  expect(await stock()).toEqual([{ sku: "Gone", qty: 0, par: 8 }, { sku: "Stocked", qty: 0, par: 8 }]);
});

it("shows Taproom the par beside stock for its own brewery's taprooms only (#2525)", async () => {
  const brewery = await makeBrewery(), other = await makeBrewery();
  const staff = await makeStaffCtx(brewery.id, "taproom");
  const taproom = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
  const warehouse = await seedLocation(brewery.id, { name: "Warehouse" });
  const otherTaproom = await seedLocation(other.id, { name: "Other taproom", uses: ["taproom"] });
  const sku = async (breweryId: string, product: string) => (await seedCatalog(breweryId, { product, sku: product })).skuId;
  const stocked = await sku(brewery.id, "Stocked"), gone = await sku(brewery.id, "Gone"), noPar = await sku(brewery.id, "No par"), zeroPar = await sku(brewery.id, "Zero par"), foreign = await sku(other.id, "Foreign");
  const stock = (breweryId: string, skuId: string, location: { id: string; binId: string }, qty: number) =>
    ins("inventory_movements", { brewery_id: breweryId, sku_id: skuId, location_id: location.id, bin_id: location.binId, qty, type: "opening_balance", created_by: staff.userId });
  const par = (breweryId: string, skuId: string, locationId: string, qty: number) =>
    ins("taproom_pars", { brewery_id: breweryId, sku_id: skuId, location_id: locationId, par_qty: qty });
  await stock(brewery.id, stocked, taproom, 2); await par(brewery.id, stocked, taproom.id, 8);
  await par(brewery.id, gone, taproom.id, 3);
  await stock(brewery.id, noPar, taproom, 5);
  // Saved before a par of zero removed the row.
  await par(brewery.id, zeroPar, taproom.id, 0);
  await stock(brewery.id, stocked, warehouse, 90); await par(brewery.id, stocked, warehouse.id, 40);
  await stock(other.id, foreign, otherTaproom, 6); await par(other.id, foreign, otherTaproom.id, 9);

  const { taproomStock } = await runCommand("get_beer_overview", {}, staff) as { taproomStock: { sku: string }[] };
  const at = { locationId: taproom.id, location: "Taproom" };
  expect(taproomStock.toSorted((a, b) => a.sku.localeCompare(b.sku))).toEqual([
    { ...at, skuId: gone, sku: "Gone", qty: 0, par: 3, onOrder: 0 },
    { ...at, skuId: noPar, sku: "No par", qty: 5, par: null, onOrder: 0 },
    { ...at, skuId: stocked, sku: "Stocked", qty: 2, par: 8, onOrder: 0 },
  ]);
  await expect(runCommand("replenishment_suggestions", { locationId: taproom.id }, staff)).rejects.toMatchObject({ status: 403 });
});

describe("beer on its way to the taproom (#2525)", () => {
  let brewery: { id: string }, owner: typeof ctx, staff: typeof ctx, outsider: typeof ctx;
  let taproom: { id: string; binId: string }, stocked: string, incoming: string, customerId: string;
  beforeAll(async () => {
    const other = await makeBrewery();
    brewery = await makeBrewery();
    [owner, staff, outsider] = [await makeStaffCtx(brewery.id), await makeStaffCtx(brewery.id, "taproom"), await makeStaffCtx(other.id, "taproom")];
    const warehouse = await seedLocation(brewery.id, { name: "Warehouse" });
    taproom = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    const cellar = await seedLocation(brewery.id, { name: "Cold storage", uses: ["storage"] });
    stocked = (await seedCatalog(brewery.id, { product: "Stocked", sku: "Stocked" })).skuId;
    incoming = (await seedCatalog(brewery.id, { product: "Incoming", sku: "Incoming" })).skuId;
    await ins("inventory_movements", { brewery_id: brewery.id, sku_id: stocked, location_id: taproom.id, bin_id: taproom.binId, qty: 2, type: "opening_balance", created_by: owner.userId });
    const send = (toLocationId: string, skuId: string, qty: number) =>
      runCommand("create_replenishment_order", { fromLocationId: warehouse.id, toLocationId, lines: [{ skuId, qty }] }, owner);
    await send(taproom.id, stocked, 4);
    await send(taproom.id, stocked, 2);
    await send(taproom.id, incoming, 3);
    await send(cellar.id, incoming, 9);
    await ins("inventory_movements", { brewery_id: brewery.id, sku_id: incoming, location_id: warehouse.id, bin_id: warehouse.binId, qty: 20, type: "opening_balance", created_by: owner.userId });
    for (const to of [taproom, cellar]) {
      await runCommand("create_stock_transfer", { fromLocationId: warehouse.id, toLocationId: to.id, lines: [{ skuId: incoming, qty: 5, fromBinId: warehouse.binId, toBinId: to.binId }] }, owner);
    }
    ({ customerId } = await seedCustomer(brewery.id));
  });

  it("adds it to the stock row, and lists beer with no stock and no par", async () => {
    const { taproomStock } = await runCommand("get_beer_overview", {}, staff) as { taproomStock: { sku: string }[] };
    const at = { locationId: taproom.id, location: "Taproom", par: null };
    expect(taproomStock.toSorted((a, b) => a.sku.localeCompare(b.sku))).toEqual([
      { ...at, skuId: incoming, sku: "Incoming", qty: 0, onOrder: 8 },
      { ...at, skuId: stocked, sku: "Stocked", qty: 2, onOrder: 6 },
    ]);
  });

  it("tells Taproom a quantity per SKU and taproom, and still no orders, transfers, lines or customers", async () => {
    const { data, error } = await staff.db.rpc("taproom_on_order", { p_brewery: brewery.id });
    expect(error).toBeNull();
    expect(data!.toSorted((a, b) => a.qty - b.qty)).toEqual([
      { location_id: taproom.id, sku_id: stocked, qty: 6 },
      { location_id: taproom.id, sku_id: incoming, qty: 8 },
    ]);
    for (const table of ["orders", "order_lines", "stock_transfers", "stock_transfer_lines", "customers"] as const) {
      expect((await owner.db.from(table).select("id").eq("brewery_id", brewery.id)).data, table).not.toEqual([]);
      expect((await staff.db.from(table).select("id")).data, table).toEqual([]);
    }
  });

  it("refuses customers, anonymous callers, other breweries' staff and the roles that read orders themselves", async () => {
    const refused = {
      customer: await asUser((await makeCustomerUser(customerId)).email),
      anonymous: createClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey),
      "another brewery's taproom": outsider.db,
      admin: owner.db,
      brewer: (await makeStaffCtx(brewery.id, "brewer")).db,
    };
    for (const [who, db] of Object.entries(refused)) {
      const { data, error } = await db.rpc("taproom_on_order", { p_brewery: brewery.id });
      expect(error?.code, who).toBe("42501");
      expect(data, who).toBeNull();
    }
  });
});

it("loads complete Taproom stock and names SKUs beyond the catalog response cap", async () => {
  const brewery = await makeBrewery();
  const staff = await makeStaffCtx(brewery.id, "taproom");
  const cat = await seedCatalog(brewery.id);
  const location = await seedLocation(brewery.id, { uses: ["taproom"], name: "Big taproom" });
  const brands = Array.from({ length: 1001 }, (_, n) => ({ id: crypto.randomUUID(), brewery_id: brewery.id, name: `Brand ${n}` }));
  expect((await admin.from("brands").insert(brands)).error).toBeNull();
  const skus = Array.from({ length: 1001 }, (_, n) => ({ id: crypto.randomUUID(), brewery_id: brewery.id,
    brand_id: brands[n].id, format_id: cat.formatId, name: `Stocked SKU ${n}` }));
  expect((await admin.from("skus").insert(skus)).error).toBeNull();
  const firstPage = await staff.db.from("skus").select("id").eq("brewery_id", brewery.id);
  expect(firstPage.error).toBeNull();
  expect(firstPage.data).toHaveLength(1000);
  const outside = skus.find(s => !firstPage.data!.some(row => row.id === s.id))!;
  expect(outside).toBeDefined();
  const movement = (skuId: string) => ({ brewery_id: brewery.id, sku_id: skuId, location_id: location.id,
    bin_id: location.binId, qty: 7, type: "opening_balance", created_by: staff.userId });
  await ins("inventory_movements", movement(outside.id));
  expect.soft(await runCommand("get_beer_overview", {}, staff)).toEqual({ taproomStock: [
    { skuId: outside.id, locationId: location.id, sku: outside.name, location: location.name, qty: 7, par: null, onOrder: 0 },
  ] });
  expect(() => insertFixture("inventory_movements", skus.filter(s => s.id !== outside.id).map(s => movement(s.id)))).not.toThrow();
  const result = await runCommand("get_beer_overview", {}, staff) as { taproomStock: { skuId: string; sku: string; qty: number }[] };
  expect(result.taproomStock).toHaveLength(1001);
  expect(new Set(result.taproomStock.map(s => s.skuId)).size).toBe(1001);
  expect(result.taproomStock.every(s => s.sku === skus.find(row => row.id === s.skuId)?.name && s.qty === 7)).toBe(true);
});

it("separates authenticated personal selection from service-only OAuth and shared settings", () => {
  expect(sql(`select p.proname || ':' || r.role from pg_proc p
    cross join (values ('anon'),('authenticated'),('service_role')) r(role)
    where p.pronamespace='public'::regnamespace
      and p.proname in ('activate_chat_installation','find_chat_oauth_intent','set_notification_destination','set_personal_notification_destination')
      and has_function_privilege(r.role,p.oid,'execute') order by 1`)).toEqual([
    "activate_chat_installation:service_role", "find_chat_oauth_intent:service_role",
    "set_notification_destination:service_role", "set_personal_notification_destination:authenticated",
  ]);
});

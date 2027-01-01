import { readFileSync } from "node:fs";
import { assert } from "vitest";
// tests/chat-delivery-policy.test.ts — delivery policy: brewery/personal quiet
// hours (incl. DST), 08:00/12:00 digest windows with missed-window recovery,
// bounded leasing with lease-token outcomes and crash recovery, and a new
// message when resolved work comes back (live DB).
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, channelId, ins, makeBrewery, makeStaffCtx, orderLineBaseline, priceSku, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { runChatDeliveryBatch } from "@/lib/chat/jobs";
import type { ChatProviderTransport } from "@/lib/chat/provider";

import * as slackAdapterModule from "@/lib/chat/slack-adapter";
import type { SlackClientLike } from "@/lib/chat/slack-transport";
vi.mock("@/lib/chat/pacing", () => ({ paced: async <T>(_key: string, call: () => Promise<T>) => call() }));
// Stub only outgoing provider reads; destination proof and consumption use Postgres.
beforeAll(() => {
  process.env.APP_URL = "https://mgr.test";
  vi.spyOn(slackAdapterModule, "slackClientFor").mockReturnValue({
    conversationsInfo: async () => ({ is_private: true, is_archived: false, is_member: true, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }),
  postMessage: async () => { throw new Error("unexpected provider send"); }, updateMessage: async () => { throw new Error("unexpected provider update"); }, publishHome: async () => { throw new Error("unexpected provider publish"); },
  } as SlackClientLike);
});

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let b: { id: string }, adminCtx: Ctx, sales: Ctx, inst: { id: string }, channel: { id: string };
let customerId: string, shipToId: string, whId: string, whBinId: string, skuId: string;

async function linkWithDm(ctx: Ctx) {
  await ins("chat_user_links", { brewery_id: b.id, installation_id: inst.id, provider: "slack", external_user_id: `U-${ctx.userId.slice(0, 8)}`, user_id: ctx.userId, state: "active", linked_at: new Date().toISOString() });
  return ins("notification_destinations", { brewery_id: b.id, installation_id: inst.id, kind: "personal", external_destination_id: `D-${ctx.userId.slice(0, 8)}`, user_id: ctx.userId, privacy_class: "direct" });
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
const scan = async (now: string) => {
  const { data, error } = await admin.rpc("scan_chat_notification_occurrences", { p_brewery: b.id, p_now: now });
  if (error) throw error;
  return data as { upserted: number; resolved: number; deliveries: number; digests: number };
};
const release = async (now: string, start: string | null, end: string | null, tz = "America/New_York") =>
  (await admin.rpc("chat_quiet_release", { p_now: now, p_start: start, p_end: end, p_tz: tz })).data as string;
const iso = (v: string | null) => { assert(v !== null); return new Date(v).toISOString(); };
// Leasing clock sits a decade ahead: submittedOrder() queues deliveries at the
// real now(), and lease_chat_deliveries only returns rows due at or before p_now.
const lease = async (limit = 10, seconds = 60, now = "2036-09-05T14:00:00Z") => {
  const { data, error } = await admin.rpc("lease_chat_deliveries", { p_limit: limit, p_lease_seconds: seconds, p_now: now });
  if (error) throw error;
  return data as { id: string; occurrence_id: string; destination_id: string; installation_id: string; provider: string; lease_expires_at: string; attempt_count: number }[];
};

beforeAll(async () => {
  b = await makeBrewery();
  [adminCtx, sales] = await Promise.all([makeStaffCtx(b.id, "admin"), makeStaffCtx(b.id, "sales")]);
  inst = await ins("chat_installations", { brewery_id: b.id, provider: "slack", external_installation_id: `T-${b.id.slice(0, 8)}`, display_label: "Demo", state: "active", installer_user_id: adminCtx.userId, token_store_key: `slack:installation:T-${b.id.slice(0, 8)}` });
  await Promise.all([linkWithDm(adminCtx), linkWithDm(sales)]);
  whId = (await ins("locations", { brewery_id: b.id, name: "WH", uses: ["warehouse"] })).id;
  whBinId = (await ins("bins", { brewery_id: b.id, location_id: whId, name: "Cold" })).id;
  const brand = await ins("brands", { brewery_id: b.id, name: "IPA" });
  const format = await ins("formats", { brewery_id: b.id, name: "1/2 bbl keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: 0.5 });
  skuId = (await ins("skus", { brewery_id: b.id, brand_id: brand.id, format_id: format.id, name: "IPA 1/2bbl" })).id;
  customerId = (await ins("customers", { brewery_id: b.id, name: "Bar", type: "retailer", state: "PA", sale_channel_id: await channelId(b.id, "Wholesale") })).id;
  await priceSku(b.id, { saleChannelId: await channelId(b.id, "Wholesale"), brandId: brand.id, formatId: format.id, cents: 12000 });
  shipToId = (await ins("ship_tos", { brewery_id: b.id, customer_id: customerId, label: "m", address1: "1", city: "P", state: "PA", zip: "19100" })).id;
  await ins("inventory_movements", { brewery_id: b.id, sku_id: skuId, location_id: whId, bin_id: whBinId, qty: 100, type: "opening_balance", created_by: adminCtx.userId });
});

describe("quiet hours", () => {
  it("releases immediately outside the window and at the window end inside it, including across midnight and DST", async () => {
    expect(iso(await release("2026-09-05T14:00:00Z", "21:00", "06:00"))).toBe("2026-09-05T14:00:00.000Z"); // 10:00 local
    expect(iso(await release("2026-09-05T02:00:00Z", "21:00", "06:00"))).toBe("2026-09-05T10:00:00.000Z"); // 22:00 local → 06:00
    expect(iso(await release("2026-09-05T08:30:00Z", "21:00", "06:00"))).toBe("2026-09-05T10:00:00.000Z"); // 04:30 local → 06:00
    expect(iso(await release("2026-09-05T14:00:00Z", null, null))).toBe("2026-09-05T14:00:00.000Z");
    // Fall-back night 2026-11-01: 01:30 EDT (05:30Z) is inside 01:00–03:00; release is 03:00 EST = 08:00Z.
    expect(iso(await release("2026-11-01T05:30:00Z", "01:00", "03:00"))).toBe("2026-11-01T08:00:00.000Z");
    // Spring-forward 2026-03-08: 01:30 EST (06:30Z) inside 01:00–03:00; 03:00 EDT = 07:00Z.
    expect(iso(await release("2026-03-08T06:30:00Z", "01:00", "03:00"))).toBe("2026-03-08T07:00:00.000Z");
  });

  it("allows taproom plus brewer quiet hours, refuses taproom-only, and denies nonmembers in SQL", async () => {
    const mixed = await makeStaffCtx(b.id, ["brewer", "taproom"]);
    const taproom = await makeStaffCtx(b.id, "taproom");
    const outsider = await makeStaffCtx((await makeBrewery()).id, "admin");
    await runCommand("set_notification_preference", {
      reason: "submitted_order", enabled: true, quietHours: { start: "20:00", end: "07:00" },
    }, mixed);
    const saved = await admin.from("notification_preferences").select("quiet_hours_start, quiet_hours_end")
      .eq("brewery_id", b.id).eq("user_id", mixed.userId);
    expect(saved.error).toBeNull();
    expect(saved.data).toHaveLength(7);
    expect(saved.data?.every((row) => row.quiet_hours_start === "20:00:00" && row.quiet_hours_end === "07:00:00")).toBe(true);
    await expect(runCommand("set_notification_preference", {
      reason: "submitted_order", enabled: true, quietHours: { start: "20:00", end: "07:00" },
    }, taproom)).rejects.toThrow(/permission/i);
    for (const ctx of [taproom, outsider]) {
      const denied = await ctx.db.rpc("set_notification_preference", {
        p_brewery: b.id, p_reason: "submitted_order", p_enabled: true,
        p_quiet_start: "20:00", p_quiet_end: "07:00", p_quiet_tz: null,
        p_set_quiet: true, p_request_id: crypto.randomUUID(),
      });
      expect(denied.error?.code).toBe("42501");
    }
    await runCommand("set_notification_preference", { reason: "submitted_order", enabled: false }, taproom);
  });

  it("delays every first-release DM by brewery quiet hours, and lets a linked user override their own", async () => {
    await expect(runCommand("set_brewery_quiet_hours", { installationId: inst.id, start: "21:00", end: "06:00" }, sales)).rejects.toThrow(/permission/i);
    await runCommand("set_brewery_quiet_hours", { installationId: inst.id, start: "21:00", end: "06:00" }, adminCtx);
    await runCommand("set_notification_preference", { reason: "submitted_order", enabled: true, quietHours: { start: "20:00", end: "09:00" } }, sales);

    const id = await submittedOrder();
    const occ = (await admin.from("notification_occurrences").select("id").eq("subject_id", id).single()).data!;
    // submit_order fanned out at wall-clock time; drop those rows so the scan's timing is what we observe
    await admin.from("notification_deliveries").delete().eq("occurrence_id", occ.id);
    await scan("2026-09-05T02:00:00Z"); // 22:00 local on 9/4
    const rows = (await admin.from("notification_deliveries").select("destination_id, next_attempt_at").eq("occurrence_id", occ.id)).data!;
    const byUser = Object.fromEntries(await Promise.all(rows.map(async (d) => [
      (await admin.from("notification_destinations").select("user_id").eq("id", d.destination_id).single()).data!.user_id, iso(d.next_attempt_at),
    ])));
    expect(byUser[adminCtx.userId]).toBe("2026-09-05T10:00:00.000Z"); // brewery window ends 06:00 local
    expect(byUser[sales.userId]).toBe("2026-09-05T13:00:00.000Z"); // personal window ends 09:00 local
    // Current dispatch policy uses the same precedence and retains a later
    // snooze/retry deadline instead of shortening it to the quiet release.
    const deliveries = (await admin.from("notification_deliveries").select("id, destination_id").eq("occurrence_id", occ.id)).data!;
    for (const d of deliveries) {
      const user = (await admin.from("notification_destinations").select("user_id").eq("id", d.destination_id).single()).data!.user_id;
      expect((await admin.from("notification_deliveries").update({ next_attempt_at: "2026-09-05T02:00:00Z" }).eq("id", d.id)).error).toBeNull();
      const context = await admin.rpc("get_chat_delivery_context", { p_delivery: d.id, p_now: "2026-09-05T02:30:00Z" });
      expect(context.error).toBeNull();
      assert(context.data !== null);
      assert(user !== null);
      expect(iso(context.data.quiet_release_at)).toBe(byUser[user]);
      expect((await admin.from("notification_deliveries").update({ next_attempt_at: "2026-09-06T16:00:00Z" }).eq("id", d.id)).error).toBeNull();
      const later = await admin.rpc("get_chat_delivery_context", { p_delivery: d.id, p_now: "2026-09-05T02:30:00Z" });
      expect(later.error).toBeNull();
      assert(later.data !== null);
      expect(iso(later.data.quiet_release_at)).toBe("2026-09-06T16:00:00.000Z");
    }
    await runCommand("set_brewery_quiet_hours", { installationId: inst.id, start: null, end: null }, adminCtx);
    await runCommand("set_notification_preference", { reason: "submitted_order", enabled: true, quietHours: null }, sales);
  });
});

describe("operations digest windows", () => {
  it("creates one morning and one midday occurrence per brewery-local day, recovering missed windows, for the private channel only", async () => {
    await expect(runCommand("set_notification_destination", { installationId: inst.id, externalDestinationId: "C-ops" }, sales)).rejects.toThrow(/permission/i);
    channel = await runCommand("set_notification_destination", { installationId: inst.id, externalDestinationId: "C-ops" }, adminCtx) as { id: string };
    const digests = async () => (await admin.from("notification_occurrences").select("semantic_key, due_at, state").eq("brewery_id", b.id).eq("reason", "operations_digest").order("semantic_key")).data!;

    expect((await scan("2026-09-05T11:00:00Z")).digests).toBe(0); // 07:00 local: nothing yet
    expect((await scan("2026-09-05T12:30:00Z")).digests).toBe(1); // 08:30 local: morning
    expect((await scan("2026-09-05T12:45:00Z")).digests).toBe(0); // same window: updated, not appended
    expect((await scan("2026-09-05T17:00:00Z")).digests).toBe(1); // 13:00 local: midday
    expect((await digests()).map((d) => [d.semantic_key, iso(d.due_at)])).toEqual([
      [`operations_digest:${channel.id}:2026-09-05:midday`, "2026-09-05T16:00:00.000Z"],
      [`operations_digest:${channel.id}:2026-09-05:morning`, "2026-09-05T12:00:00.000Z"],
    ]);
    expect((await scan("2026-09-06T18:00:00Z")).digests).toBe(2); // first scan of the next day recovers both windows
    const rows = await digests();
    expect(rows.filter((d) => d.semantic_key.includes("2026-09-05")).every((d) => d.state === "resolved")).toBe(true);
    const delivery = (await admin.from("notification_deliveries").select("destination_id, next_attempt_at").eq("semantic_key", `operations_digest:${channel.id}:2026-09-06:morning:${channel.id}`).single()).data!;
    expect(delivery.destination_id).toBe(channel.id);
    expect(iso(delivery.next_attempt_at)).toBe("2026-09-06T12:00:00.000Z");
  });
});

describe("delivery leasing", () => {
  it("leases with skip locked, caps the batch, requires the lease token for outcomes, and recovers expired leases", async () => {
    // The lease is one global worker queue, so drain everything due (other suites' rows included) first.
    await admin.from("notification_deliveries").update({ state: "terminal" }).in("state", ["queued", "retrying", "leased"]);
    const id = await submittedOrder();
    const occ = (await admin.from("notification_occurrences").select("id").eq("subject_id", id).single()).data!;
    const queued = (await admin.from("notification_deliveries").select("id").eq("occurrence_id", occ.id)).data!;
    expect(queued.length).toBe(2);

    const [a, c] = await Promise.all([lease(1), lease(1)]);
    expect(a.length + c.length).toBe(2);
    expect(a[0].id).not.toBe(c[0].id);
    expect(Object.keys(a[0]).sort()).toEqual(["attempt_count", "destination_id", "id", "installation_id", "lease_expires_at", "occurrence_id", "provider"]);
    expect(a[0].attempt_count).toBe(1);
    expect(await lease(1)).toEqual([]);

    const wrong = await admin.rpc("complete_chat_delivery", { p_delivery: a[0].id, p_lease: "2000-01-01T00:00:00Z", p_conversation_id: "D1", p_message_id: "m1" });
    expect(wrong.error?.message).toMatch(/lease/i);
    const ok = await admin.rpc("complete_chat_delivery", { p_delivery: a[0].id, p_lease: a[0].lease_expires_at, p_conversation_id: "D1", p_message_id: "m1" });
    expect(ok.error).toBeNull();
    const sent = (await admin.from("notification_deliveries").select().eq("id", a[0].id).single()).data!;
    expect(sent).toMatchObject({ state: "sent", provider_conversation_id: "D1", provider_message_id: "m1", lease_expires_at: null });
    expect(sent.sent_at).not.toBeNull();

    const retry = await admin.rpc("retry_chat_delivery", { p_delivery: c[0].id, p_lease: c[0].lease_expires_at, p_next_attempt_at: "2036-09-05T14:05:00Z", p_error_code: "rate_limited" });
    expect(retry.error).toBeNull();
    expect((await admin.from("notification_deliveries").select().eq("id", c[0].id).single()).data).toMatchObject({ state: "retrying", last_error_code: "rate_limited", lease_expires_at: null });
    expect(await lease(10, 60, "2036-09-05T14:04:00Z")).toEqual([]);
    const [again] = await lease(10, 60, "2036-09-05T14:06:00Z");
    expect(again.id).toBe(c[0].id);
    expect(again.attempt_count).toBe(2);

    // Crash: the lease expires and the next call recovers the row.
    const [recovered] = await lease(10, 60, "2036-09-05T14:10:00Z");
    expect(recovered.id).toBe(c[0].id);
    expect(recovered.attempt_count).toBe(3);
    const stop = await admin.rpc("suppress_chat_delivery", { p_delivery: recovered.id, p_lease: recovered.lease_expires_at, p_state: "terminal", p_error_code: "invalid_auth" });
    expect(stop.error).toBeNull();
    expect((await admin.from("notification_deliveries").select("state, last_error_code").eq("id", recovered.id).single()).data).toEqual({ state: "terminal", last_error_code: "invalid_auth" });

    const denied = await adminCtx.db.rpc("lease_chat_deliveries", { p_limit: 1, p_lease_seconds: 60, p_now: "2036-09-05T14:00:00Z" });
    expect(denied.error?.message).toMatch(/permission denied|not find the function/i);
  });
});

describe("multi-role notification union", () => {
  type TodaySubjectRow = { subject_id: string; reason: string };
  it("unions sales and warehouse Today, App Home, and deliveries once per destination, retaining live assignment checks", async () => {
    const mixed = await makeStaffCtx(b.id, ["sales", "warehouse"]);
    const other = await makeStaffCtx(b.id, ["sales", "warehouse"]);
    const destination = await linkWithDm(mixed);
    const otherDestination = await linkWithDm(other);
    const submitted = await submittedOrder();
    const pick = await submittedOrder();
    expect((await adminCtx.db.rpc("confirm_order", { p_order: pick, p_request_id: crypto.randomUUID() })).error).toBeNull();
    const shipment = await ins("shipments", { brewery_id: b.id, order_id: pick, created_by: adminCtx.userId });
    const route = await ins("routes", {
      brewery_id: b.id, name: "Union assignment", delivery_date: "2026-09-05",
      driver_user_id: mixed.userId, departed_at: "2026-09-05T12:00:00Z",
    });
    const stop = await ins("deliveries", { brewery_id: b.id, route_id: route.id, shipment_id: shipment.id, stop_no: 1 });
    await scan("2036-09-05T14:00:00Z");

    const today = await mixed.db.rpc("get_today_items", { p_brewery: b.id, p_now: "2036-09-05T14:00:00Z" });
    expect(today.error).toBeNull();
    for (const [subject, reason] of [[submitted, "submitted_order"], [pick, "pick_due"], [stop.id, "delivery_next"]]) {
      expect((today.data as TodaySubjectRow[] | null)?.filter((row) => row.subject_id === subject && row.reason === reason)).toHaveLength(1);
    }
    const otherToday = await other.db.rpc("get_today_items", { p_brewery: b.id, p_now: "2036-09-05T14:00:00Z" });
    expect(otherToday.error).toBeNull();
    expect((otherToday.data as TodaySubjectRow[] | null)?.some((row) => row.subject_id === stop.id)).toBe(false);
    const home = await admin.rpc("get_chat_home_items", {
      p_installation: inst.id, p_external_user_id: `U-${mixed.userId.slice(0, 8)}`,
    });
    expect(home.error).toBeNull();
    expect(home.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ subject_id: submitted, reason: "submitted_order" }),
      expect.objectContaining({ subject_id: pick, reason: "pick_due" }),
      expect.objectContaining({ subject_id: stop.id, reason: "delivery_next" }),
    ]));
    assert(Array.isArray(home.data));
    for (const subject of [submitted, pick, stop.id]) {
      expect(home.data.filter((item) => item !== null && typeof item === "object"
        && !Array.isArray(item) && item.subject_id === subject)).toHaveLength(1);
    }
    const otherHome = await admin.rpc("get_chat_home_items", {
      p_installation: inst.id, p_external_user_id: `U-${other.userId.slice(0, 8)}`,
    });
    expect(otherHome.error).toBeNull();
    expect(otherHome.data).not.toEqual(expect.arrayContaining([expect.objectContaining({ subject_id: stop.id })]));

    const occurrences = await admin.from("notification_occurrences").select("id, subject_id")
      .in("subject_id", [submitted, pick, stop.id]).eq("state", "active");
    expect(occurrences.error).toBeNull();
    const rows = await admin.from("notification_deliveries").select("id, occurrence_id, destination_id")
      .in("occurrence_id", occurrences.data!.map((row) => row.id));
    expect(rows.error).toBeNull();
    for (const occurrence of occurrences.data!) {
      expect(rows.data?.filter((row) => row.occurrence_id === occurrence.id && row.destination_id === destination.id)).toHaveLength(1);
    }
    const assigned = occurrences.data!.find((row) => row.subject_id === stop.id)!;
    expect(rows.data?.some((row) => row.occurrence_id === assigned.id && row.destination_id === otherDestination.id)).toBe(false);
    const assignedDelivery = rows.data!.find((row) => row.occurrence_id === assigned.id && row.destination_id === destination.id)!;
    await runCommand("snooze_notification", {
      deliveryId: assignedDelivery.id, until: new Date(Date.now() + 60_000).toISOString(),
    }, mixed);
    const eligible = await admin.rpc("get_chat_delivery_context", { p_delivery: assignedDelivery.id, p_now: "2036-09-05T14:00:00Z" });
    expect(eligible.error).toBeNull();
    expect(eligible.data).toMatchObject({ recipient_eligible: true });
    expect((await admin.from("brewery_users").update({ roles: ["sales"] })
      .eq("brewery_id", b.id).eq("user_id", mixed.userId)).error).toBeNull();
    const changedRoles = await admin.rpc("get_chat_delivery_context", { p_delivery: assignedDelivery.id, p_now: "2036-09-05T14:00:00Z" });
    expect(changedRoles.error).toBeNull();
    expect(changedRoles.data).toMatchObject({ recipient_eligible: false });
    expect((await admin.from("brewery_users").update({ roles: ["sales", "warehouse"] })
      .eq("brewery_id", b.id).eq("user_id", mixed.userId)).error).toBeNull();

    // One candidate can match both held roles without multiplying recipients.
    const submittedOccurrence = occurrences.data!.find((row) => row.subject_id === submitted)!;
    expect((await admin.from("notification_occurrences").update({
      payload: { recipient_roles: ["sales", "warehouse"] },
    }).eq("id", submittedOccurrence.id)).error).toBeNull();
    expect((await admin.from("notification_deliveries").delete().eq("occurrence_id", submittedOccurrence.id).eq("destination_id", destination.id)).error).toBeNull();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await admin.rpc("chat_fanout_deliveries", {
        p_brewery: b.id, p_now: "2036-09-05T14:00:00Z", p_occurrence: submittedOccurrence.id,
      })).error).toBeNull();
    }
    const deduplicated = await admin.from("notification_deliveries").select("id")
      .eq("occurrence_id", submittedOccurrence.id).eq("destination_id", destination.id);
    expect(deduplicated.error).toBeNull();
    expect(deduplicated.data).toHaveLength(1);

    expect((await admin.from("routes").update({ driver_user_id: other.userId }).eq("id", route.id)).error).toBeNull();
    const reassigned = await admin.rpc("get_chat_delivery_context", { p_delivery: assignedDelivery.id, p_now: "2036-09-05T14:00:00Z" });
    expect(reassigned.error).toBeNull();
    expect(reassigned.data).toMatchObject({ recipient_eligible: false });
    await expect(runCommand("snooze_notification", {
      deliveryId: assignedDelivery.id, until: new Date(Date.now() + 60_000).toISOString(),
    }, mixed)).rejects.toThrow(/permission/i);
  });
});

describe("work that comes back after it was finished", () => {
  const linked: Ctx[] = [];
  const dm = (ctx: Ctx) => `D-${ctx.userId.slice(0, 8)}`;
  const inbox = new Map<string, Map<string, "due" | "resolved" | "withdrawn">>();
  // How Slack refuses every call, and what else happens while it answers the next one to the last person linked.
  let refusal: { data: { error: string }; retryAfter?: number } | null = null;
  let duringCall: (() => Promise<unknown>) | null = null;
  const answer = () => { if (refusal) throw refusal; };
  const meanwhile = async (destinationId: string) => {
    if (destinationId !== dm(linked.at(-1)!)) return;
    const during = duringCall;
    duringCall = null;
    await during?.();
  };
  const transport: ChatProviderTransport = {
    validateDestination: async () => ({ ok: true }),
    send: async ({ destinationId, beforeRequest }) => {
      await beforeRequest?.();
      answer();
      const messages = inbox.get(destinationId) ?? new Map();
      const messageId = `m${messages.size + 1}`;
      inbox.set(destinationId, messages.set(messageId, "due"));
      await meanwhile(destinationId);
      return { conversationId: destinationId, messageId };
    },
    update: async ({ ref, resolved, notification, beforeRequest }) => {
      await beforeRequest?.();
      answer();
      inbox.get(ref.conversationId)!.set(ref.messageId, notification === null ? "withdrawn" : resolved ? "resolved" : "due");
      await meanwhile(ref.conversationId);
    },
    publishHome: async () => { throw new Error("unexpected provider publish"); },
  };
  const messages = (ctx: Ctx) => [...inbox.get(dm(ctx)) ?? []].map(([id, state]) => `${id} ${state}`);
  const ok = async (call: PromiseLike<{ error: unknown }>) => { expect((await call).error).toBeNull(); };

  // Each job run is an hour after the last, so leases, retries and snoozes are over by the next one.
  let clock = Date.parse("2036-09-05T14:00:00Z");
  const nextRun = () => new Date(clock += 3_600_000);
  const scanNow = () => scan(nextRun().toISOString());
  const deliver = () => runChatDeliveryBatch({ now: nextRun(), transport, db: admin });
  const tick = async () => { await scanNow(); await deliver(); };

  const orderToPick = async () => {
    const id = await submittedOrder();
    await ok(adminCtx.db.rpc("confirm_order", { p_order: id, p_request_id: crypto.randomUUID() }));
    return id;
  };
  const line = async (id: string) => (await admin.from("order_lines").select("id, qty_ordered").eq("order_id", id).single()).data!;
  const pickAll = async (id: string) => {
    const { id: lineId, qty_ordered } = await line(id);
    await ok(adminCtx.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: lineId, qty_picked: qty_ordered }], p_request_id: crypto.randomUUID() }));
  };
  /** Adds one to a picked order, which sends it back to be picked. */
  const raise = async (id: string) => {
    const { qty_ordered } = await line(id);
    await ok(adminCtx.db.rpc("adjust_order_lines", { p_order: id, p_expected_lines: orderLineBaseline(id), p_lines: [{ sku_id: skuId, qty: qty_ordered + 1 }], p_reason_code: "customer_request", p_reason: "customer raised", p_request_id: crypto.randomUUID() }));
  };
  const mute = (ctx: Ctx, muted: boolean) => runCommand("set_notification_preference", { reason: "pick_due", enabled: !muted }, ctx);
  const unlink = (ctx: Ctx) => sql(`select private.unlink_chat_identity('${inst.id}','${ctx.userId}')`);
  const relink = (ctx: Ctx) => ok(admin.from("chat_user_links").update({ state: "active" }).eq("user_id", ctx.userId));
  const reconnect = () => { refusal = null; return ok(admin.from("chat_installations").update({ state: "active" }).eq("id", inst.id)); };
  // Each test links people of its own, and starts with no work, message or other person waiting.
  const linkedWarehouse = async () => { const ctx = await makeStaffCtx(b.id, "warehouse"); await linkWithDm(ctx); linked.push(ctx); return ctx; };
  beforeEach(async () => {
    refusal = null;
    duringCall = null;
    linked.splice(0).forEach(unlink);
    await ok(admin.from("notification_deliveries").update({ state: "terminal" }).in("state", ["queued", "retrying", "leased"]));
    await ok(admin.from("orders").update({ status: "cancelled" }).eq("brewery_id", b.id).in("status", ["submitted", "confirmed"]));
  });

  const RATE_LIMITED = { data: { error: "ratelimited" }, retryAfter: 60 };
  const DISCONNECTED = { data: { error: "token_revoked" } };
  type Story = { picker: Ctx; finish: () => Promise<void>; comeBack: () => Promise<void>; snooze: () => Promise<unknown> };
  const mutedThenSnoozed = async (s: Story) => { await scanNow(); await mute(s.picker, true); await deliver(); await mute(s.picker, false); await s.snooze(); };
  // Every state a delivery can be in when its work comes back: the row's state, whether it holds a
  // message id and a resolved date, and what Slack shows. A message id means Slack shows a due message.
  // A state not listed cannot be reached; the chat notifications design says why.
  const STATES: { row: string; slack: "due" | "resolved" | "nothing"; how: string; reach: (s: Story) => Promise<unknown> }[] = [
    { row: "queued, id, resolved", slack: "due", how: "the Resolved update is waiting", reach: async (s) => { await tick(); await s.finish(); await scanNow(); } },
    { row: "queued, id, -", slack: "due", how: "it was snoozed", reach: async (s) => { await tick(); await s.snooze(); await s.finish(); await scanNow(); } },
    { row: "queued, id, -", slack: "due", how: "it finished twice before the worker ran", reach: async (s) => { await tick(); await s.finish(); await scanNow(); await s.comeBack(); await scanNow(); await s.finish(); await scanNow(); } },
    { row: "queued, id, resolved", slack: "due", how: "it was snoozed again after a mute", reach: async (s) => { await tick(); await s.snooze(); await mute(s.picker, true); await deliver(); await mute(s.picker, false); await s.snooze(); await deliver(); await s.finish(); await scanNow(); } },
    { row: "queued, no id, -", slack: "nothing", how: "it finished and came back before the first send and between scans", reach: async (s) => { await scanNow(); await s.finish(); } },
    { row: "queued, no id, resolved", slack: "nothing", how: "it was muted before the first send, then snoozed", reach: async (s) => { await mutedThenSnoozed(s); await s.finish(); } },
    { row: "leased, id, resolved", slack: "due", how: "a worker died holding the Resolved update", reach: async (s) => { await tick(); await s.finish(); await scanNow(); await lease(100, 60, nextRun().toISOString()); } },
    { row: "leased, id, -", slack: "due", how: "a worker died holding a snoozed one", reach: async (s) => { await tick(); await s.snooze(); await s.finish(); await scanNow(); await lease(100, 60, nextRun().toISOString()); } },
    { row: "leased, no id, -", slack: "nothing", how: "a worker died before the first send", reach: async (s) => { await scanNow(); await lease(100, 60, nextRun().toISOString()); await s.finish(); await scanNow(); } },
    { row: "leased, no id, resolved", slack: "nothing", how: "a worker died holding one that was muted, then snoozed", reach: async (s) => { await mutedThenSnoozed(s); await lease(100, 60, nextRun().toISOString()); await s.finish(); } },
    { row: "retrying, id, resolved", slack: "due", how: "Slack was busy for the Resolved update", reach: async (s) => { await tick(); await s.finish(); refusal = RATE_LIMITED; await tick(); refusal = null; } },
    { row: "retrying, id, -", slack: "due", how: "Slack was busy for a snoozed one", reach: async (s) => { await tick(); await s.snooze(); await s.finish(); refusal = RATE_LIMITED; await tick(); refusal = null; } },
    { row: "retrying, no id, -", slack: "nothing", how: "Slack was busy for the first send, between scans", reach: async (s) => { refusal = RATE_LIMITED; await tick(); refusal = null; await s.finish(); } },
    { row: "retrying, no id, resolved", slack: "nothing", how: "Slack was busy for one that was muted, then snoozed", reach: async (s) => { await mutedThenSnoozed(s); refusal = RATE_LIMITED; await deliver(); refusal = null; await s.finish(); } },
    { row: "sent, id, -", slack: "due", how: "it finished and came back between scans", reach: async (s) => { await tick(); await s.finish(); } },
    { row: "sent, id, -", slack: "due", how: "it finished while the first message was going out", reach: async (s) => { await scanNow(); duringCall = async () => { await s.finish(); await scanNow(); }; await deliver(); } },
    { row: "updated, no id, resolved", slack: "resolved", how: "the Resolved update went out", reach: async (s) => { await tick(); await s.finish(); await tick(); } },
    { row: "updated, no id, resolved", slack: "resolved", how: "a snoozed one was resolved", reach: async (s) => { await tick(); await s.snooze(); await s.finish(); await tick(); } },
    { row: "updated, no id, resolved", slack: "resolved", how: "a snoozed one was resolved before any scan saw it finished", reach: async (s) => { await tick(); await s.snooze(); await s.finish(); await deliver(); } },
    { row: "updated, no id, resolved", slack: "resolved", how: "it came back while the Resolved update was going out", reach: async (s) => { await tick(); await s.finish(); await scanNow(); duringCall = async () => { await s.comeBack(); await scanNow(); }; await deliver(); } },
    { row: "updated, id, -", slack: "due", how: "a snoozed one was shown again, and it finished and came back between scans", reach: async (s) => { await tick(); await s.snooze(); await deliver(); await s.finish(); } },
    { row: "updated, id, -", slack: "due", how: "it finished while a snoozed one was being shown again", reach: async (s) => { await tick(); await s.snooze(); duringCall = async () => { await s.finish(); await scanNow(); }; await deliver(); } },
    { row: "suppressed, id, resolved", slack: "due", how: "the reason was muted meanwhile", reach: async (s) => { await tick(); await mute(s.picker, true); await s.finish(); await tick(); await mute(s.picker, false); } },
    { row: "suppressed, id, -", slack: "due", how: "Slack was unlinked and linked again after a snooze", reach: async (s) => { await tick(); await s.snooze(); unlink(s.picker); await s.finish(); await tick(); await relink(s.picker); } },
    { row: "suppressed, no id, resolved", slack: "nothing", how: "it finished before the first send", reach: async (s) => { await scanNow(); await s.finish(); await scanNow(); } },
    { row: "suppressed, no id, resolved", slack: "nothing", how: "the worker found it finished before any scan did", reach: async (s) => { await scanNow(); await s.finish(); await deliver(); } },
    { row: "suppressed, no id, -", slack: "nothing", how: "Slack was unlinked before the first send and linked again", reach: async (s) => { await scanNow(); unlink(s.picker); await s.finish(); await scanNow(); await relink(s.picker); } },
    { row: "terminal, id, resolved", slack: "due", how: "Slack was disconnected for the Resolved update", reach: async (s) => { await tick(); await s.finish(); refusal = DISCONNECTED; await tick(); await reconnect(); } },
    { row: "terminal, no id, resolved", slack: "nothing", how: "Slack was disconnected for the first send", reach: async (s) => { refusal = DISCONNECTED; await tick(); await reconnect(); await s.finish(); await scanNow(); } },
  ];

  it.each(STATES)("$row; Slack shows $slack because $how", async ({ row, slack, reach }) => {
    const picker = await linkedWarehouse();
    const id = await orderToPick();
    const delivery = async () => (await admin.from("notification_deliveries")
      .select("id, state, provider_message_id, resolved_at, notification_occurrences!inner(subject_id, reason), notification_destinations!inner(user_id)")
      .eq("notification_occurrences.subject_id", id).eq("notification_occurrences.reason", "pick_due")
      .eq("notification_destinations.user_id", picker.userId).single().throwOnError()).data;
    const snooze = async () => runCommand("snooze_notification", { deliveryId: (await delivery()).id, until: new Date(Date.now() + 3_600_000).toISOString() }, picker);
    await reach({ picker, finish: () => pickAll(id), comeBack: () => raise(id), snooze });
    const before = await delivery();
    const shown = messages(picker);

    if ((await admin.from("orders").select("status").eq("id", id).single()).data!.status === "picked") await raise(id);
    await tick();
    await tick();
    expect(messages(picker)).toEqual(slack === "resolved" ? ["m1 resolved", "m2 due"] : ["m1 due"]);
    await pickAll(id);
    await tick();
    await tick();
    expect(messages(picker)).toEqual(slack === "resolved" ? ["m1 resolved", "m2 resolved"] : ["m1 resolved"]);

    expect(shown).toEqual(slack === "nothing" ? [] : [`m1 ${slack}`]);
    expect(`${before.state}, ${before.provider_message_id ? "id" : "no id"}, ${before.resolved_at ? "resolved" : "-"}`).toBe(row);
  });

  const repair = readFileSync(new URL("../supabase/migrations/20261230180411_distinguish_resolved_slack_edits.sql", import.meta.url), "utf8");
  it("posts again after a legacy Resolved edit but keeps active and pending message references", async () => {
    const picker = await linkedWarehouse();
    const [destination] = sql(`select id from notification_destinations where user_id='${picker.userId}'`);
    const finished = await orderToPick();
    await tick();
    await pickAll(finished);
    await tick();
    expect(messages(picker)).toEqual(["m1 resolved"]);

    const pending = await orderToPick();
    await tick();
    const active = await orderToPick();
    await tick();
    await pickAll(pending);
    await scanNow();

    // Legacy completion kept both IDs and any earlier resolution date, even on a due edit.
    expect(sql(`update notification_deliveries d set provider_conversation_id='${dm(picker)}', provider_message_id='m1'
         from notification_occurrences o where d.occurrence_id=o.id and o.subject_id='${finished}' and d.state='updated'
           and d.destination_id='${destination}'
         returning d.provider_message_id;
         update notification_deliveries d set state='updated', resolved_at=o.updated_at - interval '1 hour',
           updated_at=o.updated_at + interval '1 minute'
         from notification_occurrences o where d.occurrence_id=o.id and o.subject_id='${active}' and d.state='sent'
           and d.destination_id='${destination}';
         ${repair}`, true)).toEqual(["m1"]);
    expect(sql(`select o.subject_id, d.state, d.provider_conversation_id, d.provider_message_id
      from notification_deliveries d join notification_occurrences o on o.id=d.occurrence_id
      where o.subject_id in ('${finished}','${pending}','${active}') and o.reason='pick_due'
        and d.destination_id='${destination}'
      order by d.provider_message_id nulls first`)).toEqual([
      `${finished}|updated||`, `${pending}|queued|${dm(picker)}|m2`, `${active}|updated|${dm(picker)}|m3`,
    ]);
    const [deliveryId] = sql(`select id from notification_deliveries where destination_id='${destination}' and provider_message_id='m3'`);
    await runCommand("snooze_notification", { deliveryId, until: new Date(Date.now() + 3_600_000).toISOString() }, picker);
    await raise(finished);
    await tick();
    await tick();
    expect(messages(picker)).toEqual(["m1 resolved", "m2 resolved", "m3 due", "m4 due"]);
    await pickAll(active);
    await tick();
    expect(messages(picker)).toEqual(["m1 resolved", "m2 resolved", "m3 resolved", "m4 due"]);
  });

  it("distinguishes an edit before reactivation from one before resolution, preserving ties", async () => {
    const picker = await linkedWarehouse();
    const id = await orderToPick();
    await tick();
    const due = `${dm(picker)}|m1`;
    for (const [state, seconds, marked, expected] of [
      ["active", -1, true, "|"],
      ["active", -1, false, due],
      ["active", 0, true, due],
      ["resolved", -1, true, due],
      ["resolved", 0, true, due],
    ] as const) {
      expect(sql(`begin;
        update notification_occurrences set state='${state}', updated_at=now()
          where subject_id='${id}' and reason='pick_due';
        update notification_deliveries set state='updated', resolved_at=case when ${marked} then now() - interval '1 hour' end,
          updated_at=now() + interval '${seconds} seconds' where provider_conversation_id='${dm(picker)}';
        ${repair}
        select d.provider_conversation_id, d.provider_message_id from notification_deliveries d
          join notification_occurrences o on o.id=d.occurrence_id
          join notification_destinations dst on dst.id=d.destination_id
          where o.subject_id='${id}' and o.reason='pick_due' and dst.user_id='${picker.userId}';
        rollback;`, true)).toEqual([expected]);
    }
  });

  const guard = readFileSync(new URL("../supabase/migrations/20261231015538_guard_legacy_slack_edits.sql", import.meta.url), "utf8");
  const holdLostEdits = guard.slice(0, guard.indexOf(";") + 1);

  it.each(["updated", "queued"])("holds a lost due edit through snooze and retention until reopening: %s", async (state) => {
    const picker = await linkedWarehouse();
    const id = await orderToPick();
    await tick();
    const [deliveryId] = sql(`select id from notification_deliveries where provider_conversation_id='${dm(picker)}'`);
    const snooze = () => runCommand("snooze_notification", { deliveryId, until: new Date(Date.now() + 3_600_000).toISOString() }, picker);

    // ab543b8c reactivated only the occurrence. Use its actual upsert in a
    // session-local function so no other test ever sees the legacy code.
    const baseline = readFileSync(new URL("../supabase/migrations/00001_baseline.sql", import.meta.url), "utf8");
    const upsert = baseline.match(/create function chat_upsert_occurrences[^]*?end \$\$;/)![0];
    const reopen = async () => {
      await raise(id);
      sql(`${upsert.replace("function chat_upsert_occurrences", "function pg_temp.chat_upsert_occurrences")}
        select pg_temp.chat_upsert_occurrences('${b.id}','${nextRun().toISOString()}','${id}')`);
    };
    await pickAll(id);
    // Use the actual scan time for the legacy marker, not the future lease clock.
    await scan(new Date().toISOString());
    const [marked] = sql(`select resolved_at from notification_deliveries where id='${deliveryId}' and state='queued'`);
    await reopen();
    await deliver();
    // The old completion kept the previous marker even when the edit said due.
    sql(`update notification_deliveries set resolved_at='${marked}' where id='${deliveryId}'`);
    await pickAll(id);
    await scanNow();
    await reopen();
    expect(messages(picker)).toEqual(["m1 due"]);
    sql(repair);
    expect(sql(`select state,provider_conversation_id,provider_message_id from notification_deliveries where id='${deliveryId}'`)).toEqual(["updated||"]);
    if (state === "queued") await snooze();
    sql(holdLostEdits);
    await deliver();
    await snooze();
    await deliver();
    expect(messages(picker)).toEqual(["m1 due"]);

    sql(`update notification_deliveries set created_at=now()-interval '91 days' where id='${deliveryId}'`);
    await ok(admin.rpc("prune_chat_integration_logs", {}));
    await tick();
    expect(messages(picker)).toEqual(["m1 due"]);
    await pickAll(id);
    await tick();
    await raise(id);
    await tick();
    expect(messages(picker)).toEqual(["m1 due", "m2 due"]);
  });

  it.each(["muted", "disconnected"])("keeps a snooze after the current worker was %s on return", async (reason) => {
    const picker = await linkedWarehouse();
    const id = await orderToPick();
    await tick();
    const [deliveryId] = sql(`select id from notification_deliveries where provider_conversation_id='${dm(picker)}'`);
    await pickAll(id);
    await tick();
    await raise(id);
    if (reason === "muted") await mute(picker, true);
    else refusal = DISCONNECTED;
    await tick();
    expect(messages(picker)).toEqual(["m1 resolved"]);
    if (reason === "muted") await mute(picker, false);
    else await reconnect();
    await runCommand("snooze_notification", { deliveryId, until: new Date(Date.now() + 3_600_000).toISOString() }, picker);
    sql(holdLostEdits);
    await tick();
    expect(messages(picker)).toEqual(["m1 resolved", "m2 due"]);
  });

  it("does not cut a snooze short when the work comes back", async () => {
    const picker = await linkedWarehouse();
    const id = await orderToPick();
    await tick();
    const delivery = async () => (await admin.from("notification_deliveries").select("id, next_attempt_at, notification_destinations!inner(user_id)")
      .eq("notification_destinations.user_id", picker.userId).single().throwOnError()).data;
    await runCommand("snooze_notification", { deliveryId: (await delivery()).id, until: new Date(Date.now() + 3_600_000).toISOString() }, picker);
    const { next_attempt_at: snoozedUntil } = await delivery();
    await pickAll(id);
    await scan(new Date().toISOString());
    await raise(id);
    await scan(new Date().toISOString());
    expect((await delivery()).next_attempt_at).toBe(snoozedUntil);
  });

  it("words the new message for the work as it is now", async () => {
    const picker = await linkedWarehouse();
    const id = await orderToPick();
    await tick();
    await pickAll(id);
    await tick();
    await raise(id);
    const send = vi.spyOn(transport, "send");
    await tick();
    const sent = send.mock.calls.map(([message]) => message).filter((message) => message.destinationId === dm(picker));
    send.mockRestore();
    expect(sent.map((message) => message.notification.detail)).toEqual(["pick due · ships Sep 5, 2026 · changed after pick"]);
  });
  it("sends nothing new to a person who muted the reason or unlinked Slack since", async () => {
    const [muted, unlinked] = [await linkedWarehouse(), await linkedWarehouse()];
    const id = await orderToPick();
    await tick();
    await pickAll(id);
    await tick();
    await runCommand("set_notification_preference", { reason: "pick_due", enabled: false }, muted);
    unlink(unlinked);
    await raise(id);
    await tick();
    expect(messages(muted)).toEqual(["m1 resolved"]);
    expect(messages(unlinked)).toEqual(["m1 resolved"]);
  });
  async function driverSwap() {
    const [first, second] = [await linkedWarehouse(), await linkedWarehouse()];
    const id = await orderToPick();
    await pickAll(id);
    const shipment = await ins("shipments", { brewery_id: b.id, order_id: id, created_by: adminCtx.userId });
    const route = await ins("routes", { brewery_id: b.id, name: "Driver swap", delivery_date: "2026-09-05", driver_user_id: first.userId, departed_at: "2026-09-05T12:00:00Z" });
    const stop = await ins("deliveries", { brewery_id: b.id, route_id: route.id, shipment_id: shipment.id, stop_no: 1 });
    const assign = (ctx: Ctx) => ok(admin.from("routes").update({ driver_user_id: ctx.userId }).eq("id", route.id));
    return { first, second, assign, route, stop, shipment };
  }

  it("withdraws a stop left for later and alerts the driver of its new route", async () => {
    const { first, second, route, stop, shipment } = await driverSwap();
    await tick();
    expect(messages(first)).toEqual(["m1 due"]);

    await runCommand("leave_delivery_for_later", { routeId: route.id, deliveryId: stop.id }, first);
    await tick();
    expect(messages(first)).toEqual(["m1 withdrawn"]);
    expect(messages(second)).toEqual([]);

    const { routeId } = await runCommand("save_route", {
      deliveryDate: "2026-09-06", driverUserId: second.userId, stops: [{ shipmentId: shipment.id, stopNo: 1 }],
    }, adminCtx) as { routeId: string };
    await runCommand("depart_route", { routeId }, second);
    await tick();
    expect(messages(first)).toEqual(["m1 withdrawn"]);
    expect(messages(second)).toEqual(["m1 due"]);
  });

  it("withdraws only the old driver's message and alerts them again when the stop returns", async () => {
    const { first, second, assign, route } = await driverSwap();
    await tick();
    expect(messages(first)).toEqual(["m1 due"]);
    await assign(second);
    await tick();
    expect(messages(first)).toEqual(["m1 withdrawn"]);
    expect(messages(second)).toEqual(["m1 due"]);
    // A channel digest can fall due on the same scan. Neither driver should get another write.
    const edits = vi.spyOn(transport, "update");
    await tick();
    const edited = edits.mock.calls.map(([input]) => input.ref.conversationId);
    edits.mockRestore();
    expect(edited).not.toContain(dm(first));
    expect(edited).not.toContain(dm(second));
    expect(messages(first)).toEqual(["m1 withdrawn"]);
    expect(messages(second)).toEqual(["m1 due"]);
    await assign(first);
    await tick();
    await tick();
    expect(messages(first)).toEqual(["m1 withdrawn", "m2 due"]);
    expect(messages(second)).toEqual(["m1 withdrawn"]);
    await ok(admin.from("routes").update({ returned_at: "2026-09-05T20:00:00Z" }).eq("id", route.id));
    await tick();
    expect(messages(first)).toEqual(["m1 withdrawn", "m2 resolved"]);
  });

  it("keeps the current message due if the driver changes back before the worker runs", async () => {
    const { first, second, assign } = await driverSwap();
    await tick();
    await assign(second);
    await scanNow();
    await assign(first);
    await deliver();
    expect(messages(first)).toEqual(["m1 due"]);
    expect(messages(second)).toEqual([]);
    await tick();
    expect(messages(first)).toEqual(["m1 due"]);
  });

  it("cancels a withdrawal if the driver changes back during credential lookup", async () => {
    const { first, second, assign } = await driverSwap();
    await tick();
    await assign(second);
    await scanNow();
    const update = transport.update;
    const delayed = vi.spyOn(transport, "update").mockImplementation(async input => {
      if (input.ref.conversationId === dm(first)) await assign(first);
      await update(input);
    });
    try {
      expect(await deliver()).toMatchObject({ retried: 1 });
    } finally {
      delayed.mockRestore();
    }
    expect(messages(first)).toEqual(["m1 due"]);
    await tick();
    expect(messages(first)).toEqual(["m1 due"]);
  });

  it("retries the same withdrawal after a rate limit", async () => {
    const { first, second, assign } = await driverSwap();
    await tick();
    await assign(second);
    refusal = RATE_LIMITED;
    await tick();
    refusal = null;
    expect(messages(first)).toEqual(["m1 due"]);
    await tick();
    expect(messages(first)).toEqual(["m1 withdrawn"]);
    expect(messages(second)).toEqual(["m1 due"]);
  });

  it.each(["unsent", "unlinked", "relinked", "muted"])("does not withdraw a %s reminder", async (kind) => {
    const { first, second, assign } = await driverSwap();
    await scanNow();
    if (kind !== "unsent") await deliver();
    if (kind === "unlinked" || kind === "relinked") unlink(first);
    if (kind === "relinked") await ok(admin.from("chat_user_links").update({
      state: "active", linked_at: nextRun().toISOString(), external_user_id: "U-relinked",
    }).eq("user_id", first.userId));
    if (kind === "muted") await runCommand("set_notification_preference", { reason: "delivery_next", enabled: false }, first);
    await assign(second);
    await tick();
    expect(messages(first)).toEqual(kind === "unsent" ? [] : ["m1 due"]);
    expect(messages(second)).toEqual(["m1 due"]);
  });
});

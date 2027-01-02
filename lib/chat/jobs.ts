import type { Database, Json } from "@/lib/supabase/database";
// lib/chat/jobs.ts — the chat internal-job owner: the only module outside
// lib/commands/invites.ts allowed to construct the service-role client
// (ARCHITECTURE.md iron rule 4, explicit allowlist). It serves provider
// webhooks and scheduled jobs where no user exists, calls only the named
// service_role chat RPCs, never ordinary domain commands, and never mints a
// user token. Delivery orchestration (scan/lease/deliver/cleanup) lands here
// in the worker task.
import type pg from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { readAppUrl } from "@/lib/env/server-parser";
import { sha256 } from "@/lib/hash";
import { isUuid } from "@/lib/uuid";
import { CommandError, unwrap, type Ctx, type StaffRole } from "@/lib/commands/registry";
import { paced } from "@/lib/chat/pacing";
import { assertPortableNotification, NOTIFICATION_REASON_LABEL, PERSONAL_NOTIFICATION_REASONS, type NotificationReason, type PortableNotification, type Occurrence } from "./contracts";
import type { ChatProviderTransport, ProviderMessageRef } from "./provider";
import { issueChatLinkProof } from "./linking";
import { chatStatePool, chatLifecycleClient } from "./state";
import { SlackTransport, classifySlackError } from "./slack-transport";
import { slackClientFor, slackPrivateChannels, slackUserDisplayName } from "./slack-adapter";

let client: SupabaseClient<Database> | undefined;
export function serviceClient(): SupabaseClient<Database> {
  client ??= createAdminClient();
  return client;
}

export function enqueueSlackMessage(breweryId: string, message: { channel: string; user: string; text: string; ts: string; thread_ts?: string }, signal: AbortSignal) {
  return unwrap(serviceClient().rpc("enqueue_slack_message", {
    p_brewery: breweryId, p_channel: message.channel, p_ts: message.ts, p_thread: message.thread_ts ?? message.ts,
    p_user: message.user, p_text: message.text, p_team: process.env.SLACK_MGR_TEAM_ID,
  }).abortSignal(signal));
}

/** Attest to the registry's role gate, not to a reviewer. Only the agent's
 * authenticated insert can consume this permit; the tool never receives it. */
export function prepareSlackProposal(ctx: Ctx, command: string, roles: readonly StaffRole[], message?: string, run?: string) {
  return unwrap(serviceClient().rpc("prepare_slack_proposal", {
    p_brewery: ctx.breweryId, p_actor: ctx.userId, p_client: ctx.agent!.clientId, p_command: command,
    p_roles: roles as StaffRole[], p_message: message ?? null, p_run: run ?? null,
  }));
}

export function finishSlackPost(id: string, ts: string) {
  return unwrap(serviceClient().rpc("finish_slack_post", { p_id: id, p_ts: ts }));
}

export function reserveSlackOutcome(proposalId: string, outcome: string) {
  return unwrap(serviceClient().rpc("reserve_slack_outcome", { p_proposal: proposalId, p_lead: outcome }));
}

export function reserveSlackRunNotice(runId: string, text: string) {
  return unwrap(serviceClient().rpc("reserve_slack_run_notice", { p_run: runId, p_text: text }));
}

export function countUnansweredSlackRequests(breweryId: string) {
  return unwrap(serviceClient().rpc("count_unanswered_slack_requests", { p_brewery: breweryId }));
}

export function claimSlackRun(breweryId: string, thread?: string) {
  return unwrap(serviceClient().rpc("claim_slack_run", { p_brewery: breweryId, p_thread: thread }));
}

export function claimSlackRoutine(breweryId: string, thread?: string) {
  return unwrap(serviceClient().rpc("claim_slack_routine", { p_brewery: breweryId, p_thread: thread }));
}

export function recordSlackRun(id: string, event?: Record<string, unknown>, status?: "completed" | "failed") {
  return unwrap(serviceClient().rpc("record_slack_run", { p_id: id, p_event: event as Json, p_status: status }));
}

export function leaseSlackGrant(breweryId: string, seedHash: string) {
  return unwrap(serviceClient().rpc("lease_slack_grant", { p_brewery: breweryId, p_seed: seedHash }));
}

export function saveSlackGrant(breweryId: string, lease: string, accessToken: string, refreshToken: string, expiresIn: number) {
  return unwrap(serviceClient().rpc("save_slack_grant", {
    p_brewery: breweryId, p_lease: lease, p_access: accessToken, p_refresh: refreshToken, p_seconds: expiresIn,
  }));
}

export function slackTransport() {
  return new SlackTransport(slackClientFor, { mgrBaseUrl: readAppUrl() });
}

type SlackEventBody = {
  type?: string; team_id?: string; event_id?: string;
  event?: { type?: string; user?: string; tab?: string };
};

// Records a durable receipt for a Slack event whose transport authenticity the
// Chat SDK already verified. Only Home-tab App Home opens are recorded now;
// the worker claims pending receipts and publishes the view. Returns null when
// nothing needed recording. Throws when the receipt could not be recorded so
// the route can answer with a retryable failure.
export async function recordSlackCallback(rawBody: string): Promise<{ receiptId: string | null; duplicate: boolean } | null> {
  let body: SlackEventBody;
  try { body = JSON.parse(rawBody) as SlackEventBody; } catch { return null; }
  if (body.type !== "event_callback" || body.event?.type !== "app_home_opened") return null;
  if ((body.event.tab ?? "home") !== "home") return null;
  if (!body.team_id || !body.event_id || !body.event.user) return null;
  const result = await unwrap(serviceClient().rpc("record_chat_callback_receipt", {
    p_provider: "slack",
    p_external_installation_id: body.team_id,
    p_callback_id: body.event_id,
    p_callback_kind: "app_home_opened",
    p_external_user_id: body.event.user,
    p_payload_hash: sha256(rawBody),
  })) as { receipt_id: string | null; duplicate: boolean } | null;
  if (!result) return null; // no active installation for that workspace: ignore
  return { receiptId: result.receipt_id, duplicate: result.duplicate };
}

// ---------------------------------------------------------------- worker orchestration

export type { Occurrence } from "./contracts";
export type DeliveryContext = {
  delivery: { id: string; state: string; attempt_count: number; provider_conversation_id: string | null; provider_message_id: string | null; resolved_at: string | null };
  occurrence: Occurrence;
  destination: { id: string; kind: "personal" | "private_channel"; external_destination_id: string; state: string; user_id: string | null };
  installation: { id: string; state: string; external_installation_id: string; provider: string; brewery_id: string };
  link_active: boolean;
  source_current: boolean;
  recipient_eligible: boolean;
  can_withdraw: boolean;
  external_user_id: string | null;
  preference_enabled: boolean;
  counts: Record<string, number> | null;
  quiet_release_at: string | null;
};
type Lease = { id: string; occurrence_id: string; destination_id: string; installation_id: string; provider: string; lease_expires_at: string; attempt_count: number };
type Deps = { db?: SupabaseClient<Database>; transport?: ChatProviderTransport; now?: Date };

const OWNER: Record<NotificationReason, PortableNotification["ownerClass"]> = {
  submitted_order: "sales", pick_due: "warehouse", restock_due: "warehouse", delivery_next: "driver", fermentation_reading_overdue: "brewer", invoice_question: "sales", operations_digest: "team",
};
const DIGEST_LINES: [NotificationReason, string][] = [
  ["submitted_order", "Submitted orders"], ["pick_due", "Picks due"], ["restock_due", "Restocks due"], ["delivery_next", "Assigned deliveries"], ["fermentation_reading_overdue", "Fermentation readings"], ["invoice_question", "Buyer questions"],
];
const REAUTH_CODES = new Set(["invalid_auth", "token_revoked", "account_inactive", "token_expired", "not_authed"]);

export function toNotification(o: Occurrence): PortableNotification {
  const n: PortableNotification = {
    reason: o.reason, urgency: o.urgency,
    subject: { type: o.subject_type, id: o.subject_id, safeLabel: o.payload.safe_label },
    title: NOTIFICATION_REASON_LABEL[o.reason], detail: o.payload.detail, dueAt: o.due_at, ownerClass: OWNER[o.reason], resolutionKey: o.semantic_key,
    actions: [{ id: "open_mgr", label: "Open in MGR", url: o.payload.href, enabled: true }],
  };
  assertPortableNotification(n);
  return n;
}

function digestNotification(ctx: DeliveryContext): PortableNotification {
  const counts = ctx.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + Number(b), 0);
  const window = ctx.occurrence.payload.window === "midday" ? "Midday" : "Morning";
  return {
    reason: "operations_digest", urgency: "normal",
    subject: { type: "digest", id: ctx.destination.id, safeLabel: `${window} operations · ${total} waiting` },
    title: "Unresolved work", detail: DIGEST_LINES.map(([r, label]) => `${label}: ${Number(counts[r] ?? 0)}`).join("\n"),
    dueAt: ctx.occurrence.due_at, ownerClass: "team", resolutionKey: ctx.occurrence.semantic_key,
    actions: [{ id: "open_mgr", label: "Open my MGR work", url: "/", enabled: true }],
  };
}

export const backoffMs = (attempt: number) => Math.min(3600, 2 ** Math.min(attempt, 10)) * 1000 * (1 + Math.random() * 0.25);


export async function runChatScan({ now = new Date(), db = serviceClient() }: Deps = {}) {
  const targets = (await unwrap(db.rpc("list_chat_scan_targets"))) as string[];
  for (const brewery of targets) {
    await unwrap(db.rpc("scan_chat_notification_occurrences", { p_brewery: brewery, p_now: now.toISOString() }));
  }
  return { breweries: targets.length };
}

// App Home opens: publish the link screen (issuing a fresh single-use proof)
// or, for an actively linked user, a fresh scan's current active items.
export async function runChatCallbackBatch({ limit = 25, now = new Date(), db = serviceClient(), transport = slackTransport(), userDisplayName = slackUserDisplayName }: Deps & { limit?: number; userDisplayName?: typeof slackUserDisplayName } = {}) {
  const claimed = (await unwrap(db.rpc("claim_chat_callback_receipts", { p_limit: limit, p_now: now.toISOString() }))) as
    { id: string; brewery_id: string; installation_id: string; external_installation_id: string; external_user_id: string; callback_kind: string }[];
  let processed = 0, failed = 0;
  for (const r of claimed) {
    const done = (disposition: "processed" | "ignored" | "failed", code: string | null = null) =>
      unwrap(db.rpc("complete_chat_callback_receipt", { p_receipt: r.id, p_disposition: disposition, p_error_code: code }));
    try {
      if (r.callback_kind !== "app_home_opened" || !r.external_user_id) { await done("ignored"); continue; }
      const items = (await unwrap(db.rpc("get_chat_home_items", { p_installation: r.installation_id, p_external_user_id: r.external_user_id }))) as Occurrence[] | null;
      if (items === null) {
        const name = await userDisplayName(r.external_installation_id, r.external_user_id);
        const proof = await issueChatLinkProof(db, r.installation_id, r.external_user_id, name);
        await transport.publishHome({ installationId: r.external_installation_id, externalUserId: r.external_user_id, items: [], linkUrl: proof.url });
      } else {
        await unwrap(db.rpc("scan_chat_notification_occurrences", { p_brewery: r.brewery_id, p_now: now.toISOString() }));
        const fresh = ((await unwrap(db.rpc("get_chat_home_items", { p_installation: r.installation_id, p_external_user_id: r.external_user_id }))) as Occurrence[] | null) ?? [];
        await transport.publishHome({ installationId: r.external_installation_id, externalUserId: r.external_user_id, items: fresh.map(toNotification), intents: await homeIntents(db, r.installation_id, r.external_user_id) });
      }
      await done("processed"); processed++;
    } catch (e) {
      const classified = classifySlackError(e);
      console.error(`chat callback receipt ${r.id} failed (${classified.code}):`, e instanceof Error ? e.message : e);
      await done("failed", classified.code).catch((completionError) => {
        console.error(`chat callback receipt ${r.id} could not be marked failed:`, completionError instanceof Error ? completionError.message : completionError);
      });
      failed++;
    }
  }
  return { processed, failed };
}

// How much lease must remain before a row is worked on or a provider call
// starts. It covers the pacing wait (at most 1s) plus about 4s of provider
// round-trip. Once a lease lapses, the next lease call hands the row to
// another worker, so a send after that point posts the message twice (#1158).
// The Slack client times a call out at 3 s and never retries or waits out a
// 429 inside it (slack-adapter.ts, #1247), so a send ends inside the margin.
// A send Slack accepted but answered too late is retried: the remaining
// accepted duplicate window (spec §20). A skipped row is re-leased by a later
// batch with `attempt_count + 1`, which lengthens its backoff after a real
// failure.
const LEASE_SAFETY_MS = 5_000;

// Leases due deliveries, re-checks everything from server state, then sends or
// updates. Persists only provider ids and redacted codes. Provider-send and
// destination-validation failures are classified and retried; a failure to
// record an outcome is logged and never resends or aborts the rest of the
// batch. One lease call
// stamps every row with the same expiry, so once the lease is nearly spent the
// batch stops; the rows it did not reach are left untouched and counted as
// `expired`.
export async function runChatDeliveryBatch({ limit = 50, now = new Date(), db = serviceClient(), transport = slackTransport() }: Deps & { limit?: number } = {}) {
  // lease_expires_at is on the `now` clock, which a caller may pin. Translate
  // the wall time spent since just before the lease call onto that clock.
  const startedAt = Date.now();
  const leased = (await unwrap(db.rpc("lease_chat_deliveries", { p_limit: limit, p_lease_seconds: 60, p_now: now.toISOString() }))) as Lease[];
  const currentTime = () => now.getTime() + Date.now() - startedAt;
  const leaseSpent = (lease: Lease) => Date.parse(lease.lease_expires_at) - currentTime() < LEASE_SAFETY_MS;
  const leaseExpired = new Error("chat delivery lease expired");
  const contextChanged = new Error("chat delivery context changed");
  const counts = { sent: 0, updated: 0, suppressed: 0, retried: 0, terminal: 0, expired: 0 };
  for (const [i, lease] of leased.entries()) {
    // Not failed: lease expiry returns these rows to `retrying` for the next batch.
    if (leaseSpent(lease)) { counts.expired += leased.length - i; break; }
    // A stale lease (an overlapping run swept it) or a database failure: leave
    // the row to its lease owner or expiry and keep the batch going.
    const notRecorded = (code: string, error: unknown) =>
      console.error(`chat delivery ${lease.id} outcome (${code}) could not be recorded:`, error instanceof Error ? error.message : error);
    const stop = async (state: "suppressed" | "terminal", code: string) => {
      try {
        await unwrap(db.rpc("suppress_chat_delivery", { p_delivery: lease.id, p_lease: lease.lease_expires_at, p_state: state, p_error_code: code }));
      } catch (recordError) { return notRecorded(code, recordError); }
      counts[state]++;
      if (state === "terminal" && REAUTH_CODES.has(code)) {
        // The delivery is already terminal; a flag failure must not retry it.
        await unwrap(db.rpc("mark_chat_installation_reauthorization", { p_installation: lease.installation_id, p_failure_code: code })).catch((flagError) => {
          console.error(`chat installation ${lease.installation_id} reauthorization flag (${code}) could not be recorded:`, flagError instanceof Error ? flagError.message : flagError);
        });
      }
    };
    const retry = async (nextAttemptAt: string, code: string) => {
      try {
        await unwrap(db.rpc("retry_chat_delivery", { p_delivery: lease.id, p_lease: lease.lease_expires_at, p_next_attempt_at: nextAttemptAt, p_error_code: code }));
      } catch (recordError) { return notRecorded(code, recordError); }
      counts.retried++;
    };
    const complete = async (ref: ProviderMessageRef, kind: "sent" | "updated") => {
      await unwrap(db.rpc("complete_chat_delivery", { p_delivery: lease.id, p_lease: lease.lease_expires_at, p_conversation_id: ref.conversationId, p_message_id: ref.messageId, p_resolved: resolved }));
      counts[kind]++;
    };
    const context = async () => (await unwrap(db.rpc("get_chat_delivery_context", { p_delivery: lease.id, p_now: now.toISOString() }))) as DeliveryContext | null;
    const ctx = await context();
    if (!ctx) { await stop("terminal", "context_missing"); continue; }
    if (ctx.installation.state !== "active") { await stop("terminal", "installation_inactive"); continue; }
    if (ctx.destination.state !== "active") { await stop("terminal", "destination_blocked"); continue; }
    const personal = ctx.destination.kind === "personal";
    const existing = ctx.delivery.provider_message_id && ctx.delivery.provider_conversation_id
      ? { conversationId: ctx.delivery.provider_conversation_id, messageId: ctx.delivery.provider_message_id } : null;
    const withdraw = existing !== null && ctx.can_withdraw;
    if (personal && (!ctx.link_active || !ctx.preference_enabled || (!ctx.recipient_eligible && !withdraw))) { await stop("suppressed", "recipient_ineligible"); continue; }
    // A driver can get the stop back after the scan closed their occurrence.
    const resolved = !ctx.source_current || (ctx.occurrence.reason !== "delivery_next" && ctx.occurrence.state !== "active");
    if (resolved && !existing) { await stop("suppressed", "resolved"); continue; }
    if (personal && ctx.quiet_release_at && new Date(ctx.quiet_release_at) > now) {
      await retry(ctx.quiet_release_at, "quiet_hours"); continue;
    }
    const notification = ctx.occurrence.reason === "operations_digest" ? digestNotification(ctx) : toNotification(ctx.occurrence);
    const installationId = ctx.installation.external_installation_id;
    let delivered: { ref: ProviderMessageRef; kind: "sent" | "updated" };
    try {
      if (personal && !resolved) {
        const extras = await Promise.all(([["snooze", "mgr_snooze", "Snooze 1 hour"], ["mute_reason", "mgr_mute_reason", "Mute this reason"]] as const).map(async ([id, action, label]) => {
          const intentId = await unwrap(db.rpc("issue_chat_action_intent", {
            p_installation: ctx.installation.id, p_external_user_id: ctx.external_user_id, p_action: action, p_delivery: lease.id,
          })) as string | null;
          return intentId ? { id, label, intentId, enabled: true as const } : null;
        }));
        notification.actions = [...notification.actions, ...extras.filter((action) => action !== null)];
      }
      if (!personal) {
        const check = await transport.validateDestination({ installationId, destinationId: ctx.destination.external_destination_id });
        if (!check.ok) {
          if (!REAUTH_CODES.has(check.reason)) {
            await unwrap(db.rpc("block_notification_destination", { p_destination: ctx.destination.id, p_reason: check.reason }));
          }
          await stop("terminal", check.reason); continue;
        }
      }
      // Checked again: the destination check and the action intents take time.
      if (leaseSpent(lease)) { counts.expired += leased.length - i; break; }
      // Credential reads can wait on the lifecycle lock. Check after that
      // wait too, immediately before the provider write.
      const checkLease = () => { if (leaseSpent(lease)) throw leaseExpired; };
      const beforeRequest = ctx.occurrence.reason !== "delivery_next" ? checkLease : async () => {
        const fresh = await context();
        if (!fresh || fresh.delivery.state !== "leased" || fresh.installation.state !== "active" ||
            fresh.destination.state !== "active" || !fresh.link_active || !fresh.preference_enabled ||
            fresh.source_current !== ctx.source_current || fresh.recipient_eligible !== ctx.recipient_eligible ||
            fresh.can_withdraw !== ctx.can_withdraw) throw contextChanged;
        checkLease();
      };
      const paceKey = `${installationId}:${ctx.destination.external_destination_id}`;
      if (existing) {
        await paced(paceKey, () => transport.update({ installationId, ref: existing, notification: withdraw ? null : notification,
          intentId: lease.id, resolved, beforeRequest }));
        delivered = { ref: existing, kind: "updated" };
      } else {
        const ref = await paced(paceKey, () => transport.send({ installationId, destinationId: ctx.destination.external_destination_id, notification, intentId: lease.id, beforeRequest }));
        delivered = { ref, kind: "sent" };
      }
    } catch (e) {
      if (e === leaseExpired) { counts.expired += leased.length - i; break; }
      const failedAt = currentTime();
      const cls = e === contextChanged ? { retryable: true as const, code: "context_changed", retryAfterMs: 0 } : classifySlackError(e);
      if (cls.retryable) await retry(new Date(failedAt + (cls.retryAfterMs ?? backoffMs(lease.attempt_count))).toISOString(), cls.code);
      else await stop("terminal", cls.code);
      continue;
    }
    // Recorded outside the send's try: the provider already accepted the
    // message, so a recording failure must never be classified as a send
    // failure and retried (#462). The row stays leased; lease expiry re-leases
    // it — the rare duplicate the design accepts (spec §20).
    await complete(delivered.ref, delivered.kind).catch((recordError) => {
      console.error(`chat delivery ${lease.id} ${delivered.kind} but could not be recorded:`, recordError instanceof Error ? recordError.message : recordError);
    });
  }
  return counts;
}

// Deletes only expired rows from the private Chat SDK state tables through the
// restricted pool; subscriptions are never touched.
export async function cleanupChatState({ now = new Date(), pool = chatStatePool() }: { now?: Date; pool?: pg.Pool } = {}) {
  let deleted = 0;
  for (const table of ["chat_state_locks", "chat_state_cache", "chat_state_lists", "chat_state_queues"]) {
    const r = await pool.query(`delete from chat_sdk.${table} where expires_at is not null and expires_at <= $1`, [now]);
    deleted += r.rowCount ?? 0;
  }
  return { deleted };
}

// The raw body is authenticated before this boundary. Only its hash and
// routing identifiers enter the receipt; form values are never logged/stored.
export type SlackInteraction = {
  team: { id: string }; user: { id: string }; type: string; trigger_id?: string;
  actions?: { action_id: string; value?: string }[];
  view?: { id: string; callback_id: string; private_metadata?: string; state?: { values?: Record<string, Record<string, { value?: string; selected_option?: { value: string } }>> } };
};
export const SLACK_ACTION_IDS = ["mgr_open", "mgr_snooze", "mgr_mute_reason", "mgr_preferences", "mgr_refresh", "mgr_unlink"];
function isSlackInteraction(p: SlackInteraction | null): p is SlackInteraction {
  if (typeof p?.team?.id !== "string" || typeof p.user?.id !== "string" || !p.team.id || !p.user.id || p.team.id.length > 200 || p.user.id.length > 200) return false;
  return (p.type === "block_actions" && Array.isArray(p.actions) && p.actions.length === 1 && SLACK_ACTION_IDS.includes(p.actions[0]?.action_id))
    || (p.type === "view_submission" && p.view?.callback_id === "mgr_save_preferences" && !!p.view.state?.values);
}
export function slackInteraction(raw: string): SlackInteraction | null {
  try {
    const p = JSON.parse(new URLSearchParams(raw).get("payload") ?? "null") as SlackInteraction | null;
    return isSlackInteraction(p) ? p : null;
  } catch { return null; }
}
export async function recordSlackInteraction(p: SlackInteraction) {
  const hash = sha256(JSON.stringify(p));
  return await unwrap(serviceClient().rpc("record_chat_callback_receipt", {
    p_provider: "slack", p_external_installation_id: p.team.id, p_external_user_id: p.user.id,
    p_callback_id: hash, p_callback_kind: p.type === "view_submission" ? "mgr_save_preferences" : p.actions![0].action_id,
    p_payload_hash: hash,
  })) as { receipt_id: string; disposition: string; duplicate: boolean; result: { disposition: string; intentId?: string } | null } | null;
}
export async function consumeSlackInteraction(p: SlackInteraction) {
  if (!isSlackInteraction(p)) return { disposition: "ignored" };
  const receipt = await recordSlackInteraction(p);
  if (!receipt) return { disposition: "ignored" };
  const action = p.type === "view_submission" ? "mgr_save_preferences" : p.actions![0].action_id;
  const token = p.type === "view_submission" ? p.view?.private_metadata : p.actions![0].value;
  // Invalid metadata cannot reach a UUID cast or an error message containing provider input.
  const intent = isUuid(token) ? token : null;
  const values = p.view?.state?.values ?? {};
  const field = (name: string) => values[name]?.[name]?.selected_option?.value ?? values[name]?.[name]?.value ?? "";
  const input: Record<string, Json> = {};
  if (action === "mgr_save_preferences") {
    const reason = field("reason");
    const enabled = field("enabled");
    // Older dialogs offered the channel digest. Let the receipt handler reject it as an invalid preference.
    input.reason = PERSONAL_NOTIFICATION_REASONS.find(value => value === reason) ?? null;
    input.enabled = enabled === "true" ? true : enabled === "false" ? false : null;
    input.start = field("start");
    input.end = field("end");
    input.timezone = field("timezone");
  }
  return await unwrap(serviceClient().rpc("consume_chat_action_intent", {
    p_receipt: receipt.receipt_id, p_intent: intent, p_action: action, p_input: input,
  })) as { disposition: string; code?: string; intentId?: string; quietHours?: { start: string | null; end: string | null; timezone: string | null } };
}

async function homeIntents(db: SupabaseClient<Database>, installationId: string, externalUserId: string) {
  const issued = await Promise.all(["mgr_preferences", "mgr_refresh", "mgr_unlink"].map(async (action) => {
    const id = await unwrap(db.rpc("issue_chat_action_intent", { p_installation: installationId, p_external_user_id: externalUserId, p_action: action, p_delivery: null }));
    return [action, id] as const;
  }));
  return Object.fromEntries(issued.filter((entry): entry is readonly [string, string] => Boolean(entry[1])));
}

// Authenticated settings delegate only provider-owned operations here. Recheck
// the current RLS-bound admin first; no user session or domain write is minted.
async function settingsInstallation(ctx: Ctx, installationId: string) {
  const health = await unwrap(ctx.db.rpc("get_chat_integration_health", { p_brewery: ctx.breweryId }));
  if (health?.installation?.id !== installationId) throw new CommandError("installation changed; reload Chat settings", 403);
  const installation = await unwrap(serviceClient().rpc("get_chat_settings_installation", {
    p_brewery: ctx.breweryId, p_installation: installationId, p_actor: ctx.userId,
  })) as { id: string; state: string; external_installation_id: string; updated_at: string } | null;
  if (!installation) throw new CommandError("installation not found", 404);
  return installation;
}

export async function listChatChannels(ctx: Ctx, installationId: string) {
  const installation = await settingsInstallation(ctx, installationId);
  if (installation.state !== "active") return [];
  try {
    return await slackPrivateChannels(installation.external_installation_id);
  } catch {
    throw new CommandError("Slack channels are unavailable. Check authorization and try again.", 503);
  }
}

export async function saveChatNotificationDestination(ctx: Ctx, installationId: string, channelId: string, requestId: string) {
  const completed = await unwrap(serviceClient().rpc("chat_settings_request_completed", { p_brewery: ctx.breweryId, p_user: ctx.userId, p_request_id: requestId }));
  // Completed requests reach the SQL actor check and canonical replay before mutable installation checks.
  const installation = completed ? null : await settingsInstallation(ctx, installationId);
  if (installation) {
    if (installation.state !== "active") throw new CommandError("Slack delivery is not active", 400);
    const checked = await slackTransport().validateDestination({ installationId: installation.external_installation_id, destinationId: channelId });
    if (!checked.ok) throw new CommandError("Choose an active private channel with MGR added and sharing turned off.", 400);
  }
  return await unwrap(serviceClient().rpc("set_notification_destination", {
    p_brewery: ctx.breweryId, p_installation: installationId, p_external_destination_id: channelId,
    p_request_id: requestId, p_actor: ctx.userId, p_version: installation?.updated_at ?? null,
  })) as { id: string };
}

export async function cleanupChatInstallation(ctx: Ctx, installationId: string, port: Pick<import("./oauth").SlackOAuthPort, "deleteInstallation">) {
  try { return await withChatLifecycleLock(() => cleanupChatInstallationLocked(ctx, installationId, port)); }
  catch {
    // Local delivery has already stopped; preserve a visible, retryable cleanup failure.
    await unwrap(serviceClient().rpc("reconcile_chat_installation", { p_installation: installationId, p_credential_deleted: false, p_failure_code: "credential_delete_failed" }));
    return { credentialDeleted: false };
  }
}

async function cleanupChatInstallationLocked(ctx: Ctx, installationId: string, port: Pick<import("./oauth").SlackOAuthPort, "deleteInstallation">) {
  const installation = await settingsInstallation(ctx, installationId);
  if (installation.state !== "disconnected") return { credentialDeleted: false };
  // Credential ownership survives disable/reauthorization; disconnected rows
  // release this unique store reference to their per-row tombstone.
  if (await chatCredentialHasOtherOwner(installation.external_installation_id)) return { credentialDeleted: false };
  const credentialDeleted = installation.external_installation_id.startsWith("pending:") || await port.deleteInstallation(installation.external_installation_id).then(() => true, () => false);
  await unwrap(serviceClient().rpc("reconcile_chat_installation", { p_installation: installationId, p_credential_deleted: credentialDeleted,
    p_failure_code: credentialDeleted ? null : "credential_delete_failed" }));
  return { credentialDeleted };
}

async function chatCredentialHasOtherOwner(externalInstallationId: string) {
  return Boolean(await unwrap(serviceClient().rpc("chat_credential_has_canonical_owner", { p_external_installation_id: externalInstallationId })));
}

export async function failChatCredentialStore(installationId: string): Promise<never> {
  await unwrap(serviceClient().rpc("mark_chat_installation_reauthorization", {
    p_installation: installationId, p_failure_code: "credential_store_failed",
  }));
  throw new CommandError("Slack credentials could not be saved. Reauthorize from Chat settings.", 503);
}

// Token reads share the lifecycle lock so activation is not observable until
// credentials are stored, or a failed store has disabled the mapping.
export async function withActiveChatInstallation<T>(externalId: string, read: () => Promise<T>) {
  return withChatLifecycleLock(async () => {
    const active = await unwrap(serviceClient().rpc("has_active_canonical_chat_installation", { p_external_installation_id: externalId }));
    return active ? read() : null;
  });
}

// ponytail: one global lock and one dedicated connection per waiting caller.
// Per-workspace locks are the upgrade if contention matters (OAuth learns the team late).
export async function withChatLifecycleLock<T>(work: () => Promise<T>): Promise<T> {
  const connection = chatLifecycleClient();
  try { await connection.connect(); }
  catch {
    await connection.end().catch(() => undefined);
    throw new CommandError("Chat credential storage is unavailable. Try again.", 503);
  }
  try {
    await connection.query("begin");
    await connection.query("set local lock_timeout = '5s'");
    await connection.query("select pg_advisory_xact_lock(162788, 16)");
    const result = await work();
    await connection.query("commit");
    return result;
  } catch (error) {
    await connection.query("rollback").catch(() => undefined);
    if ((error as { code?: string }).code === "55P03") throw new CommandError("Another Slack connection change is in progress. Try again.", 503);
    throw error;
  } finally { await connection.end().catch(() => undefined); }
}

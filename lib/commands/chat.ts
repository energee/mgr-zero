// lib/commands/chat.ts — RLS-bound chat integration commands: staff linking
// (consume proof, unlink, link status) and integration-owned settings
// (personal preferences/quiet hours, brewery quiet hours, operations channel).
// None of these touch MGR due state. Every write is one Postgres RPC.
import { z } from "zod";
import { defineCommand, defineQuery, unwrap, STAFF_ROLES, CommandError, type StaffRole } from "./registry";
import { sha256 } from "@/lib/hash";
import { hasAnyRole, onlyRoles } from "@/lib/mgr/roles";
import { PERSONAL_NOTIFICATION_REASONS } from "@/lib/chat/contracts";
import { notificationQuietHoursSchema, personalQuietHoursSchema, quietHoursWindowSchema } from "@/lib/chat/quiet-hours";

const REASONS = ["submitted_order", "pick_due", "restock_due", "delivery_next", "fermentation_reading_overdue", "invoice_question", "operations_digest"] as const;

export type SlackBotSettings = { channel: string | null; repliesEnabled: boolean; agentEnabled: boolean };

defineQuery({
  name: "get_slack_bot_settings", agentHidden: true,
  description: "Read the MGR channel bot connection, replies and automatic agent settings; separate from Slack notifications",
  input: z.object({}), roles: ["admin"],
  handler: (ctx) => unwrap(ctx.db.rpc("get_slack_bot_settings", { p_brewery: ctx.breweryId })) as Promise<SlackBotSettings>,
});

defineCommand({
  name: "set_slack_bot_settings", agentHidden: true,
  description: "Connect or disconnect the MGR channel bot, change its channel, or control replies/reactions and automatic Claude processing",
  compensation: "Reverse with set_slack_bot_settings and the previous connection and switches.",
  idempotency: "dedupe",
  input: z.discriminatedUnion("connected", [
    z.object({
      connected: z.literal(true).describe("Connect the MGR channel bot to this brewery"),
      channel: z.string().regex(/^[CG][A-Z0-9]{7,20}(?![\s\S])/, "Enter a Slack channel ID starting with C or G, followed by 7–20 uppercase letters or digits.").describe("The Slack channel ID, not its name or URL"),
      repliesEnabled: z.boolean().default(false).describe("Allow the bot to post replies and reactions; reading remains available when off"),
      agentEnabled: z.boolean().default(false).describe("Send new channel messages to Claude automatically after 30 seconds of quiet; changes still need human approval"),
    }),
    z.object({
      connected: z.literal(false).describe("Disconnect the MGR channel bot from this brewery"),
      channel: z.literal("").describe("Empty string when disconnecting"),
      repliesEnabled: z.literal(false).default(false).describe("Replies and reactions are off when disconnected"),
      agentEnabled: z.literal(false).default(false).describe("Automatic processing is off when disconnected"),
    }),
  ]),
  roles: ["admin"],
  handler: async (ctx, i, execution) => {
    if (i.connected) {
      // Keep the registry provider-free; mgr-bot is a server-only credential boundary.
      const { mgrBotConfig } = await import("@/lib/chat/mgr-bot");
      const config = mgrBotConfig(ctx.breweryId);
      if (!config || (i.agentEnabled && !config.agentConfigured)) {
        const current = await unwrap(ctx.db.rpc("get_slack_bot_settings", { p_brewery: ctx.breweryId })) as SlackBotSettings;
        // Missing configuration must never prevent stopping already-enabled processing.
        if (current.channel !== i.channel || (!config && i.repliesEnabled && !current.repliesEnabled) || (i.agentEnabled && !current.agentEnabled)) {
          throw new CommandError("The MGR channel bot is not configured for this brewery. You can still turn it off or disconnect.", 400, "invalid_input");
        }
      }
    }
    return await unwrap(ctx.db.rpc("set_slack_bot_settings", {
      p_brewery: ctx.breweryId, p_channel: i.channel, p_connected: i.connected,
      p_replies_enabled: i.repliesEnabled, p_agent_enabled: i.agentEnabled, p_request_id: execution.requestId,
    })) as SlackBotSettings;
  },
});

defineCommand({
  name: "set_notification_preference",
  description: "Mute/unmute one notification reason for yourself and optionally override your quiet hours (chat delivery only; MGR Today is unaffected)",
  compensation: "Reverse with set_notification_preference and the previous setting.",
  input: z.object({ reason: z.enum(REASONS).describe("The notification reason this setting applies to"), enabled: z.boolean(), quietHours: notificationQuietHoursSchema.nullable().optional() }),
  roles: STAFF_ROLES,
  handler: async (ctx, i, execution) => {
    if (onlyRoles(ctx.roles, ["taproom"]) && i.quietHours !== undefined) throw new CommandError("permission denied", 403, "permission_denied");
    await unwrap(ctx.db.rpc("set_notification_preference", {
      p_request_id: execution.requestId, p_set_quiet: i.quietHours !== undefined,
      p_brewery: ctx.breweryId, p_reason: i.reason, p_enabled: i.enabled,
      p_quiet_start: i.quietHours?.start ?? null, p_quiet_end: i.quietHours?.end ?? null, p_quiet_tz: i.quietHours?.timezone ?? null,
    }));
    return { ok: true };
  },
});

defineCommand({
  name: "set_brewery_quiet_hours",
  description: "Set the brewery-wide quiet hours (brewery time) that delay every personal chat notification; null clears them",
  compensation: "Reverse with set_brewery_quiet_hours and the previous hours, or null to clear them.",
  input: quietHoursWindowSchema.safeExtend({ installationId: z.string().uuid() }),
  roles: ["admin"],
  handler: async (ctx, i, execution) => {
    await unwrap(ctx.db.rpc("set_brewery_quiet_hours", { p_brewery: ctx.breweryId, p_request_id: execution.requestId, p_installation: i.installationId, p_start: i.start, p_end: i.end }));
    return { ok: true };
  },
});

defineCommand({
  name: "set_notification_destination",
  description: "Provide reason + personalDestinationId to choose your verified personal destination, or as admin provide installationId + externalDestinationId for the private operations channel",
  compensation: "Reverse with set_notification_destination and the previous destination.",
  input: z.union([z.object({ reason: z.enum(REASONS).describe("The notification reason this setting applies to"), personalDestinationId: z.string().uuid() }), z.object({ installationId: z.string().uuid(), externalDestinationId: z.string().min(1) })]),
  roles: STAFF_ROLES,
  handler: async (ctx, i, execution) => {
    if ("personalDestinationId" in i) return await unwrap(ctx.db.rpc("set_personal_notification_destination", {
      p_brewery: ctx.breweryId, p_reason: i.reason, p_personal_destination: i.personalDestinationId, p_request_id: execution.requestId,
    })) as { id: string };
    if (!hasAnyRole(ctx.roles, ["admin"])) throw new CommandError("permission denied", 403, "permission_denied");
    const { saveChatNotificationDestination } = await import("@/lib/chat/jobs");
    return saveChatNotificationDestination(ctx, i.installationId, i.externalDestinationId, execution.requestId);
  },
});

defineCommand({
  name: "consume_chat_link_proof", agentHidden: true,
  description: "Complete a Slack → MGR account link using the single-use proof from App Home (current staff only)",
  compensation: "Reverse with unlink_chat_user.",
  input: z.object({ proof: z.string().min(1) }),
  roles: STAFF_ROLES,
  handler: async (ctx, i, execution) => {
    const r = await unwrap(ctx.db.rpc("consume_chat_link_proof", { p_brewery: ctx.breweryId, p_request_id: execution.requestId, p_proof_hash: sha256(i.proof) })) as
      { link_id: string; installation_id: string; brewery_id: string };
    return { linkId: r.link_id, installationId: r.installation_id, breweryId: r.brewery_id };
  },
});

defineCommand({
  name: "unlink_chat_user", agentHidden: true,
  description: "Unlink a Slack user from MGR (own link, or any link as admin); stops personal delivery",
  compensation: "Reverse by linking again from Slack App Home, which ends in consume_chat_link_proof.",
  input: z.object({ linkId: z.string().uuid() }),
  roles: STAFF_ROLES,
  handler: async (ctx, i, execution) => { await unwrap(ctx.db.rpc("unlink_chat_user", { p_brewery: ctx.breweryId, p_link: i.linkId, p_request_id: execution.requestId })); return { ok: true }; },
});

defineQuery({
  name: "get_chat_link_status",
  description: "Whether the current user has an active Slack link for an installation",
  input: z.object({ installationId: z.string().uuid() }),
  roles: STAFF_ROLES,
  handler: async (ctx, i) => {
    const link = await unwrap(
      ctx.db.from("chat_user_links").select("id, linked_at")
        .eq("brewery_id", ctx.breweryId).eq("installation_id", i.installationId).eq("user_id", ctx.userId).eq("state", "active").maybeSingle(),
    );
    return link ? { linked: true as const, linkId: link.id, linkedAt: link.linked_at } : { linked: false as const };
  },
});


defineCommand({
  name: "snooze_notification",
  description: "Delay one personal chat reminder for up to seven days; Today due state is unchanged",
  compensation: "Cannot be undone; a snooze can only be extended.",
  input: z.object({ deliveryId: z.string().uuid().describe("The chat notification delivery to snooze, not a delivery stop"), until: z.iso.datetime({ offset: true }) }),
  roles: ["admin", "sales", "warehouse", "brewer"],
  handler: async (ctx, i, execution) => await unwrap(ctx.db.rpc("snooze_notification", {
    p_brewery: ctx.breweryId, p_delivery: i.deliveryId, p_until: i.until, p_request_id: execution.requestId,
  })) as { ok: true },
});

defineCommand({
  name: "set_personal_quiet_hours",
  description: "Override personal chat quiet hours for every reason; null clears the override",
  compensation: "Reverse with set_personal_quiet_hours and the previous hours, or null to clear the override.",
  input: personalQuietHoursSchema,
  roles: ["admin", "sales", "warehouse", "brewer"],
  handler: async (ctx, i, execution) => await unwrap(ctx.db.rpc("set_personal_quiet_hours", {
    p_brewery: ctx.breweryId, p_start: i.start, p_end: i.end, p_timezone: i.timezone ?? null, p_request_id: execution.requestId,
  })) as { ok: true },
});

export type ChatHealth = {
  installation: { id: string; workspace: string; state: string; scopes: string[]; quietStart: string | null; quietEnd: string | null; timezone: string | null; lastError: string | null } | null;
  linkedCount: number; queue: Record<string, number>; lastCallback: string | null; lastDelivery: string | null;
  destinations: { id: string; channelId: string; state: string; privacy: string; reason: string | null }[];
};
/** One person's chat preferences. `installationActive` and `breweryQuietHours`
 *  come from get_staff_chat_installation, so non-admin staff can read them
 *  while chat_installations stays admin-only. */
export type ChatPreferences = { preferences: { reason: typeof REASONS[number]; enabled: boolean; personalDestinationId?: string | null }[]; destinations?: { id: string; external_destination_id: string }[]; quietStart: string | null; quietEnd: string | null; timezone: string; link: { id: string; external_user_id: string } | null;
  installationActive: boolean; breweryQuietHours: { start: string; end: string; timezone: string } | null };
export type ChatLinkIntent = { brewery: string; mgrIdentity: string; slackIdentity: string; workspace: string; expiresAt: string };
export type ChatLinkedPerson = { id: string; name: string; roles: StaffRole[]; slackIdentity: string; linkedAt: string };

defineQuery({ name: "get_chat_integration_health", agentHidden: true, description: "Read bounded, redacted Slack integration health for brewery admins",
  input: z.object({}), roles: ["admin"], handler: (ctx) => unwrap(ctx.db.rpc("get_chat_integration_health", { p_brewery: ctx.breweryId })) as Promise<ChatHealth>,
});
defineQuery({ name: "list_chat_user_links", agentHidden: true, description: "List currently linked staff in this brewery, without link proofs",
  input: z.object({}), roles: ["admin"], handler: (ctx) => unwrap(ctx.db.rpc("list_chat_user_links", { p_brewery: ctx.breweryId })) as Promise<ChatLinkedPerson[]>,
});
defineQuery({ name: "get_chat_link_intent", agentHidden: true, description: "Preview both identities and the brewery before explicit account-link consent; does not consume the proof",
  input: z.object({ proof: z.string().min(1).max(256) }), roles: STAFF_ROLES,
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_chat_link_intent", { p_brewery: ctx.breweryId, p_proof_hash: sha256(i.proof) })) as Promise<ChatLinkIntent | null>,
});
defineQuery({ name: "get_notification_preferences", description: "Read your own reason preferences, personal quiet hours and Slack link, plus whether the brewery's Slack is active and its quiet hours",
  input: z.object({}), roles: STAFF_ROLES,
  handler: async (ctx): Promise<ChatPreferences> => {
    const [preferences, brewery, link, destinations, installation] = await Promise.all([
      unwrap(ctx.db.from("notification_preferences").select("reason, enabled, personal_destination_id, quiet_hours_start, quiet_hours_end, quiet_hours_timezone").eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId)),
      unwrap(ctx.db.from("staff_brewery").select("timezone").eq("id", ctx.breweryId).single()),
      unwrap(ctx.db.from("chat_user_links").select("id, external_user_id").eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId).eq("state", "active").maybeSingle()),
      unwrap(ctx.db.from("notification_destinations").select("id, external_destination_id").eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId).eq("kind", "personal").eq("state", "active").not("validated_at", "is", null)),
      unwrap(ctx.db.rpc("get_staff_chat_installation", { p_brewery: ctx.breweryId })) as Promise<{ active: boolean; quietHours: ChatPreferences["breweryQuietHours"] }>,
    ]);
    const quiet = preferences?.find((p) => p.quiet_hours_start !== null);
    if (!brewery?.timezone) throw new CommandError("staff membership brewery is unavailable");
    const timezone = quiet?.quiet_hours_timezone ?? brewery.timezone;
    return { preferences: PERSONAL_NOTIFICATION_REASONS.map((reason) => {
      const saved = preferences?.find(p => p.reason === reason);
      return { reason, enabled: saved?.enabled ?? true,
        ...(saved?.personal_destination_id ? { personalDestinationId: saved.personal_destination_id } : {}) };
    }),
      quietStart: quiet?.quiet_hours_start ?? null, quietEnd: quiet?.quiet_hours_end ?? null, timezone, link, destinations: destinations ?? [],
      installationActive: installation.active, breweryQuietHours: installation.quietHours };
  },
});
defineQuery({ name: "list_chat_channels", agentHidden: true, description: "List private active Slack channels with the bot present and no sharing",
  input: z.object({ installationId: z.string().uuid() }), roles: ["admin"],
  handler: async (ctx, i) => (await import("@/lib/chat/jobs")).listChatChannels(ctx, i.installationId),
});
defineCommand({ name: "begin_chat_installation", agentHidden: true, description: "Begin explicit administrator consent to install Slack with the three required scopes",
  compensation: "Nothing changes until consent finishes; reverse a finished install with disconnect_chat_installation.",
  input: z.object({}), roles: ["admin"],
  handler: async (ctx, _i, execution) => {
    const { beginSlackInstall, slackRedirectUri } = await import("@/lib/chat/oauth");
    return beginSlackInstall(ctx, slackRedirectUri(), execution.requestId);
  },
});
defineCommand({ name: "begin_chat_reauthorization", agentHidden: true, description: "Begin explicit administrator consent to reauthorize the existing Slack workspace",
  compensation: "Nothing changes until consent finishes; stop delivery afterwards with disable_chat_installation.",
  input: z.object({ installationId: z.string().uuid() }), roles: ["admin"],
  handler: async (ctx, i, execution) => {
    const { beginSlackReauthorization, slackRedirectUri } = await import("@/lib/chat/oauth");
    return beginSlackReauthorization(ctx, i.installationId, slackRedirectUri(), execution.requestId);
  },
});
defineCommand({ name: "disable_chat_installation", agentHidden: true, description: "Stop all Slack delivery locally without needing Slack to be reachable",
  compensation: "Reverse with begin_chat_reauthorization, which needs admin consent in Slack.",
  input: z.object({ installationId: z.string().uuid() }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("disable_chat_installation", { p_brewery: ctx.breweryId, p_installation: i.installationId, p_request_id: execution.requestId })),
});
defineCommand({ name: "disconnect_chat_installation", agentHidden: true, description: "Stop Slack delivery and invalidate links, then attempt credential cleanup; retry if cleanup is pending",
  compensation: "Cannot be undone; install again with begin_chat_installation, and each person links again.",
  input: z.object({ installationId: z.string().uuid() }), roles: ["admin"],
  handler: async (ctx, i, execution) => {
    const { disconnectSlackInstallation } = await import("@/lib/chat/oauth");
    const { slackOAuthPort } = await import("@/lib/chat/slack-adapter");
    // atomic-exempt: Slack credential delete is provider HTTP after the disconnect RPC and cannot share that transaction.
    return disconnectSlackInstallation(ctx, i.installationId, { deleteInstallation: async (id) => slackOAuthPort().deleteInstallation(id) }, execution.requestId);
  },
});

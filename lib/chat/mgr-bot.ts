import { z } from "zod";
import { CommandError, type Ctx, unwrap } from "@/lib/commands/registry";
import { isUuid } from "@/lib/uuid";
import { slackRoutineConfig } from "@/lib/agent/slack-routine";
import { finishSlackPost } from "./jobs";

export function mgrSigningSecret() {
  return process.env.SLACK_MGR_SIGNING_SECRET || process.env.SLACK_SIGNING_SECRET;
}

/** Only non-secret configuration crosses into the settings page. */
export function mgrBotConfig(breweryId: string) {
  const { SLACK_MGR_BREWERY_ID, SLACK_MGR_TEAM_ID, SLACK_MGR_CHANNEL_ID, SLACK_BOT_TOKEN } = process.env;
  if (!isUuid(breweryId) || breweryId !== SLACK_MGR_BREWERY_ID || !SLACK_MGR_TEAM_ID || !SLACK_MGR_CHANNEL_ID
    || !SLACK_BOT_TOKEN?.startsWith("xoxb-") || !mgrSigningSecret()) return null;
  const routine = slackRoutineConfig();
  return {
    defaultChannel: SLACK_MGR_CHANNEL_ID,
    agentConfigured: routine === undefined
      ? Boolean(process.env.ANTHROPIC_API_KEY && process.env.SLACK_AGENT_CLIENT_ID && process.env.SLACK_AGENT_REFRESH_TOKEN)
      : routine !== null,
  };
}

const timestamp = z.string().regex(/^\d{10}\.\d{6}$/);
const callback = z.object({
  type: z.literal("event_callback"), team_id: z.string(),
  authorizations: z.array(z.object({ user_id: z.string(), is_bot: z.boolean() })).optional(),
  event: z.object({
    type: z.literal("message"), channel_type: z.enum(["channel", "group"]), channel: z.string().regex(/^[CG][A-Z0-9]+$/),
    user: z.string().regex(/^[UW][A-Z0-9]+$/), text: z.string(), ts: timestamp, thread_ts: timestamp.optional(),
    subtype: z.enum(["file_share", "thread_broadcast", "me_message"]).optional(),
    bot_id: z.never().optional(), bot_profile: z.never().optional(), app_id: z.never().optional(), hidden: z.literal(false).optional(),
  }),
});

export function humanSlackMessage(payload: unknown) {
  const parsed = callback.safeParse(payload);
  if (!parsed.success || parsed.data.team_id !== process.env.SLACK_MGR_TEAM_ID) return;
  const { authorizations, event } = parsed.data;
  if (authorizations?.some(a => a.is_bot && a.user_id === event.user)) return;
  return event;
}

/** A cap this low leaves room for a question or a result, not for restating the request. */
export const SLACK_REPLY_MAX = 200;

/** How every reply reads. The reply schema and the direct worker's prompt share it; the routine prompt in docs/operations/slack-setup.md repeats it. */
export const SLACK_REPLY_STYLE = "Write like a teammate texting: one short line that starts with the question or the result. "
  + "Do not greet, restate the request, or open with “Got it”, “Understood” or “Happy to help”. "
  + "Ask one question with at most two options, and ask for details only after the person picks. "
  + "When you cannot do a request, say only that. Do not add other limits, what did not change, or a workaround nobody asked for. "
  + "Say only what a tool result confirmed. "
  + "Examples: “Which tank?”, “Record additions now, or change the page?”, “Yes, I’m here.”";

export const slackReply = z.strictObject({
  purpose: z.enum(["clarify", "confirm", "proposal"]),
  // MCP JSON Schema patterns lose the Unicode flag. Validate here, not in a client's flagless regex.
  text: z.string().trim().min(1).max(SLACK_REPLY_MAX).refine(text => !/https?:\/\/|[@<>`*_~\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu.test(text),
    "Use one line of plain text without mentions or links.")
    .describe(`${SLACK_REPLY_STYLE} For proposals, give only the words after “I proposed”, like “adding West as a warehouse”.`),
  proposalId: z.uuid().optional(),
});
export const slackReaction = z.strictObject({ emoji: z.enum(["eyes", "white_check_mark"]) });

type Reply = z.infer<typeof slackReply>;
function replyText(reply: Reply) {
  if (reply.purpose !== "proposal") return reply.text;
  if (!reply.proposalId) throw new CommandError("Propose the change for this thread first.");
  const text = reply.text.replace(/[.!?…]+$/, "");
  return `I proposed ${text}. It needs approval in MGR.`;
}

export async function handleSlackMessage(ctx: Ctx, messageId: string) {
  await unwrap(ctx.db.rpc("mark_slack_message_handled", { p_brewery: ctx.breweryId, p_message: messageId }));
  return { status: "handled" };
}

const statusReceipt = z.object({ ok: z.boolean(), error: z.string().regex(/^[a-z_]{1,64}$/).optional() });

// This channel-only app has chat:write, not an agent installation. Thread
// status clears on reply or after two minutes, even if Claude stops calling.
export async function setSlackWorking(target: { channel: string; thread: string }, working: boolean) {
  try {
    const response = await fetch("https://slack.com/api/assistant.threads.setStatus", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(1500),
      headers: { authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel_id: target.channel, thread_ts: target.thread, status: working ? "is working…" : "" }),
    });
    const receipt = statusReceipt.safeParse(await response.json());
    if (response.ok && receipt.data?.ok) return;
    console.warn("slack_thread_status_rejected", { httpStatus: response.status, working, code: receipt.data?.error });
  } catch {
    // An unavailable loading indicator must not interrupt or retry the actual reply.
    console.warn("slack_thread_status_unavailable", { working });
  }
}

/** Channel and timestamps are derived exclusively from a stored human message. */
export async function postInSlack(ctx: Ctx, messageId: string, action: Reply | z.infer<typeof slackReaction>, waitForReplySlot?: () => Promise<void>) {
  const reaction = "emoji" in action;
  const text = reaction ? action.emoji : replyText(action);
  const reserve = () => unwrap(ctx.db.rpc("reserve_slack_post", {
    p_brewery: ctx.breweryId, p_message: messageId, p_text: text, p_reaction: reaction,
    p_proposal: !reaction && action.purpose === "proposal" ? action.proposalId : undefined,
  }));
  // Only the pre-send reservation can be retried. Never replay a Slack request
  // or a later audit write, even if the provider's response was lost.
  const target = (await reserve().catch(async (error: unknown) => {
    if (!waitForReplySlot || reaction || !(error instanceof CommandError) || error.code !== "conflict") throw error;
    await waitForReplySlot();
    return reserve();
  }))!;
  const method = reaction ? "reactions.add" : "chat.postMessage";
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(reaction ? { channel: target.channel, timestamp: target.ts, name: text } : {
      channel: target.channel, thread_ts: target.thread, reply_broadcast: false, text,
      mrkdwn: false, parse: "none", unfurl_links: false, unfurl_media: false,
    }),
  });
  const result = z.object({ ok: z.literal(true), channel: z.string().optional(), ts: timestamp.optional() }).safeParse(await response.json());
  const ts = reaction ? target.ts : result.data?.ts;
  if (!response.ok || !result.success || !ts || (!reaction && result.data.channel !== target.channel)) {
    throw new CommandError("Slack did not confirm the post. Check the thread before retrying.", 502, "slack_post_failed");
  }
  await finishSlackPost(target.id, ts);
  return { ts, text };
}

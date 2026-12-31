import { z } from "zod";
import { CommandError, type Ctx, unwrap } from "@/lib/commands/registry";
import { isUuid } from "@/lib/uuid";
import { slackGrantConfig } from "@/lib/agent/slack-grant";
import { slackRoutineConfig } from "@/lib/agent/slack-routine";
import { finishSlackPost, reserveSlackOutcome, reserveSlackRunNotice } from "./jobs";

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
      ? Boolean(process.env.ANTHROPIC_API_KEY?.trim() && slackGrantConfig())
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

/** A cap this low leaves room for a question, a result or where to click, not for an explanation. */
export const SLACK_REPLY_MAX = 140;

/** How every reply reads. The reply schema and the direct worker's prompt share it; the routine prompt in docs/operations/slack-setup.md repeats it. */
export const SLACK_REPLY_STYLE = "Write like a teammate texting: one short line that starts with the question or the result. "
  + "Use plain words and contractions. Name the beer and the tank, not batch or run numbers, unless the person used them. "
  + "Give one fact or ask one thing, with no brackets and no reasons why. "
  + "Do not greet, restate the request, or open with “Got it”, “Understood” or “Happy to help”. "
  + "Ask one question with at most two options, and ask for details only after the person picks. "
  + "When you cannot do a request, say only that. Do not add other limits, what did not change, or a workaround nobody asked for. "
  + "Say only what a tool result confirmed. "
  + "Never suggest recording something that did not happen to get around a limit. "
  + "Examples: “Which tank?”, “Record additions now, or change the page?”, “Cellar, Addition, set Stage to Dry hop.”, “Yes, I’m here.”";

/** What a reply may carry out of MGR. Every Slack prompt and tool description shares it; the routine prompt in docs/operations/slack-setup.md repeats it. Only the prompt enforces it. */
export const SLACK_SHARE_RULE = "A reply may state production records that a query returned: batches, tanks and packaging runs, with their dates, counts and barrels. "
  + "Nothing else from a query goes in Slack, and never customer, order, price, money or staff records.";

/** The words MGR itself puts in front of a proposal, its outcome or a feature request. A model never writes them. */
export const SLACK_CLAIM = /^(i proposed|logged a feature request|done[:,]|declined:|didn[’']t go through:)/i;
export const SLACK_CLAIM_REFUSAL = "Leave out “I proposed”, “Logged a feature request”, “Done”, “Declined” and “Didn’t go through”. MGR writes them.";

/** One line of model-written text that is safe to post: no links, mentions, markup or control characters. */
export function plainLine(max: number) {
  // MCP JSON Schema patterns lose the Unicode flag. Validate here, not in a client's flagless regex.
  return z.string().trim().min(1).max(max).refine(text => !/https?:\/\/|[@<>`*_~\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu.test(text),
    "Use one line of plain text without mentions or links.");
}

export const slackReply = z.strictObject({
  purpose: z.enum(["clarify", "confirm", "proposal", "feature"]),
  text: plainLine(SLACK_REPLY_MAX)
    // Whatever the purpose, the model gives only the words after the claim, so it cannot write the claim itself.
    .refine(text => !SLACK_CLAIM.test(text), SLACK_CLAIM_REFUSAL)
    .describe(`${SLACK_REPLY_STYLE} For proposals, give only the words after “I proposed”, like “adding West as a warehouse”. `
    + "For feature requests, give only the words after “Logged a feature request:”, like “several additions at once on the additions page”."),
  // The server fills these from the run. A model never supplies them.
  proposalId: z.uuid().optional(),
  featureIssue: z.number().int().positive().optional(),
});
export const slackReaction = z.strictObject({ emoji: z.enum(["eyes", "white_check_mark"]) });

type Reply = z.infer<typeof slackReply>;
/** MGR writes the claim around the model's words, so a reply can only report a proposal or a feature request that exists. */
function replyText(reply: Reply) {
  const text = reply.text.replace(/[.!?…]+$/, "");
  switch (reply.purpose) {
    case "proposal":
      if (!reply.proposalId) throw new CommandError("Propose the change for this thread first.");
      return `I proposed ${text}. It needs approval in MGR.`;
    case "feature":
      if (!reply.featureIssue) throw new CommandError("Log the feature request for this thread first.");
      return `Logged a feature request: ${text}.`;
    default:
      return reply.text;
  }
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
  return sendToSlack(target, text, reaction);
}

/** Tells the thread what a person decided, in the words that announced the proposal. Why a change failed stays in MGR. */
export async function postProposalOutcome(breweryId: string, proposalId: string, outcome: string) {
  if (!mgrBotConfig(breweryId)) return;
  const target = await reserveSlackOutcome(proposalId, outcome);
  if (target) await sendToSlack(target, target.text);
}

/** MGR's line for a request Claude never started. */
export const SLACK_NOT_STARTED = "I couldn’t start on that. Ask again later, or do it in MGR.";

/** Call only for a failed run that certainly never started: after this, someone may do the work by hand. */
export async function postRunNotStarted(runId: string) {
  const target = await reserveSlackRunNotice(runId, SLACK_NOT_STARTED);
  if (target) await sendToSlack(target, SLACK_NOT_STARTED);
}

async function sendToSlack(target: { id: string; channel: string; thread: string; ts?: string }, text: string, reaction = false) {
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

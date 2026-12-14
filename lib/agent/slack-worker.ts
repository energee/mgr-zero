import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { RpcResults } from "@/lib/supabase/rpc-results";
import "@/lib/commands/all";
import { requireAdmission } from "@/lib/commands/admission";
import { buildContextFromBearer } from "@/lib/commands/context";
import { CommandError, runCommand } from "@/lib/commands/registry";
import { claimSlackRun, recordSlackRun } from "@/lib/chat/jobs";
import { handleSlackMessage, mgrBotConfig, postInSlack, slackReaction, slackReply } from "@/lib/chat/mgr-bot";
import { proposeCommand, requireSlackAgent } from "./mcp-tools";
import { operationsFor } from "./operations";
import { runSlackClaude } from "./slack-claude";
import { slackAgentToken } from "./slack-grant";

const operation = z.strictObject({ name: z.string(), input: z.record(z.string(), z.unknown()).optional() });

export async function processSlackThread(thread?: string) {
  const { SLACK_MGR_BREWERY_ID: breweryId, ANTHROPIC_API_KEY: apiKey, SLACK_AGENT_CLIENT_ID: clientId } = process.env;
  if (!breweryId || !apiKey || !clientId || !mgrBotConfig(breweryId)?.agentConfigured) return;
  // A follow-up's own wakeup may have lost the claim to an active run.
  // Drain ready batches until another 110s run would risk the route deadline
  // (300s including debounce for Slack, 240s for recovery).
  const stopClaimingAt = Date.now() + (thread ? 120_000 : 110_000);
  let replyAfter = 0;
  while (Date.now() < stopClaimingAt) {
    const run = await claimSlackRun(breweryId, thread);
    if (!run) return;
    // Keep a back-to-back follow-up out of the prior reply's rate-limit window.
    if (replyAfter > Date.now()) await delay(replyAfter - Date.now());
    const postedAt = await processBatch(breweryId, clientId, apiKey, run);
    if (thread && postedAt) replyAfter = postedAt + 30_000;
  }
}

async function processBatch(breweryId: string, clientId: string, apiKey: string, run: NonNullable<RpcResults["claim_slack_run"]>) {
  let postedAt: number | undefined;
  const signal = AbortSignal.timeout(110_000);
  const audit = async (entry?: Record<string, unknown>) => {
    signal.throwIfAborted();
    if (!await recordSlackRun(run.id, entry)) throw new Error("Slack run cancelled");
  };
  try {
    const ctx = await buildContextFromBearer(breweryId, await slackAgentToken(breweryId));
    if (!ctx.breweryId || ctx.agent?.clientId !== clientId) throw new Error("Wrong Slack agent grant");
    requireSlackAgent(ctx);
    await audit({ actorId: ctx.userId, clientId });
    const ids = run.messages.flatMap(m => !m.context && m.messageId ? [m.messageId] : []);
    const messageId = ids[ids.length - 1];
    let proposalId: string | undefined;
    await runSlackClaude({ apiKey, signal, messages: run.messages, operations: operationsFor(ctx), audit,
      async call(name, input) {
        // The model never chooses an identity, brewery, channel or thread.
        await audit();
        if (name === "propose_command") {
          const proposal = await proposeCommand(ctx, { ...operation.parse(input), slackMessageId: messageId });
          proposalId = proposal.proposalId;
          return proposal;
        }
        await requireAdmission(ctx.db);
        switch (name) {
          case "run_query": {
            const query = operation.parse(input);
            return runCommand(query.name, query.input ?? {}, ctx);
          }
          case "reply_in_slack_thread": {
            const reply = await postInSlack(ctx, messageId, slackReply.parse({ ...input, proposalId }));
            postedAt = Date.now();
            return reply;
          }
          case "react_to_slack_message":
            return postInSlack(ctx, messageId, slackReaction.parse(input));
          case "mark_slack_message_handled":
            for (const id of ids) await handleSlackMessage(ctx, id);
            return { status: "handled" };
          default: throw new CommandError("Unavailable Slack tool", 403, "agent_not_allowed");
        }
      },
    });
    await recordSlackRun(run.id, undefined, "completed");
  } catch (error) {
    // No replay after a possible external effect. Unhandled messages remain in the MCP inbox.
    const code = error instanceof CommandError ? error.code : "slack_agent_failed";
    if (await recordSlackRun(run.id, { error: code }, "failed")) console.error("slack_agent_failed", { runId: run.id, code });
  }
  return postedAt;
}

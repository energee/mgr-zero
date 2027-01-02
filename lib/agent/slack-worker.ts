import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { RpcResults } from "@/lib/supabase/rpc-results";
import "@/lib/commands/all";
import { requireAdmission } from "@/lib/commands/admission";
import { rowOffset } from "@/lib/chat/agent";
import { buildContextFromBearer } from "@/lib/commands/context";
import { CommandError } from "@/lib/commands/registry";
import { claimSlackRoutine, claimSlackRun, recordSlackRun } from "@/lib/chat/jobs";
import { handleSlackMessage, mgrBotConfig, postInSlack, postRunNotStarted, setSlackWorking, slackReaction, slackReply } from "@/lib/chat/mgr-bot";
import { featureRequest, fileFeatureRequest } from "./feature-requests";
import { proposeCommand, requireSlackAgent } from "./mcp-tools";
import { operationsFor, runModelQuery } from "./operations";
import { runSlackClaude } from "./slack-claude";
import { slackAgentToken, slackGrantConfig, type SlackGrantConfig } from "./slack-grant";
import { slackRoutineConfig, type SlackRoutineConfig } from "./slack-routine";

const operation = z.strictObject({ name: z.string(), input: z.record(z.string(), z.unknown()).optional() });

export async function processSlackThread(thread?: string) {
  const breweryId = process.env.SLACK_MGR_BREWERY_ID;
  const routine = slackRoutineConfig();
  if (!breweryId || !mgrBotConfig(breweryId) || routine === null) return;
  const grant = routine ? undefined : slackGrantConfig();
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  // A follow-up's own wakeup may have lost the claim to an active run.
  // Drain ready batches until another 110s run would risk the route deadline
  // (300s including debounce for Slack, 240s for recovery).
  const stopClaimingAt = Date.now() + (thread ? 120_000 : 110_000);
  while (Date.now() < stopClaimingAt) {
    if (routine) {
      let claim = await claimSlackRoutine(breweryId, thread);
      if (claim && "waitMs" in claim) {
        // Only a thread-specific wakeup can wait. One lease (≤180s) plus Fire
        // fits the route budget. Completion may win the claim while we wait.
        await delay(claim.waitMs);
        claim = await claimSlackRoutine(breweryId, thread);
      }
      if (!claim || !("id" in claim)) return;
      const accepted = await processRoutineBatch(routine, claim.id);
      if (thread || !accepted) return;
    } else {
      if (!grant || !apiKey) return;
      const run = await claimSlackRun(breweryId, thread);
      if (!run) return;
      await processBatch(breweryId, grant, apiKey, run);
    }
  }
}

const routineReceipt = z.object({
  claude_code_session_id: z.string().max(256).regex(/^session_[A-Za-z0-9_-]+$/).refine(id => id === id.trim()),
});

async function processRoutineBatch(config: SlackRoutineConfig, runId: string) {
  if (!await recordSlackRun(runId, { provider: "routine" })) return false;
  let response: Response;
  try {
    response = await fetch(config.url, {
      // Inspect 3xx as explicit refusal without following it or forwarding the token.
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${config.token}`, "content-type": "application/json",
        "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({ text: JSON.stringify({ slackRunId: runId }) }),
    });
  } catch {
    // A lost response may already have started Claude. Leave the original
    // claim open for its authenticated callback, never issue a second Fire.
    const error = "slack_routine_unconfirmed";
    if (await recordSlackRun(runId, { error })) console.warn(error, { runId });
    return false;
  }
  const httpStatus = response.status;
  if (!response.ok) {
    const error = "slack_routine_failed";
    if (await recordSlackRun(runId, { error, httpStatus }, "failed")) {
      console.error(error, { runId, httpStatus });
      // A server error may still have started Claude, so only MGR and the hourly job report that one.
      if (httpStatus < 500) await postRunNotStarted(runId).catch(() => console.warn("slack_run_notice_failed", { runId }));
    }
    return false;
  }

  // HTTP acceptance starts the session. The body is optional audit metadata,
  // never a reason to revoke the MCP claim. Never persist an opaque response.
  const receipt = routineReceipt.safeParse(await response.json().catch(() => null));
  if (receipt.success) {
    return Boolean(await recordSlackRun(runId, { sessionId: receipt.data.claude_code_session_id, httpStatus }));
  }
  console.warn("slack_routine_receipt_missing", { runId, httpStatus });
  return Boolean(await recordSlackRun(runId, { httpStatus, receipt: "missing_session_id" }));
}

async function processBatch(breweryId: string, grant: SlackGrantConfig, apiKey: string, run: NonNullable<RpcResults["claim_slack_run"]>) {
  const signal = AbortSignal.timeout(110_000);
  let indicator: typeof run.indicator;
  const audit = async (entry?: Record<string, unknown>) => {
    signal.throwIfAborted();
    if (!await recordSlackRun(run.id, entry)) throw new Error("Slack run cancelled");
  };
  try {
    const ctx = await buildContextFromBearer(breweryId, await slackAgentToken(breweryId, grant));
    if (!ctx.breweryId || ctx.agent?.clientId !== grant.clientId) throw new Error("Wrong Slack agent grant");
    requireSlackAgent(ctx);
    await audit({ actorId: ctx.userId, clientId: grant.clientId });
    // Like the routine's batch read, status is not an additional agent tool call.
    if (run.indicator) {
      indicator = run.indicator;
      await setSlackWorking(indicator, true);
    }
    const ids = run.messages.flatMap(m => !m.context && m.messageId ? [m.messageId] : []);
    const messageId = ids[ids.length - 1];
    let proposalId: string | undefined;
    let featureIssue: number | undefined;
    await runSlackClaude({ apiKey, signal, messages: run.messages, operations: operationsFor(ctx), audit,
      async call(name, input) {
        // The model never chooses an identity, brewery, channel or thread.
        await audit();
        // Both must be followed by a reply, so refuse them before any effect while replies are off.
        // claim_slack_run returns the indicator only while replies are on, as of the start of this batch.
        // If replies are turned off later in the run, the proposal or issue is still made and the reply is
        // refused: the team sees it, the thread does not. A second read here would only narrow that window.
        if ((name === "propose_command" || name === "request_feature") && !run.indicator) {
          throw new CommandError("Slack replies are off. No action taken.", 409, "conflict");
        }
        if (name === "propose_command") {
          const proposal = await proposeCommand(ctx, { ...operation.parse(input), slackMessageId: messageId });
          proposalId = proposal.proposalId;
          return proposal;
        }
        await requireAdmission(ctx.db);
        switch (name) {
          case "run_query": {
            // runSlackClaude applies the offset when it shortens the result.
            const query = operation.extend({ offset: rowOffset }).parse(input);
            return runModelQuery(ctx, query.name, query.input);
          }
          case "request_feature":
            // runSlackClaude allows this once per run and keeps the number from the model.
            featureIssue = await fileFeatureRequest(featureRequest.parse(input));
            return { featureIssue };
          case "reply_in_slack_thread": {
            const post = await postInSlack(ctx, messageId, slackReply.parse({ ...input, proposalId, featureIssue }), async () => {
              // Another invocation may have posted while this message was settling.
              await delay(30_000, undefined, { signal });
              await audit();
              await requireAdmission(ctx.db);
            });
            indicator = undefined; // Slack clears the status when it posts the reply.
            return post;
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
  } finally {
    if (indicator) await setSlackWorking(indicator, false);
  }
}

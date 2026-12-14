// Real signed ingress, agent OAuth, queue, approval and audit. Only the external
// provider endpoints and Next's post-response scheduler are intercepted.
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/webhooks/slack/mgr/route";
import { POST as recover } from "@/app/api/chat/jobs/slack-agent/route";
import { processSlackThread } from "@/lib/agent/slack-worker";
import { claimSlackRun, leaseSlackGrant, saveSlackGrant } from "@/lib/chat/jobs";
import { postInSlack, slackReaction, slackReply } from "@/lib/chat/mgr-bot";
import { buildContextFromBearer } from "@/lib/commands/context";
import { runCommand, unwrap } from "@/lib/commands/registry";
import { sha256 } from "@/lib/hash";
import { connectAgent } from "./agent-oauth";
import { asUser, makeBrewery, makeStaff, sql } from "./helpers";

const { scheduled, cooldown } = vi.hoisted(() => ({ scheduled: vi.fn(), cooldown: vi.fn() }));
vi.mock("node:timers/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:timers/promises")>(), setTimeout: cooldown }));
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: scheduled }));
const channel = "C12345678";
const root = "1800000000.000001";
const reply = "1800000000.000002";
const secret = "fixture-signing-key";
function signed(payload: unknown, offset = 0, key = secret) {
  const ts = Math.floor(Date.now() / 1000) + offset;
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", key).update(`v0:${ts}:${body}`).digest("hex");
  return new Request("https://mgr.test/api/webhooks/slack/mgr", {
    method: "POST", body, headers: { "x-slack-request-timestamp": String(ts), "x-slack-signature": `v0=${signature}` },
  });
}
function deliver(event: Record<string, unknown> = {}, team = "T1") {
  return POST(signed({ type: "event_callback", team_id: team, authorizations: [{ user_id: "UBOT", is_bot: true }],
    event: { type: "message", channel_type: "channel", channel, ts: root, user: "U1", text: "Add a warehouse", ...event } }));
}
function interceptProviders(tools: { name: string; input: Record<string, unknown> }[]) {
  const original = fetch;
  const posts: unknown[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === "https://api.anthropic.com/v1/messages") {
      const tool = tools.shift();
      return Response.json({ content: [{ type: "tool_use", id: tool?.name, ...tool }], stop_reason: "tool_use", usage: { input_tokens: 22, output_tokens: 3 } });
    }
    if (String(url) === "https://slack.com/api/chat.postMessage") {
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, channel, ts: `1800000001.00000${posts.length}` });
    }
    return original(url, init);
  });
  return posts;
}
async function setup(automatic = false) {
  const breweryId = (await makeBrewery()).id;
  const person = await makeStaff(breweryId);
  const agent = await connectAgent(person.email);
  sql(`update public.breweries set agents_enabled=true where id='${breweryId}'`);
  const ctx = await buildContextFromBearer(breweryId, agent.token);
  if (!ctx.breweryId) throw new Error("Missing brewery");
  const owner = { breweryId, userId: person.id, roles: ["admin" as const], db: await asUser(person.email) };
  const seed = crypto.randomUUID();
  for (const [name, value] of Object.entries({ SLACK_MGR_BREWERY_ID: breweryId, SLACK_MGR_TEAM_ID: "T1", SLACK_MGR_CHANNEL_ID: channel,
    SLACK_BOT_TOKEN: "xoxb-fixture", SLACK_MGR_SIGNING_SECRET: secret, SLACK_AGENT_CLIENT_ID: agent.clientId,
    SLACK_AGENT_REFRESH_TOKEN: seed, ANTHROPIC_API_KEY: "fixture", APP_URL: "https://mgr.test" })) vi.stubEnv(name, value);
  const settings = (agentEnabled: boolean, destination = channel, repliesEnabled = true) => runCommand("set_slack_bot_settings", {
    channel: destination, connected: !!destination, agentEnabled, repliesEnabled,
  }, owner);
  await settings(automatic);
  if (automatic) {
    const grant = await leaseSlackGrant(breweryId, sha256(seed));
    if (!grant || !("lease" in grant)) throw new Error("No grant");
    await saveSlackGrant(breweryId, grant.lease, agent.token, seed, 3600);
  }
  const pending = async () => (await unwrap(ctx.db.rpc("list_slack_messages", { p_brewery: breweryId })))!;
  const age = () => sql(`update private.slack_messages set created_at=now()-interval '31 seconds' where brewery_id='${breweryId}'`);
  return { agent, ctx, owner, settings, breweryId, pending, age };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); scheduled.mockClear(); cooldown.mockReset(); });

describe("MGR bot", () => {
  it("verifies the exact signed challenge, rejects stale, future and forged requests, and protects recovery", async () => {
    vi.stubEnv("SLACK_MGR_SIGNING_SECRET", secret);
    const payload = { type: "url_verification", challenge: "once" };
    expect(await (await POST(signed(payload))).json()).toEqual({ challenge: "once" });
    for (const request of [signed(payload, -301), signed(payload, 302), signed(payload, 0, "wrong")]) {
      expect((await POST(request)).status).toBe(401);
    }
    expect((await recover(new Request("https://mgr.test", { method: "POST" }))).status).toBe(401);
  });

  it("stores human roots and replies only, newest first, and never reopens a handled retry", async () => {
    const { pending, ctx, breweryId, settings } = await setup();
    for (const invalid of [{ bot_id: "B1" }, { bot_profile: {} }, { app_id: "A1" }, { user: "UBOT" }, { subtype: "bot_message" },
      { subtype: "message_changed" }, { subtype: "message_deleted" }, { channel_type: "im" }, { channel_type: "mpim" },
      { channel: "D12345678" }, { channel: "COTHER123" }, { user: undefined }]) expect((await deliver(invalid)).status).toBe(200);
    await deliver({}, "T2");
    expect(await pending()).toEqual([]);
    await deliver();
    await deliver({ ts: reply, thread_ts: root, text: "In Pittsburgh", channel_type: "group" });
    const messages = await pending();
    expect(messages.map(m => [m.ts, m.thread_ts])).toEqual([[reply, root], [root, root]]);
    await unwrap(ctx.db.rpc("mark_slack_message_handled", { p_brewery: breweryId, p_message: messages[1].messageId }));
    await deliver();
    expect(await pending()).toEqual([messages[0]]);
    expect(scheduled).not.toHaveBeenCalled();
    await settings(false, "GOTHER123");
    expect(await pending()).toEqual([]);
    await expect(postInSlack(ctx, messages[0].messageId, { emoji: "eyes" })).rejects.toMatchObject({ code: "not_found" });
    expect((await ctx.db.rpc("mark_slack_message_handled", { p_brewery: breweryId, p_message: messages[0].messageId })).error?.code).toBe("MG404");
    expect((await ctx.db.rpc("create_agent_proposal", { p_brewery: breweryId, p_command: "create_location", p_input: {}, p_slack_message: messages[0].messageId })).error?.code).toBe("MG404");
    await settings(false, "", false);
    await expect(pending()).rejects.toThrow(/disconnected/);
  });

  it("serializes concurrent replies across different messages of one thread and audits the bot post", async () => {
    const { pending, ctx, breweryId, agent, settings } = await setup();
    await deliver(); await deliver({ ts: reply, thread_ts: root });
    const messages = await pending();
    const original = fetch;
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (!String(url).startsWith("https://slack.com/api/")) return original(url, init);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer xoxb-fixture");
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, channel, ts: "1800000001.000001" });
    });
    const results = await Promise.allSettled(messages.map(m => postInSlack(ctx, m.messageId, { purpose: "clarify", text: "Which location?" })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")?.reason.code).toBe("conflict");
    expect(posts).toEqual([expect.objectContaining({ channel, thread_ts: root, reply_broadcast: false, mrkdwn: false, text: "Could you clarify: Which location?" })]);
    expect(sql(`select actor_id,client_id,text,ts from private.slack_posts where brewery_id='${breweryId}'`)).toEqual([
      `${agent.userId}|${agent.clientId}|Could you clarify: Which location?|1800000001.000001`,
    ]);
    await postInSlack(ctx, messages[0].messageId, { emoji: "eyes" });
    expect(posts[1]).toEqual({ channel, timestamp: reply, name: "eyes" });
    await settings(false, channel, false);
    await expect(postInSlack(ctx, messages[0].messageId, { emoji: "white_check_mark" })).rejects.toThrow(/off/);
    expect(posts).toHaveLength(2);
  });

  it("rejects broadcasts, markup, arbitrary reactions and destination overrides", () => {
    for (const text of ["@channel", "@here", "<!channel>", "<!here>", "X".repeat(501), "*bold*"]) {
      expect(slackReply.safeParse({ purpose: "confirm", text }).success).toBe(false);
    }
    expect(slackReply.safeParse({ purpose: "confirm", text: "Got it", channel: "D1" }).success).toBe(false);
    expect(slackReaction.safeParse({ emoji: "fire" }).success).toBe(false);
  });

  it("acknowledges without waiting, coalesces a burst, and cancels running and queued work", async () => {
    const { breweryId, age, settings } = await setup(true);
    const start = Date.now();
    expect((await deliver()).status).toBe(200);
    expect(Date.now() - start).toBeLessThan(3000);
    age();
    await deliver({ ts: reply, thread_ts: root });
    await deliver({ ts: reply, thread_ts: root });
    expect(scheduled).toHaveBeenCalledTimes(2);
    expect(await claimSlackRun(breweryId, root)).toBeNull();
    age();
    const claims = await Promise.all([claimSlackRun(breweryId, root), claimSlackRun(breweryId)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)?.messages.map(m => m.ts)).toEqual([root, reply]);
    await deliver({ ts: "1800000000.000003" });
    await settings(false);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual(["cancelled"]);
    await settings(true); age();
    expect(await claimSlackRun(breweryId)).toBeNull();
  });

  it.each(["overlapping follow-up", "hourly recovery"])("drains ready batches once: %s", async mode => {
    const { breweryId, age, pending } = await setup(true);
    await deliver();
    if (mode === "hourly recovery") await deliver({ ts: reply });
    age();
    const original = fetch;
    let calls = 0;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== "https://api.anthropic.com/v1/messages") return original(url, init);
      if (++calls === 1 && mode === "overlapping follow-up") {
        await deliver({ ts: reply, thread_ts: root, text: "One correction" });
        age();
        await processSlackThread(root);
      }
      return Response.json({ content: [{ type: "tool_use", id: "handled", name: "mark_slack_message_handled", input: {} }],
        stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 2 } });
    });
    if (mode === "hourly recovery") {
      vi.stubEnv("SLACK_AGENT_JOB_SECRET", "recovery-test");
      const response = await recover(new Request("https://mgr.test", { method: "POST", headers: { authorization: "Bearer recovery-test" } }));
      expect(response.status).toBe(204);
    } else {
      await processSlackThread(root);
    }
    expect(await pending()).toEqual([]);
    expect(calls).toBe(2);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual(["completed", "completed"]);
  });

  it.each(["resume", "cancel"])("respects another invocation's reply limit and the kill switch: %s", async mode => {
    const { breweryId, ctx, age, pending, settings } = await setup(true);
    const posts = interceptProviders([
      { name: "reply_in_slack_thread", input: { purpose: "confirm", text: "West is the corrected name." } },
      { name: "mark_slack_message_handled", input: {} },
    ]);
    await deliver();
    const first = (await pending())[0];
    await deliver({ ts: reply, thread_ts: root, text: "I meant West" });
    await postInSlack(ctx, first.messageId, { purpose: "clarify", text: "Which name?" });
    await unwrap(ctx.db.rpc("mark_slack_message_handled", { p_brewery: breweryId, p_message: first.messageId }));
    age();
    cooldown.mockImplementationOnce(async () => {
      sql(`update private.slack_posts set created_at=now()-interval '31 seconds' where brewery_id='${breweryId}'`);
      if (mode === "cancel") await settings(false);
    });
    await processSlackThread(root);
    expect(cooldown).toHaveBeenCalledOnce();
    expect(posts).toHaveLength(mode === "resume" ? 2 : 1);
    expect(await pending()).toHaveLength(mode === "resume" ? 0 : 1);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual([mode === "resume" ? "completed" : "cancelled"]);
  });

  it("runs one agent for the burst, proposes but never executes, and records usage and the actual reply", async () => {
    const { breweryId, age, pending } = await setup(true);
    await deliver(); await deliver({ ts: reply, thread_ts: root, text: "Call it West" }); age();
    const posts = interceptProviders([
      { name: "run_query", input: { name: "get_today", input: {} } },
      { name: "propose_command", input: { name: "create_location", input: { name: "West", uses: ["warehouse"] } } },
      { name: "reply_in_slack_thread", input: { purpose: "proposal", text: "adding West as a warehouse" } },
      { name: "mark_slack_message_handled", input: {} },
    ]);
    await processSlackThread(root); await deliver(); await processSlackThread(root);
    const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
    expect(run.status, JSON.stringify(run.events)).toBe("completed");
    expect(run.messages).toHaveLength(2);
    expect(run.events).toContainEqual(expect.objectContaining({ inputTokens: 22, outputTokens: 3 }));
    const [proposal] = sql(`select id,status,slack_channel,slack_thread_ts from public.agent_proposals where brewery_id='${breweryId}'`);
    expect(proposal).toContain(`|pending|${channel}|${root}`);
    expect(JSON.stringify(run.events)).toContain(proposal.split("|")[0]);
    expect(sql(`select name from public.locations where brewery_id='${breweryId}'`)).toEqual([]);
    expect(posts).toEqual([expect.objectContaining({ thread_ts: root, text: "I proposed: adding West as a warehouse — awaiting approval in MGR." })]);
    expect(await pending()).toEqual([]);
  });
});

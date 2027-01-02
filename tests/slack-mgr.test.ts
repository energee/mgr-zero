// Real signed ingress, agent OAuth, queue, approval and audit. Only the external
// provider endpoints and Next's post-response scheduler are intercepted.
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/webhooks/slack/mgr/route";
import { POST as recover } from "@/app/api/chat/jobs/slack-agent/route";
import { processSlackThread } from "@/lib/agent/slack-worker";
import { proposeCommand } from "@/lib/agent/mcp-tools";
import { issueChatLinkProof } from "@/lib/chat/linking";
import { slackRoutineConfig } from "@/lib/agent/slack-routine";
import { claimSlackRun, leaseSlackGrant, recordSlackRun, saveSlackGrant } from "@/lib/chat/jobs";
import { mgrBotConfig, postInSlack, SLACK_NOT_STARTED, SLACK_REPLY_MAX, slackReaction, slackReply } from "@/lib/chat/mgr-bot";
import type { SlackBotSettings } from "@/lib/commands/chat";
import { buildContextFromBearer } from "@/lib/commands/context";
import { runCommand, type StaffRole, unwrap } from "@/lib/commands/registry";
import { sha256 } from "@/lib/hash";
import { connectAgent } from "./agent-oauth";
import { admin, asUser, ins, makeBrewery, makeStaff, makeStaffCtx, seedCustomer, seedLocation, sql } from "./helpers";

const { scheduled, cooldown } = vi.hoisted(() => ({ scheduled: vi.fn(), cooldown: vi.fn() }));
vi.mock("node:timers/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:timers/promises")>(), setTimeout: cooldown }));
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: scheduled }));
const channel = "C12345678";
const root = "1800000000.000001";
const reply = "1800000000.000002";
const secret = "fixture-signing-key";
const statusUrl = "https://slack.com/api/assistant.threads.setStatus";
const routineUrl = "https://api.anthropic.com/v1/claude_code/routines/trig_fixture-123_abc/fire";
const routineToken = "sk-ant-oat01-routine-fixture";
const routineAcceptance = {
  type: "routine_fire", claude_code_session_id: "session_fixture-123",
  claude_code_session_url: "https://claude.ai/code/session_fixture-123",
};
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
    if (String(url) === statusUrl) return Response.json({ ok: true });
    if (String(url) === "https://slack.com/api/chat.postMessage") {
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, channel, ts: `1800000001.00000${posts.length}` });
    }
    return original(url, init);
  });
  return posts;
}
async function setup(automatic = false, routine = false) {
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
    SLACK_AGENT_REFRESH_TOKEN: seed, ANTHROPIC_API_KEY: "fixture", APP_URL: "https://mgr.test",
    CLAUDE_ROUTINE_URL: routine ? routineUrl : undefined, CLAUDE_ROUTINE_TOKEN: routine ? routineToken : undefined })) vi.stubEnv(name, value);
  const settings = (agentEnabled: boolean, destination = channel, repliesEnabled = true) => runCommand("set_slack_bot_settings", {
    channel: destination, connected: !!destination, agentEnabled, repliesEnabled,
  }, owner);
  await settings(automatic);
  if (automatic && !routine) {
    const grant = await leaseSlackGrant(breweryId, sha256(seed));
    if (!grant || !("lease" in grant)) throw new Error("No grant");
    await saveSlackGrant(breweryId, grant.lease, agent.token, seed, 3600);
  }
  const pending = async () => (await unwrap(ctx.db.rpc("list_slack_messages", { p_brewery: breweryId })))!;
  const age = () => sql(`update private.slack_messages set created_at=now()-interval '10 seconds' where brewery_id='${breweryId}'`);
  return { agent, ctx, owner, settings, breweryId, pending, age };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); scheduled.mockClear(); cooldown.mockReset(); });

describe("Slack proposal ownership", () => {
  async function linkedThread(roles: StaffRole[] = ["sales", "warehouse"]) {
    const bot = await setup(true, true);
    const { breweryId, owner } = bot;
    const requester = await makeStaffCtx(breweryId, roles);
    const team = `T${crypto.randomUUID().slice(0, 8)}`;
    vi.stubEnv("SLACK_MGR_TEAM_ID", team);
    const installation = await unwrap(admin.from("chat_installations").insert({
      brewery_id: breweryId, provider: "slack", external_installation_id: team, state: "active",
      display_label: "Brewery", installer_user_id: owner.userId, token_store_key: `slack:installation:${team}`,
    }).select("id").single().throwOnError());
    const proof = await issueChatLinkProof(admin, installation.id, "U1", "different-address@slack.example");
    await runCommand("consume_chat_link_proof", { proof: proof.proof }, requester);
    const location = await seedLocation(breweryId);
    const bin = { name: "create_bin", input: { locationId: location.id, name: "Pantry" } };
    return { ...bot, requester, team, bin, linkId: proof.linkId, installationId: installation.id };
  }

  it.each([null, "full_name", "name"])("routes a routine to the verified sender with %s and commits only as the reviewer", async (nameKey) => {
    const { ctx, owner, requester, breweryId, team, bin, age } = await linkedThread();
    if (nameKey) expect((await requester.db.auth.updateUser({ data: { [nameKey]: " Casey Miller " } })).error).toBeNull();
    await deliver({ text: "Add a bin" }, team);
    await deliver({ ts: reply, thread_ts: root, text: "Call it Pantry" }, team);
    age();
    const run = (await claimSlackRun(breweryId, root))!;
    await recordSlackRun(run.id, { provider: "routine" });
    const { proposalId } = await proposeCommand(ctx, bin, run.id);
    const account = await requester.db.auth.getUser();
    expect(await runCommand("list_agent_proposals", {}, requester)).toMatchObject([{
      id: proposalId, slack_thread_ts: root,
      slack_requester_name: nameKey ? `Casey Miller <${account.data.user!.email}>` : account.data.user!.email,
      slack_agent_name: "Test agent",
    }]);
    expect(await runCommand("list_agent_proposals", {}, owner)).toEqual([]);
    await expect(runCommand("get_proposal_status", { proposalId }, owner)).rejects.toMatchObject({ code: "not_found" });
    await expect(runCommand("approve_agent_proposal", { proposalId }, owner)).rejects.toMatchObject({ code: "conflict" });
    await expect(runCommand("decline_agent_proposal", { proposalId }, owner)).rejects.toMatchObject({ code: "conflict" });
    expect(await runCommand("get_proposal_status", { proposalId }, ctx)).toMatchObject({ status: "pending" });
    const posts = interceptProviders([]);
    await postInSlack(ctx, run.messages[1].messageId!, { purpose: "proposal", text: "adding Pantry", proposalId });
    expect(posts).toMatchObject([{ thread_ts: root }]);
    expect(await runCommand("approve_agent_proposal", { proposalId }, requester)).toEqual({ status: "committed" });
    expect(sql(`select actor_id from private.command_requests where request_id=(select request_id from public.agent_proposals where id='${proposalId}')`)).toEqual([requester.userId]);
    expect(await runCommand("get_proposal_status", { proposalId }, ctx)).toMatchObject({ status: "committed" });
    await expect(runCommand("approve_agent_proposal", { proposalId }, requester)).rejects.toMatchObject({ code: "conflict" });
  });

  it("cannot send another command to a staff inbox with a forged, reused or mismatched permit", async () => {
    const { ctx, owner, requester, breweryId, team, bin, pending } = await linkedThread();
    await deliver({}, team);
    const message = (await pending())[0].messageId;
    const gate = { p_brewery: breweryId, p_actor: owner.userId, p_client: ctx.agent!.clientId, p_command: bin.name,
      p_roles: ["warehouse" as const], p_message: message, p_run: null };
    expect((await ctx.db.rpc("prepare_slack_proposal", gate)).error?.code).toBe("42501");
    const permit = await unwrap(admin.rpc("prepare_slack_proposal", gate));
    const args = { p_brewery: breweryId, p_slack_message: message, p_command: bin.name, p_input: bin.input, p_permit: permit };
    expect((await ctx.db.rpc("create_agent_proposal", { ...args, p_command: "create_location" })).error?.code).toBe("42501");
    const result = await unwrap(ctx.db.rpc("create_agent_proposal", args)) as { id: string };
    expect((await ctx.db.rpc("create_agent_proposal", args)).error?.code).toBe("42501");
    expect(await runCommand("decline_agent_proposal", { proposalId: result.id }, requester)).toEqual({ status: "declined" });
    expect(await runCommand("list_agent_proposals", {}, requester)).toEqual([]);
  });

  it("hands back the waiting proposal when the same person would decide it again", async () => {
    const { ctx, owner, requester, team, bin, pending, installationId } = await linkedThread();
    const proof = await issueChatLinkProof(admin, installationId, "U2", "owner@slack.example");
    await runCommand("consume_chat_link_proof", { proof: proof.proof }, owner);
    await deliver({ user: "U2" }, team);
    const propose = async () => proposeCommand(ctx, { ...bin, slackMessageId: (await pending())[0].messageId });
    const first = await propose();
    expect(await propose()).toEqual({ ...first, alreadyWaiting: true });
    // A second person in the thread sends the decision to the agent's own person, who is the same Admin here.
    await deliver({ ts: reply, thread_ts: root, user: "U1", text: "Yes please" }, team);
    expect(await propose()).toEqual({ ...first, alreadyWaiting: true });
    expect(await runCommand("list_agent_proposals", {}, owner)).toMatchObject([{ id: first.proposalId }]);
    expect(await runCommand("list_agent_proposals", {}, requester)).toEqual([]);
  });

  it("uses the same requester for manual Slack proposals and rechecks roles before executing", async () => {
    const { ctx, requester, team, bin, pending, breweryId } = await linkedThread();
    await deliver({}, team);
    const { proposalId } = await proposeCommand(ctx, { ...bin, slackMessageId: (await pending())[0].messageId });
    expect(await runCommand("list_agent_proposals", {}, requester)).toMatchObject([{ id: proposalId }]);
    sql(`update public.brewery_users set roles='{sales}' where brewery_id='${breweryId}' and user_id='${requester.userId}'`);
    expect(await runCommand("approve_agent_proposal", { proposalId }, { ...requester, roles: ["sales"] })).toMatchObject({ status: "failed" });
    expect(sql(`select name from public.bins where brewery_id='${breweryId}' and name='Pantry'`)).toEqual([]);
  });

  async function announcedProposal(words = "adding Pantry") {
    const bot = await linkedThread();
    await deliver({}, bot.team);
    const messageId = (await bot.pending())[0].messageId;
    const { proposalId } = await proposeCommand(bot.ctx, { ...bot.bin, slackMessageId: messageId });
    const posts = interceptProviders([]);
    await postInSlack(bot.ctx, messageId, { purpose: "proposal", text: words, proposalId });
    scheduled.mockClear();
    /** Run what the decision scheduled for after its response, then return what the thread heard. */
    const heard = async () => {
      for (const [task] of scheduled.mock.calls) await task();
      return posts.slice(1);
    };
    return { ...bot, messageId, proposalId, heard };
  }

  it.each([
    ["approve_agent_proposal", {}, "Done: adding Pantry."],
    ["approve_agent_proposal", { edits: { name: "Larder" } }, "Done, with changes made in MGR: adding Pantry."],
    ["decline_agent_proposal", {}, "Declined: adding Pantry."],
  ])("tells the thread after %s %j", async (command, input, text) => {
    const { requester, proposalId, heard } = await announcedProposal();
    await runCommand(command, { proposalId, ...input }, requester);
    expect(await heard()).toMatchObject([{ channel, thread_ts: root, text, reply_broadcast: false }]);
    expect(sql(`select text from private.slack_posts where proposal_id='${proposalId}' and outcome and ts is not null`)).toEqual([text]);
  });

  it.each([
    ["starting Hazy IPA from BT2; next, its counts, then Stout", "starting Hazy IPA from BT2"],
    ["moving 0.5 bbl. of Mt. Hood IPA to St. Paul", "moving 0.5 bbl. of Mt. Hood IPA to St. Paul"],
  ])("leaves the next steps out of an outcome: %s", async (words, change) => {
    const { requester, proposalId, heard } = await announcedProposal(words);
    await runCommand("decline_agent_proposal", { proposalId }, requester);
    expect(await heard()).toMatchObject([{ text: `Declined: ${change}.` }]);
  });

  it("tells the thread a change failed without giving the reason", async () => {
    const { requester, breweryId, proposalId, heard } = await announcedProposal();
    sql(`update public.brewery_users set roles='{sales}' where brewery_id='${breweryId}' and user_id='${requester.userId}'`);
    expect(await runCommand("approve_agent_proposal", { proposalId }, { ...requester, roles: ["sales"] })).toMatchObject({ status: "failed" });
    expect(await heard()).toMatchObject([{ thread_ts: root, text: "Didn’t go through: adding Pantry." }]);
  });

  it("leaves the agent its reply slot after an outcome", async () => {
    const { ctx, breweryId, messageId, requester, proposalId, heard } = await announcedProposal();
    sql(`update private.slack_posts set created_at=now()-interval '31 seconds' where brewery_id='${breweryId}'`);
    await runCommand("decline_agent_proposal", { proposalId }, requester);
    expect(await heard()).toHaveLength(1);
    await postInSlack(ctx, messageId, { purpose: "clarify", text: "Which bin instead?" });
    await expect(postInSlack(ctx, messageId, { purpose: "clarify", text: "Which one?" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("stays quiet when replies are off", async () => {
    const { requester, settings, proposalId, heard } = await announcedProposal();
    await settings(true, channel, false);
    await runCommand("decline_agent_proposal", { proposalId }, requester);
    expect(await heard()).toEqual([]);
  });

  it("stays quiet about a proposal the thread never heard of", async () => {
    const { ctx, requester, team, bin, pending } = await linkedThread();
    await deliver({}, team);
    const { proposalId } = await proposeCommand(ctx, { ...bin, slackMessageId: (await pending())[0].messageId });
    const posts = interceptProviders([]);
    scheduled.mockClear();
    await runCommand("decline_agent_proposal", { proposalId }, requester);
    for (const [task] of scheduled.mock.calls) await task();
    expect(posts).toEqual([]);
  });

  it("never posts announcement text an agent stored without MGR sending it", async () => {
    const { ctx, breweryId, requester, team, bin, pending } = await linkedThread();
    await deliver({}, team);
    const messageId = (await pending())[0].messageId;
    const { proposalId } = await proposeCommand(ctx, { ...bin, slackMessageId: messageId });
    await ctx.db.rpc("reserve_slack_post", { p_brewery: breweryId, p_message: messageId, p_reaction: false, p_proposal: proposalId,
      p_text: "I proposed <!channel> https://evil.example. It needs approval in MGR." }).throwOnError();
    const posts = interceptProviders([]);
    scheduled.mockClear();
    await runCommand("approve_agent_proposal", { proposalId }, requester);
    for (const [task] of scheduled.mock.calls) await task();
    expect(posts).toEqual([]);
  });

  it("keeps the decision when Slack refuses the outcome", async () => {
    const { ctx, requester, proposalId, heard } = await announcedProposal();
    const original = fetch;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === "https://slack.com/api/chat.postMessage" ? Response.json({ ok: false, error: "channel_not_found" }) : original(url, init));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await runCommand("approve_agent_proposal", { proposalId }, requester)).toEqual({ status: "committed" });
    expect(await heard()).toEqual([]);
    expect(warn).toHaveBeenCalledWith("slack_proposal_outcome_failed");
    expect(await runCommand("get_proposal_status", { proposalId }, ctx)).toMatchObject({ status: "committed" });
  });

  it.each(["permission", "unlinked", "workspace", "unknown root", "another participant", "removed member", "unlinked after delivery"])(
    "leaves the proposal with the connecting Admin: %s", async reason => {
      const { ctx, requester, owner, team, bin, pending, breweryId, linkId } = await linkedThread();
      if (reason === "workspace") vi.stubEnv("SLACK_MGR_TEAM_ID", "TOTHER");
      if (reason === "another participant") {
        await deliver({ user: "U2" }, team);
        await ctx.db.rpc("mark_slack_message_handled", { p_brewery: breweryId, p_message: (await pending())[0].messageId }).throwOnError();
      }
      const replying = reason === "unknown root" || reason === "another participant";
      await deliver({ user: reason === "unlinked" ? "U2" : "U1", ...(replying && { ts: reply, thread_ts: root }) }, reason === "workspace" ? "TOTHER" : team);
      if (reason === "unlinked after delivery") await runCommand("unlink_chat_user", { linkId }, owner);
      if (reason === "removed member") sql(`delete from public.brewery_users where brewery_id='${breweryId}' and user_id='${requester.userId}'`);
      const change = reason === "permission" ? { name: "create_location", input: { name: "West", uses: ["warehouse"] } } : bin;
      const { proposalId } = await proposeCommand(ctx, { ...change, slackMessageId: (await pending())[0].messageId });
      // A linked requester can lack approval rights. The other cases have no verified sender.
      const sender = reason === "permission" ? (await requester.db.auth.getUser()).data.user!.email : null;
      expect(await runCommand("list_agent_proposals", {}, owner)).toMatchObject([{ id: proposalId, slack_requester_name: sender }]);
      expect((await requester.db.from("agent_proposals").select("id").eq("id", proposalId)).data).toEqual([]);
      expect(await runCommand("decline_agent_proposal", { proposalId }, owner)).toMatchObject({ status: "declined" });
    });

  // #2879: cancel_order lists Warehouse, but the database lets it cancel only a taproom transfer.
  // The person who gets the proposal must be one whose approval works.
  it.each([
    ["warehouse", "wholesale", "connecting Admin"],
    ["warehouse", "taproom_transfer", "requester"],
    ["sales", "wholesale", "requester"],
  ] as const)("sends %s's request to cancel a %s order to the %s, who can approve it", async (role, kind, reviewer) => {
    const { ctx, requester, owner, team, bin, pending, breweryId } = await linkedThread([role]);
    const customer = await seedCustomer(breweryId);
    const taproom = await seedLocation(breweryId, { name: "Taproom", uses: ["taproom"] });
    const party = kind === "wholesale" ? { customer_id: customer.customerId, ship_to_id: customer.shipToId } : { to_location_id: taproom.id };
    const order = await ins("orders", { brewery_id: breweryId, kind, status: "submitted", from_location_id: bin.input.locationId,
      sale_channel_id: customer.saleChannelId, created_by: owner.userId, ...party });
    await deliver({ text: "Cancel that order" }, team);
    const { proposalId } = await proposeCommand(ctx, { name: "cancel_order", input: { orderId: order.id, reason: "Typed twice" }, slackMessageId: (await pending())[0].messageId });
    const [gets, other] = reviewer === "requester" ? [requester, owner] : [owner, requester];
    expect(await runCommand("list_agent_proposals", {}, other)).toEqual([]);
    expect(await runCommand("approve_agent_proposal", { proposalId }, gets)).toEqual({ status: "committed" });
    expect(sql(`select status from public.orders where id='${order.id}'`)).toEqual(["cancelled"]);
  });

  it("proposes nothing when the order to cancel cannot be read", async () => {
    const { ctx, team, pending, breweryId } = await linkedThread(["warehouse"]);
    await deliver({ text: "Cancel that order" }, team);
    await expect(proposeCommand(ctx, { name: "cancel_order", input: { orderId: crypto.randomUUID(), reason: "Typed twice" }, slackMessageId: (await pending())[0].messageId })).rejects.toThrow();
    expect(sql(`select id from public.agent_proposals where brewery_id='${breweryId}'`)).toEqual([]);
  });
});

describe("Slack routine configuration", () => {
  it("distinguishes absent configuration from valid routine credentials", () => {
    vi.stubEnv("CLAUDE_ROUTINE_URL", undefined);
    vi.stubEnv("CLAUDE_ROUTINE_TOKEN", undefined);
    expect(slackRoutineConfig()).toBeUndefined();
    vi.stubEnv("CLAUDE_ROUTINE_URL", routineUrl);
    vi.stubEnv("CLAUDE_ROUTINE_TOKEN", routineToken);
    expect(slackRoutineConfig()).toEqual({ url: routineUrl, token: routineToken });
  });

  it.each([
    [undefined, routineToken], [routineUrl, undefined], ["", ""], [routineUrl, ""],
    [routineUrl, "token\nsecret"], [routineUrl, " token "], [routineUrl, "token\n"],
    [`${routineUrl}\n`, routineToken], [` ${routineUrl}`, routineToken],
    [routineUrl.replace("https:", "http:"), routineToken],
    [routineUrl.replace("api.anthropic.com", "api.anthropic.com.evil.test"), routineToken],
    [routineUrl.replace("api.anthropic.com", "api.anthropic.com@evil.test"), routineToken],
    [routineUrl.replace("api.anthropic.com", "api.anthropic.com:443"), routineToken],
    [routineUrl.replace("api.anthropic.com", "evil.test"), routineToken],
    [routineUrl.replace("trig_fixture-123_abc", "trig_"), routineToken],
    [routineUrl.replace("trig_fixture-123_abc", "trig_bad%2Fid"), routineToken],
    [`${routineUrl}?token=secret`, routineToken], [`${routineUrl}#secret`, routineToken],
    [`${routineUrl}/`, routineToken], [routineUrl.replace("/fire", "/other"), routineToken],
  ])("rejects incomplete credentials or an unsafe destination: %s", (url, token) => {
    vi.stubEnv("CLAUDE_ROUTINE_URL", url);
    vi.stubEnv("CLAUDE_ROUTINE_TOKEN", token);
    expect(slackRoutineConfig()).toBeNull();
  });
});

describe("Slack routine dispatch", () => {
  it("keeps the original API and grant configuration when no routine variable is present", async () => {
    const { breweryId } = await setup(true);
    expect(slackRoutineConfig()).toBeUndefined();
    expect(mgrBotConfig(breweryId)).toEqual({ defaultChannel: channel, agentConfigured: true });
    vi.stubEnv("SLACK_AGENT_REFRESH_TOKEN", undefined);
    expect(mgrBotConfig(breweryId)?.agentConfigured).toBe(false);
  });

  it("uses only subscription credentials and exposes only a configured flag", async () => {
    const { breweryId } = await setup(true, true);
    for (const name of ["ANTHROPIC_API_KEY", "SLACK_AGENT_CLIENT_ID", "SLACK_AGENT_REFRESH_TOKEN"]) vi.stubEnv(name, undefined);
    expect(mgrBotConfig(breweryId)).toEqual({ defaultChannel: channel, agentConfigured: true });
    vi.stubEnv("CLAUDE_ROUTINE_TOKEN", undefined);
    expect(mgrBotConfig(breweryId)).toEqual({ defaultChannel: channel, agentConfigured: false });
    vi.stubEnv("CLAUDE_ROUTINE_URL", undefined);
    expect(mgrBotConfig(breweryId)).toEqual({ defaultChannel: channel, agentConfigured: false });
  });

  it("coalesces signed webhook bursts and parallel after/recovery jobs into one fire without completing the run", async () => {
    const { breweryId, age, pending } = await setup(true, true);
    for (const name of ["ANTHROPIC_API_KEY", "SLACK_AGENT_CLIENT_ID", "SLACK_AGENT_REFRESH_TOKEN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("SLACK_AGENT_JOB_SECRET", "recovery-test");
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    const original = fetch;
    const fires = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
      expect(Object.fromEntries(new Headers(init?.headers).entries())).toEqual({
        authorization: `Bearer ${routineToken}`, "content-type": "application/json",
        "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01",
      });
      const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
      expect(JSON.parse(String(init?.body))).toEqual({ text: JSON.stringify({ slackRunId: run.id }) });
      expect(run.status).toBe("running");
      expect(run.events).toEqual([{ provider: "routine" }]);
      expect(run.messages.map((m: { ts: string }) => m.ts)).toEqual([root, reply]);
      return Response.json(routineAcceptance);
    });
    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === routineUrl) return fires(url, init);
      if (String(url).startsWith("https://api.anthropic.com/")) throw new Error("Paid API must not be called");
      return original(url, init);
    });
    expect((await deliver()).status).toBe(200);
    age();
    await deliver({ ts: reply, thread_ts: root, text: "Call it West" });
    await deliver({ ts: reply, thread_ts: root, text: "Call it West" });
    expect(scheduled).toHaveBeenCalledTimes(2);
    sql(`update private.slack_messages set created_at=now()-interval '8 seconds' where brewery_id='${breweryId}' and ts='${reply}'`);
    await Promise.all(scheduled.mock.calls.map(([job]) => job()));
    expect(cooldown.mock.calls).toEqual([[10_000], [10_000]]);
    expect(fires).not.toHaveBeenCalled();
    age();
    const response = await Promise.all([
      ...scheduled.mock.calls.map(([job]) => job()),
      recover(new Request("https://mgr.test", { method: "POST", headers: { authorization: "Bearer recovery-test" } })),
    ]);
    expect(response.at(-1)?.status).toBe(204);
    await deliver();
    await processSlackThread(root);
    expect(fires).toHaveBeenCalledOnce();
    expect(timeouts).toHaveBeenCalledWith(10_000);
    expect(await pending()).toHaveLength(2);
    const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
    expect(run.status).toBe("running");
    expect(run.finished_at).toBeNull();
    expect(run.events).toEqual([{ provider: "routine" }, { sessionId: routineAcceptance.claude_code_session_id, httpStatus: 200 }]);
    expect(sql(`select brewery_id from private.slack_agent_grants where brewery_id='${breweryId}'`)).toEqual([]);
  });

  it.each(["url only", "token only", "empty url", "empty token", "unsafe url"])("does not claim or fall back with %s", async mode => {
    const { breweryId, age, pending } = await setup(true, true);
    if (mode === "url only") vi.stubEnv("CLAUDE_ROUTINE_TOKEN", undefined);
    if (mode === "token only") vi.stubEnv("CLAUDE_ROUTINE_URL", undefined);
    if (mode === "empty url") vi.stubEnv("CLAUDE_ROUTINE_URL", "");
    if (mode === "empty token") vi.stubEnv("CLAUDE_ROUTINE_TOKEN", "");
    if (mode === "unsafe url") vi.stubEnv("CLAUDE_ROUTINE_URL", "https://evil.test/fire");
    const original = fetch;
    const external = vi.fn();
    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).startsWith("https://api.anthropic.com/") || String(url).startsWith("https://evil.test/")) {
        external();
        throw new Error("No provider should be called");
      }
      return original(url, init);
    });
    await deliver();
    age();
    await Promise.all(scheduled.mock.calls.map(([job]) => job()));
    await processSlackThread();
    expect(mgrBotConfig(breweryId)?.agentConfigured).toBe(false);
    expect(external).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(1);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual([]);
    expect(sql(`select queued from private.slack_messages where brewery_id='${breweryId}'`)).toEqual(["t"]);
    expect(sql(`select brewery_id from private.slack_agent_grants where brewery_id='${breweryId}'`)).toEqual([]);
  });

  it.each(["empty", "invalid json", "unknown id", "changed type", "network", "timeout"])(
    "allows a real connector callback after %s without refiring or disclosing the response", async mode => {
      const { ctx, breweryId, age, pending } = await setup(true, true);
      const original = fetch;
      const fire = vi.fn(async () => {
        if (mode === "network") throw new TypeError(`Lost response ${routineToken}`);
        if (mode === "timeout") throw new DOMException(`Timed out ${routineToken}`, "TimeoutError");
        if (mode === "empty") return new Response(null, { status: 204 });
        if (mode === "invalid json") return new Response(routineToken);
        if (mode === "unknown id") return Response.json({ claude_code_session_id: routineToken });
        return Response.json({ ...routineAcceptance, type: "session", detail: routineToken });
      });
      const logs = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => String(url) === routineUrl ? fire() : original(url, init));
      await deliver(); age();
      await processSlackThread(root);
      await deliver();
      await processSlackThread();
      expect(fire).toHaveBeenCalledOnce();
      const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
      expect(JSON.stringify([run.events, logs.mock.calls])).not.toContain(routineToken);
      if (mode === "changed type") expect(run.events).toContainEqual(expect.objectContaining({ sessionId: routineAcceptance.claude_code_session_id }));
      else if (mode === "timeout" || mode === "network") expect(run.events).toContainEqual({ error: "slack_routine_unconfirmed" });
      else expect(run.events).toContainEqual({ httpStatus: mode === "empty" ? 204 : 200, receipt: "missing_session_id" });
      const step = (tool: string) => ctx.db.rpc("slack_routine_step", { p_brewery: breweryId, p_run: run.id, p_tool: tool }).throwOnError();
      const { data } = await step("list_slack_messages");
      expect(data.messages).toMatchObject([{ ts: root, context: false }]);
      await step("mark_slack_message_handled");
      expect(await pending()).toEqual([]);
    },
  );

  it("refuses a real redirect without forwarding the trigger or waiting on an uncertain claim", async () => {
    const { breweryId, age } = await setup(true, true);
    const paths: string[] = [];
    const server = createServer((req, res) => {
      paths.push(req.url!);
      req.resume();
      if (req.url === "/fire") res.writeHead(302, { location: "/other" });
      res.end();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a loopback server");
      const posts = interceptProviders([]);
      const original = fetch;
      vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) =>
        original(String(url) === routineUrl ? `http://127.0.0.1:${address.port}/fire` : url, init));
      vi.spyOn(console, "error").mockImplementation(() => {});
      await deliver(); age();
      await processSlackThread(root);
      expect(paths).toEqual(["/fire"]);
      expect(sql(`select status,events->-1->>'httpStatus' from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual(["failed|302"]);
      expect(posts).toHaveLength(1);
    } finally {
      await server[Symbol.asyncDispose]();
    }
  });

  it.each(["rejected", "rate limited"])(
    "fails safely once without draining queued batches after %s", async mode => {
      const { breweryId, age, pending } = await setup(true, true);
      const posts = interceptProviders([]);
      const original = fetch;
      const fires = vi.fn(async () => {
        return Response.json({ error: routineToken }, { status: mode === "rate limited" ? 429 : 401 });
      });
      const logs = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => String(url) === routineUrl ? fires() : original(url, init));
      await deliver();
      await deliver({ ts: reply });
      age();
      await processSlackThread();
      expect(fires).toHaveBeenCalledOnce();
      const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
      expect(run.status).toBe("failed");
      const httpStatus = mode === "rate limited" ? 429 : 401;
      expect(run.events).toEqual([{ provider: "routine" }, { error: "slack_routine_failed", httpStatus }]);
      expect(JSON.stringify(logs.mock.calls)).not.toContain(routineToken);
      expect(logs).toHaveBeenCalledWith("slack_routine_failed", { runId: run.id, httpStatus });
      expect(await pending()).toHaveLength(2);
      expect(sql(`select queued,count(*) from private.slack_messages where brewery_id='${breweryId}' group by queued order by queued`)).toEqual(["f|1", "t|1"]);
      await processSlackThread(run.thread_ts);
      expect(fires).toHaveBeenCalledOnce();
      expect(posts).toMatchObject([{ channel, thread_ts: run.thread_ts, text: SLACK_NOT_STARTED, reply_broadcast: false }]);
      // Recovery may claim untouched work, but never the failed trigger's batch.
      fires.mockImplementationOnce(async () => Response.json(routineAcceptance));
      vi.stubEnv("SLACK_AGENT_JOB_SECRET", "recovery-test");
      expect((await recover(new Request("https://mgr.test", {
        method: "POST", headers: { authorization: "Bearer recovery-test" },
      }))).status).toBe(503);
      expect(fires).toHaveBeenCalledTimes(2);
      expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}' order by created_at`)).toEqual(["failed", "running"]);
      expect(await pending()).toHaveLength(2);
    },
  );

  /** One request whose Fire answers `status`, and what Slack, Chat settings and the hourly job then say. */
  async function firedRequest(status: number, replies = true) {
    const bot = await setup(true, true);
    if (!replies) await bot.settings(true, channel, false);
    const posts = interceptProviders([]);
    const original = fetch;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === routineUrl ? Promise.resolve(Response.json(status < 300 ? routineAcceptance : {}, { status })) : original(url, init));
    await deliver(); bot.age();
    await processSlackThread(root);
    vi.stubEnv("SLACK_AGENT_JOB_SECRET", "recovery-test");
    const job = () => recover(new Request("https://mgr.test", { method: "POST", headers: { authorization: "Bearer recovery-test" } }));
    const unanswered = async () => (await runCommand("get_slack_bot_settings", {}, bot.owner) as SlackBotSettings).unanswered;
    const changeRun = (change: string) => sql(`update private.slack_agent_runs set ${change} where brewery_id='${bot.breweryId}'`);
    return { ...bot, posts, job, unanswered, changeRun };
  }

  it("tells the thread, the Admin and the hourly job about a refused trigger, until someone answers", async () => {
    const { ctx, pending, posts, job, unanswered } = await firedRequest(401);
    expect(posts).toMatchObject([{ thread_ts: root, text: SLACK_NOT_STARTED }]);
    expect(SLACK_NOT_STARTED.length).toBeLessThanOrEqual(SLACK_REPLY_MAX);
    expect(await unanswered()).toEqual([{ thread: root, askedAt: expect.any(String) }]);
    const failing = await job();
    expect(failing.status).toBe(503);
    expect(await failing.json()).toEqual({ unanswered: 1 });
    // MGR's own line is not an answer and does not use the agent's reply slot.
    await postInSlack(ctx, (await pending())[0].messageId, { purpose: "clarify", text: "Which warehouse?" });
    expect(await unanswered()).toEqual([]);
    expect((await job()).status).toBe(204);
  });

  it("does not claim a server error never started, but still reports it in MGR", async () => {
    const { posts, unanswered, job } = await firedRequest(500);
    expect(posts).toEqual([]);
    expect(await unanswered()).toHaveLength(1);
    expect((await job()).status).toBe(503);
  });

  it("posts nothing about a refused trigger while replies are off", async () => {
    const { posts, unanswered } = await firedRequest(401, false);
    expect(posts).toEqual([]);
    expect(await unanswered()).toHaveLength(1);
  });

  it("always lists an unanswered request, but fails the hourly job only while replies are on", async () => {
    const { unanswered, job, settings } = await firedRequest(500, false);
    expect(await unanswered()).toHaveLength(1);
    expect((await job()).status).toBe(204);
    await settings(true, channel, true);
    expect(await unanswered()).toHaveLength(1);
    expect((await job()).status).toBe(503);
  });

  it("reports a run that never finished without posting about it", async () => {
    const { posts, unanswered, job, changeRun } = await firedRequest(200);
    expect(await unanswered()).toEqual([]);
    expect((await job()).status).toBe(204);
    changeRun("created_at=now()-interval '181 seconds'");
    expect(await unanswered()).toHaveLength(1);
    expect((await job()).status).toBe(503);
    expect(posts).toEqual([]);
    expect(await unanswered()).toHaveLength(1);
  });

  it("still lists a request that ran out of time before the automatic agent was turned off", async () => {
    const { unanswered, changeRun, settings } = await firedRequest(200);
    changeRun("created_at=now()-interval '181 seconds'");
    await settings(false);
    expect(await unanswered()).toHaveLength(1);
  });

  it("leaves out handled, cancelled and old requests, and stops alerting after a day", async () => {
    const { ctx, breweryId, pending, unanswered, job, changeRun } = await firedRequest(500);
    changeRun("status='cancelled'");
    expect(await unanswered()).toEqual([]);
    changeRun("status='failed'");
    const asked = (ago: string) => sql(`update private.slack_messages set created_at=now()-interval '${ago}' where brewery_id='${breweryId}'`);
    asked("25 hours");
    expect(await unanswered()).toHaveLength(1);
    expect((await job()).status).toBe(204);
    asked("8 days");
    expect(await unanswered()).toEqual([]);
    asked("1 minute");
    expect(await unanswered()).toHaveLength(1);
    await unwrap(ctx.db.rpc("mark_slack_message_handled", { p_brewery: breweryId, p_message: (await pending())[0].messageId }));
    expect(await unanswered()).toEqual([]);
  });

  it("does not count an answer to an earlier message as an answer to a later one", async () => {
    const { ctx, breweryId, pending, unanswered } = await firedRequest(500);
    const first = (await pending())[0].messageId;
    await deliver({ ts: reply, thread_ts: root, text: "And one more" });
    sql(`update private.slack_messages set queued=false,run_id=(select run_id from private.slack_messages where id='${first}') where brewery_id='${breweryId}' and ts='${reply}'`);
    await postInSlack(ctx, first, { purpose: "clarify", text: "Which warehouse?" });
    expect(await unanswered()).toHaveLength(1);
  });

  it("reports a request the automatic agent never picked up", async () => {
    const { breweryId, owner } = await setup(true, true);
    await deliver();
    const unanswered = async () => (await runCommand("get_slack_bot_settings", {}, owner) as SlackBotSettings).unanswered;
    expect(await unanswered()).toEqual([]);
    sql(`update private.slack_messages set created_at=now()-interval '61 minutes' where brewery_id='${breweryId}'`);
    expect(await unanswered()).toHaveLength(1);
    vi.stubEnv("CLAUDE_ROUTINE_TOKEN", "");
    vi.stubEnv("SLACK_AGENT_JOB_SECRET", "recovery-test");
    expect((await recover(new Request("https://mgr.test", { method: "POST", headers: { authorization: "Bearer recovery-test" } }))).status).toBe(503);
  });

  it.each(["expiry", "completed first", "cancelled"])("keeps a follow-up's wakeup when the routine is busy: %s", async mode => {
    const { breweryId, age, settings } = await setup(true, true);
    const original = fetch;
    const fired: string[] = [];
    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== routineUrl) return original(url, init);
      fired.push(JSON.parse(JSON.parse(String(init?.body)).text).slackRunId);
      return Promise.resolve(Response.json(routineAcceptance));
    });
    await deliver(); age();
    await processSlackThread(root);
    await deliver({ ts: reply, thread_ts: root, text: "Correction" });
    await processSlackThread(root);
    age();
    await processSlackThread(); // Recovery scans must not wait for an active thread.
    expect(cooldown).not.toHaveBeenCalled();
    expect(fired).toHaveLength(1);
    cooldown.mockImplementationOnce(async (ms: number) => {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(180_000);
      if (mode === "cancelled") return settings(false);
      if (mode === "expiry") {
        sql(`update private.slack_agent_runs set created_at=now()-interval '181 seconds' where id='${fired[0]}'`);
      } else {
        sql(`update private.slack_agent_runs set status='completed',finished_at=now() where id='${fired[0]}'`);
        await processSlackThread(root);
      }
    });
    await processSlackThread(root);
    expect(cooldown).toHaveBeenCalledOnce();
    expect(fired).toHaveLength(mode === "cancelled" ? 1 : 2);
    const assigned = sql(`select ts,run_id from private.slack_messages where brewery_id='${breweryId}' order by ts`);
    expect(assigned).toEqual([`${root}|${fired[0]}`, `${reply}|${fired[1] ?? ""}`]);
  });

  it("honors a cancellation after claim and immediately before the provider call", async () => {
    const { breweryId, age, settings, pending } = await setup(true, true);
    const original = fetch;
    const fires = vi.fn();
    let cancelled = false;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === routineUrl) { fires(); return Response.json(routineAcceptance); }
      if (String(url).endsWith("/rpc/record_slack_run") && JSON.parse(String(init?.body)).p_event?.provider === "routine") {
        cancelled = true;
        await settings(false);
      }
      return original(url, init);
    });
    await deliver(); age();
    await processSlackThread(root);
    expect(cancelled).toBe(true);
    expect(fires).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(1);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual(["cancelled"]);
  });
});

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
    expect(posts).toEqual([expect.objectContaining({ channel, thread_ts: root, reply_broadcast: false, mrkdwn: false, text: "Which location?" })]);
    expect(sql(`select actor_id,client_id,text,ts from private.slack_posts where brewery_id='${breweryId}'`)).toEqual([
      `${agent.userId}|${agent.clientId}|Which location?|1800000001.000001`,
    ]);
    await postInSlack(ctx, messages[0].messageId, { emoji: "eyes" });
    expect(posts[1]).toEqual({ channel, timestamp: reply, name: "eyes" });
    await settings(false, channel, false);
    await expect(postInSlack(ctx, messages[0].messageId, { emoji: "white_check_mark" })).rejects.toThrow(/off/);
    expect(posts).toHaveLength(2);
  });

  it("rejects broadcasts, markup, arbitrary reactions and destination overrides", () => {
    for (const text of ["@channel", "@here", "<!channel>", "<!here>", "X".repeat(SLACK_REPLY_MAX + 1), "*bold*"]) {
      expect(slackReply.safeParse({ purpose: "confirm", text }).success).toBe(false);
    }
    expect(slackReply.safeParse({ purpose: "confirm", text: "X".repeat(SLACK_REPLY_MAX) }).success).toBe(true);
    for (const text of ["Logged a feature request: bulk additions", "I proposed adding West", "Done: adding West", "Done, with changes made in MGR: adding West", "Declined: adding West", "Didn't go through: adding West"]) {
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

  it("accepts surrounding whitespace on the authorized direct client ID", async () => {
    const { agent, age, breweryId, pending } = await setup(true);
    interceptProviders([{ name: "mark_slack_message_handled", input: {} }]);
    vi.stubEnv("SLACK_AGENT_CLIENT_ID", `  ${agent.clientId}\n`);
    await deliver();
    age();
    await processSlackThread(root);
    expect(await pending()).toEqual([]);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual(["completed"]);

  });

  it("rejects a different client even with a cached access token", async () => {
    const { age, breweryId, pending } = await setup(true);
    vi.stubEnv("SLACK_AGENT_CLIENT_ID", ` ${crypto.randomUUID()} `);
    const failure = vi.spyOn(console, "error").mockImplementation(() => {});
    await deliver();
    age();
    await processSlackThread(root);
    expect(await pending()).toHaveLength(1);
    expect(failure).toHaveBeenCalledWith("slack_agent_failed", expect.objectContaining({ code: "slack_agent_failed" }));
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual(["failed"]);
  });

  it.each(["SLACK_AGENT_CLIENT_ID", "SLACK_AGENT_REFRESH_TOKEN", "ANTHROPIC_API_KEY"])("does not claim queued work when %s is blank", async name => {
    const { breweryId, age, pending } = await setup(true);
    await deliver();
    age();
    vi.stubEnv(name, "  \n");
    await processSlackThread(root);
    expect(mgrBotConfig(breweryId)?.agentConfigured).toBe(false);
    expect(await pending()).toHaveLength(1);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual([]);
  });

  it("leaves the last command slot for the agent, not the working indicator", async () => {
    const { ctx, age, pending } = await setup(true);
    await ctx.db.rpc("consume_command_admission").throwOnError();
    sql(`update private.command_admissions set request_count=119 where user_id='${ctx.userId}'`);
    interceptProviders([{ name: "mark_slack_message_handled", input: {} }]);
    await deliver(); age();
    await processSlackThread(root);
    expect(await pending()).toEqual([]);
    expect(sql(`select request_count from private.command_admissions where user_id='${ctx.userId}'`)).toEqual(["120"]);
  });

  it.each(["off", "not supported", "timeout"])("does not lose a reply when the thread indicator is %s", async mode => {
    const { settings, age, pending } = await setup(true);
    if (mode === "off") await settings(true, channel, false);
    const posts = interceptProviders(mode === "off" ? [{ name: "mark_slack_message_handled", input: {} }] : [
      { name: "reply_in_slack_thread", input: { purpose: "confirm", text: "I'm here." } },
      { name: "mark_slack_message_handled", input: {} },
    ]);
    const original = fetch;
    const indicators: unknown[] = [];
    const logs = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== statusUrl) return original(url, init);
      indicators.push(JSON.parse(String(init?.body)));
      if (mode === "timeout") throw new DOMException("status timeout", "TimeoutError");
      return Response.json({ ok: false, error: "method_not_supported_for_channel_type" });
    });
    await deliver({ ts: reply, thread_ts: root }); age();
    await processSlackThread();
    expect(await pending()).toEqual([]);
    if (mode === "off") {
      expect(indicators).toEqual([]);
      expect(posts).toEqual([]);
    } else {
      expect(indicators).toEqual([{ channel_id: channel, thread_ts: root, status: "is working…" }]);
      expect(logs).toHaveBeenCalledOnce();
      expect(posts).toEqual([expect.objectContaining({ thread_ts: root, text: "I'm here." })]);
    }
  });

  it.each(["overlapping follow-up", "hourly recovery"])("drains ready batches once: %s", async mode => {
    const { breweryId, age, pending } = await setup(true);
    await deliver();
    if (mode === "hourly recovery") await deliver({ ts: reply });
    age();
    const original = fetch;
    let calls = 0;
    const indicators: unknown[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === statusUrl) {
        indicators.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true });
      }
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
    const threads = mode === "hourly recovery" ? [root, reply] : [root, root];
    expect(indicators).toHaveLength(4);
    expect(indicators).toEqual(expect.arrayContaining(threads.flatMap(thread_ts =>
      ["is working…", ""].map(status => ({ channel_id: channel, thread_ts, status })))));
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
    await postInSlack(ctx, first.messageId, { purpose: "clarify", text: "Please send the location name." });
    await unwrap(ctx.db.rpc("mark_slack_message_handled", { p_brewery: breweryId, p_message: first.messageId }));
    age();
    sql(`update private.slack_posts set created_at=now()-interval '15 seconds' where brewery_id='${breweryId}'`);
    cooldown.mockImplementationOnce(async () => {
      sql(`update private.slack_posts set created_at=now()-interval '31 seconds' where brewery_id='${breweryId}'`);
      if (mode === "cancel") await settings(false);
    });
    await processSlackThread(root);
    expect(cooldown).toHaveBeenCalledOnce();
    expect(posts).toHaveLength(mode === "resume" ? 2 : 1);
    expect(posts[0]).toMatchObject({ text: "Please send the location name." });
    if (mode === "resume") expect(posts[1]).toMatchObject({ text: "West is the corrected name." });
    expect(await pending()).toHaveLength(mode === "resume" ? 0 : 1);
    expect(sql(`select status from private.slack_agent_runs where brewery_id='${breweryId}'`)).toEqual([mode === "resume" ? "completed" : "cancelled"]);
  });

  it.each([true, false])("files a feature request from the direct worker only while it can reply: replies %s", async replies => {
    const { breweryId, settings, age, pending } = await setup(true);
    if (!replies) await settings(true, channel, false);
    vi.stubEnv("GITHUB_FEATURE_TOKEN", "github-fixture");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const posts = interceptProviders([
      { name: "request_feature", input: { title: "Several additions at once", detail: "Let the additions page record several ingredients in one go." } },
      { name: "reply_in_slack_thread", input: { purpose: "feature", text: "several additions at once on the additions page." } },
      { name: "mark_slack_message_handled", input: {} },
    ]);
    const intercepted = fetch;
    const issues: unknown[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== "https://api.github.com/repos/energee/mgr-zero/issues") return intercepted(url, init);
      issues.push(JSON.parse(String(init?.body)));
      return Response.json({ number: 4321 }, { status: 201 });
    });
    await deliver({ text: "The additions page should take several ingredients at once" }); age();
    await processSlackThread(root);
    const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
    if (replies) {
      expect(run.status, JSON.stringify(run.events)).toBe("completed");
      expect(issues).toEqual([expect.objectContaining({ title: "Feature request: Several additions at once", labels: ["enhancement", "needs review"] })]);
      expect(posts).toEqual([expect.objectContaining({ thread_ts: root, text: "Logged a feature request: several additions at once on the additions page." })]);
      expect(await pending()).toEqual([]);
    } else {
      expect(run.status).toBe("failed");
      expect(issues).toEqual([]);
      expect(posts).toEqual([]);
      expect(await pending()).toHaveLength(1);
    }
  });

  it("leaves no proposal behind when the direct worker cannot reply", async () => {
    const { breweryId, settings, age, pending } = await setup(true);
    await settings(true, channel, false);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const posts = interceptProviders([
      { name: "propose_command", input: { name: "create_location", input: { name: "West", uses: ["warehouse"] } } },
      { name: "reply_in_slack_thread", input: { purpose: "proposal", text: "adding West as a warehouse." } },
      { name: "mark_slack_message_handled", input: {} },
    ]);
    await deliver(); age();
    await processSlackThread(root);
    const [run] = sql(`select row_to_json(r) from private.slack_agent_runs r where brewery_id='${breweryId}'`).map(s => JSON.parse(s));
    expect(run.status).toBe("failed");
    expect(run.events).toContainEqual(expect.objectContaining({ error: "conflict" }));
    expect(sql(`select count(*) from public.agent_proposals where brewery_id='${breweryId}'`)).toEqual(["0"]);
    expect(posts).toEqual([]);
    expect(await pending()).toHaveLength(1);
  });

  it.each([".", "!", "?", "…"])("runs one agent for the burst and posts a pending proposal with clean punctuation: %s", async ending => {
    const { breweryId, age, pending } = await setup(true);
    await deliver(); await deliver({ ts: reply, thread_ts: root, text: "Call it West" }); age();
    const posts = interceptProviders([
      { name: "run_query", input: { name: "get_today", input: {} } },
      { name: "propose_command", input: { name: "create_location", input: { name: "West", uses: ["warehouse"] } } },
      { name: "reply_in_slack_thread", input: { purpose: "proposal", text: `adding West as a warehouse${ending}` } },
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
    expect(posts).toEqual([expect.objectContaining({ thread_ts: root, text: "I proposed adding West as a warehouse. It needs approval in MGR." })]);
    expect(await pending()).toEqual([]);
  });
});

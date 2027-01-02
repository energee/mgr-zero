// tests/mcp-route.test.ts — the MCP endpoint at /api/mcp: who may call it, and what
// an agent can reach through it. Drives the real route with a real agent token.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { GET as resourceMetadata } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { POST } from "@/app/api/mcp/route";
import { POST as routine } from "@/app/api/slack/mcp/route";
import { GET as routineMetadata } from "@/app/.well-known/oauth-protected-resource/api/slack/mcp/route";
import { claimSlackRun, recordSlackRun } from "@/lib/chat/jobs";
import { API, client, connectAgent } from "./agent-oauth";
import { admin, asUser, makeBrewery, makeStaff, seedCustomer, seedLocation, sql } from "./helpers";

vi.mock(import("next/server"), async original => ({ ...await original(), after: vi.fn() }));
vi.mock("@/lib/source", () => import("./guide-source"));

const call = (method: string, params: unknown, token?: string, endpoint = POST) => endpoint(new Request(
  endpoint === routine ? "http://localhost/api/slack/mcp" : "http://localhost/api/mcp", {
  method: "POST",
  headers: {
    "content-type": "application/json", accept: "application/json, text/event-stream",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
}));

/** The JSON-RPC result, from a plain JSON body or a single SSE message. */
async function resultOf(response: Response) {
  const text = await response.text();
  return JSON.parse(text.startsWith("{") ? text : text.split("\n").find(line => line.startsWith("data: "))!.slice(6)).result;
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const result = await resultOf(await call("tools/call", { name, arguments: args }, token));
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

describe("/api/mcp", () => {
  let breweryId: string;
  let email: string;
  let token: string;

  beforeAll(async () => {
    const brewery = await makeBrewery("Mcp Brewing");
    breweryId = brewery.id;
    email = (await makeStaff(breweryId, "admin")).email;
    token = (await connectAgent(email)).token;
    sql(`update public.breweries set agents_enabled = true where id = '${breweryId}'`);
  });

  it("challenges a caller with no token, naming where to sign in", async () => {
    const response = await call("tools/list", {});
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("points the challenge at metadata that names this endpoint and Supabase Auth", async () => {
    const challenge = (await call("tools/list", {})).headers.get("www-authenticate")!;
    expect(challenge).toContain('resource_metadata="http://localhost/.well-known/oauth-protected-resource/api/mcp"');
    const metadata = await resourceMetadata(new Request("http://localhost/.well-known/oauth-protected-resource/api/mcp")).json();
    expect(metadata).toEqual({ resource: "http://localhost/api/mcp", authorization_servers: [`${API}/auth/v1`] });
  });

  it("refuses a person's own token, which would skip the agent limits", async () => {
    const person = client();
    const { data } = await person.auth.signInWithPassword({ email, password: "test-password-1" });
    expect((await call("tools/list", {}, data.session!.access_token)).status).toBe(401);
  });

  it("introduces itself as MGR, with instructions", async () => {
    const result = await resultOf(await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }, token));
    expect(result.serverInfo.name).toBe("MGR");
    expect(result.instructions).toContain("get_started");
  });

  it("offers the agent tools", async () => {
    const { tools } = await resultOf(await call("tools/list", {}, token));
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "describe_operation", "find_operations", "get_started", "leave_note", "list_slack_messages",
      "mark_slack_message_handled", "propose_command", "react_to_slack_message", "read_guide", "reply_in_slack_thread", "run_query", "search_guide",
    ]);
  });

  it("binds Slack MCP tools and a pending proposal to the admin's configured channel", async () => {
    const channel = "C0123456789";
    const ts = "1800000000.123456";
    vi.stubEnv("SLACK_MGR_TEAM_ID", "T1");
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test");
    vi.stubEnv("SLACK_MGR_SIGNING_SECRET", "fixture");
    vi.stubEnv("SLACK_MGR_BREWERY_ID", breweryId);
    vi.stubEnv("SLACK_MGR_CHANNEL_ID", channel);
    vi.stubEnv("APP_URL", "https://mgr.test");
    try {
      const db = await asUser(email);
      expect((await db.rpc("set_slack_bot_settings", { p_brewery: breweryId, p_channel: channel, p_connected: true,
        p_replies_enabled: false, p_agent_enabled: false, p_request_id: crypto.randomUUID() })).error).toBeNull();
      expect((await admin.rpc("enqueue_slack_message", { p_brewery: breweryId, p_channel: channel, p_ts: ts,
        p_thread: ts, p_user: "U1", p_text: "Add storage" })).error).toBeNull();
      const warehouse = await connectAgent((await makeStaff(breweryId, "warehouse")).email);
      expect((await tool(warehouse.token, "list_slack_messages")).body.code).toBe("permission_denied");
      const [message] = (await tool(token, "list_slack_messages")).body.messages;
      const { messageId } = message;
      expect(message).toMatchObject({ ts, thread_ts: ts, text: "Add storage" });
      expect((await tool(token, "reply_in_slack_thread", { messageId, purpose: "confirm", text: "Add storage" })).isError).toBe(true);
      expect((await tool(token, "react_to_slack_message", { messageId, emoji: "eyes" })).isError).toBe(true);
      const { body } = await tool(token, "propose_command", {
        name: "create_location", input: { name: "West", uses: ["storage"] }, slackMessageId: messageId,
      });
      expect(body.status).toBe("awaiting_approval");
      expect((await tool(token, "run_query", { name: "get_proposal_status", input: { proposalId: body.proposalId } })).body.data)
        .toMatchObject({ status: "pending", slackChannel: channel, slackThreadTs: ts });
      expect((await tool(token, "mark_slack_message_handled", { messageId })).isError).toBe(false);
      expect((await tool(token, "list_slack_messages")).body.messages).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("offers only run-scoped Slack, discovery, read and proposal tools on the routine connector", async () => {
    const challenge = await call("tools/list", {}, undefined, routine);
    expect(challenge.status).toBe(401);
    const url = "http://localhost/.well-known/oauth-protected-resource/api/slack/mcp";
    expect(challenge.headers.get("www-authenticate")).toContain(url);
    expect(await routineMetadata(new Request(url)).json()).toEqual({
      resource: "http://localhost/api/slack/mcp", authorization_servers: [`${API}/auth/v1`],
    });
    const { tools } = await resultOf(await call("tools/list", {}, token, routine));
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "describe_operation", "find_operations", "list_slack_messages", "mark_slack_message_handled",
      "propose_command", "react_to_slack_message", "read_guide", "reply_in_slack_thread", "request_feature", "run_query",
    ]);
  });

  it("logs one feature request per routine run, and lets the reply say so only once GitHub confirmed it", async () => {
    const channel = "C0123456789";
    const db = await asUser(email);
    const configure = (enabled: boolean, replies = true) => db.rpc("set_slack_bot_settings", {
      p_brewery: breweryId, p_channel: channel, p_connected: true, p_replies_enabled: replies,
      p_agent_enabled: enabled, p_request_id: crypto.randomUUID(),
    }).throwOnError();
    const posts: unknown[] = [];
    const issues: { title: string; labels: string[] }[] = [];
    let githubStatus = 201;
    const original = fetch;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "https://slack.com/api/assistant.threads.setStatus") return Response.json({ ok: true });
      if (String(url) === "https://api.github.com/repos/energee/mgr-zero/issues") {
        if (githubStatus !== 201) return Response.json({ message: "boom" }, { status: githubStatus });
        issues.push(JSON.parse(String(init?.body)));
        return Response.json({ number: 4321 }, { status: 201 });
      }
      if (String(url) !== "https://slack.com/api/chat.postMessage") return original(url, init);
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, channel, ts: `19000002${String(posts.length).padStart(2, "0")}.000001` });
    });
    for (const [key, value] of Object.entries({
      SLACK_MGR_BREWERY_ID: breweryId, SLACK_MGR_CHANNEL_ID: channel, SLACK_BOT_TOKEN: "xoxb-test",
      SLACK_MGR_SIGNING_SECRET: "fixture", SLACK_MGR_TEAM_ID: "T1", APP_URL: "https://mgr.test", GITHUB_FEATURE_TOKEN: "github-fixture",
      CLAUDE_ROUTINE_URL: "https://api.anthropic.com/v1/claude_code/routines/trig_example/fire", CLAUDE_ROUTINE_TOKEN: "fixture",
    })) vi.stubEnv(key, value);
    const start = async (root: string) => {
      await admin.rpc("enqueue_slack_message", { p_brewery: breweryId, p_channel: channel,
        p_ts: root, p_thread: root, p_user: "U1", p_text: "The additions page should take several ingredients at once" }).throwOnError();
      sql(`update private.slack_messages set created_at=now()-interval '10 seconds' where brewery_id='${breweryId}' and ts='${root}'`);
      const run = (await claimSlackRun(breweryId, root))!;
      await recordSlackRun(run.id, { provider: "routine" });
      const invoke = (name: string, args = {}) => call("tools/call", { name, arguments: { slackRunId: run.id, ...args } }, token, routine).then(resultOf);
      expect((await invoke("list_slack_messages")).isError).toBeFalsy();
      return invoke;
    };
    const request = { title: "Several additions at once", detail: "Let the cellar additions page record several ingredients on one batch in one go." };
    const logged = { purpose: "feature", text: "several additions at once on the cellar additions page." };
    try {
      await configure(true);
      const root = "1900000200.000001";
      const invoke = await start(root);
      const [messageId] = sql(`select id from private.slack_messages where brewery_id='${breweryId}' and ts='${root}'`);
      // The general connector has no request_feature, so it can neither use the purpose nor write the claim itself.
      const general = (args: Record<string, unknown>) => call("tools/call", { name: "reply_in_slack_thread", arguments: { messageId, ...args } }, token).then(resultOf);
      expect((await general(logged)).isError).toBe(true);
      expect((await general({ ...logged, featureIssue: 7 })).isError).toBe(true);
      expect((await general({ purpose: "confirm", text: "Logged a feature request: several additions at once" })).isError).toBe(true);
      expect(posts).toEqual([]);
      expect((await invoke("reply_in_slack_thread", logged)).isError).toBe(true);
      expect((await invoke("request_feature", { ...request, title: "Ping @claude" })).isError).toBe(true);
      await configure(true, false);
      expect((await invoke("request_feature", request)).isError).toBe(true);
      await configure(true);
      expect(issues).toEqual([]);
      expect((await invoke("request_feature", request)).isError).toBeFalsy();
      expect(issues).toEqual([expect.objectContaining({ title: "Feature request: Several additions at once", labels: ["enhancement", "needs review"] })]);
      expect((await invoke("request_feature", request)).isError).toBe(true);
      expect((await invoke("propose_command", { name: "create_location", input: { name: "West", uses: ["warehouse"] } })).isError).toBe(true);
      expect((await invoke("reply_in_slack_thread", { ...logged, purpose: "confirm" })).isError).toBe(true);
      expect((await invoke("mark_slack_message_handled")).isError).toBe(true);
      expect((await invoke("reply_in_slack_thread", logged)).isError).toBeFalsy();
      expect(posts).toEqual([expect.objectContaining({ thread_ts: root, text: "Logged a feature request: several additions at once on the cellar additions page." })]);
      expect((await invoke("mark_slack_message_handled")).isError).toBeFalsy();
      expect(issues).toHaveLength(1);

      githubStatus = 500;
      const failed = await start("1900000300.000001");
      expect((await failed("request_feature", request)).isError).toBe(true);
      expect((await failed("reply_in_slack_thread", logged)).isError).toBe(true);
      expect((await failed("reply_in_slack_thread", { purpose: "confirm", text: "Couldn't log that just now." })).isError).toBeFalsy();
      expect((await failed("mark_slack_message_handled")).isError).toBeFalsy();
      expect(posts).toHaveLength(2);
      expect(issues).toHaveLength(1);

      // A run that has read MGR data cannot publish: the issue is public.
      githubStatus = 201;
      const afterQuery = await start("1900000400.000001");
      const misspelled = await afterQuery("run_query", { name: "list_orders", input: { customer_id: "ignored" } });
      expect(JSON.parse(misspelled.content[0].text)).toMatchObject({ code: "invalid_input", message: expect.stringContaining("customerId") });
      expect((await afterQuery("run_query", { name: "get_today" })).isError).toBeFalsy();
      const kegPage = await afterQuery("run_query", { name: "list_keg_events", offset: 10 });
      expect(JSON.parse(kegPage.content[0].text)).toMatchObject({ data: null, message: expect.stringMatching(/without offset.*page number/i) });
      expect((await afterQuery("request_feature", request)).isError).toBe(true);
      expect(issues).toHaveLength(1);
      expect((await afterQuery("mark_slack_message_handled")).isError).toBeFalsy();
    } finally {
      await configure(false);
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("binds a routine to one batch and one agent, checks cancellation and never commits its proposal", async () => {
    const channel = "C0123456789";
    const root = "1900000000.000001";
    const other = "1900000000.000003";
    const db = await asUser(email);
    const configure = (enabled: boolean, replies = true) => db.rpc("set_slack_bot_settings", {
      p_brewery: breweryId, p_channel: channel, p_connected: true, p_replies_enabled: replies,
      p_agent_enabled: enabled, p_request_id: crypto.randomUUID(),
    }).throwOnError();
    const second = await connectAgent(email);
    const posts: unknown[] = [];
    const indicators: unknown[] = [];
    const original = fetch;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "https://slack.com/api/assistant.threads.setStatus") {
        indicators.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true });
      }
      if (String(url) !== "https://slack.com/api/chat.postMessage") return original(url, init);
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, channel, ts: "1900000001.000001" });
    });
    for (const [key, value] of Object.entries({
      SLACK_MGR_BREWERY_ID: breweryId, SLACK_MGR_CHANNEL_ID: channel, SLACK_BOT_TOKEN: "xoxb-test",
      SLACK_MGR_SIGNING_SECRET: "fixture", SLACK_MGR_TEAM_ID: "T1", APP_URL: "https://mgr.test",
      CLAUDE_ROUTINE_URL: "https://api.anthropic.com/v1/claude_code/routines/trig_example/fire", CLAUDE_ROUTINE_TOKEN: "fixture",
    })) vi.stubEnv(key, value);
    try {
      await configure(true);
      for (const [ts, thread, text] of [[root, root, "New warehouse"], ["1900000000.000002", root, "Call it West"], [other, other, "Other thread"]]) {
        await admin.rpc("enqueue_slack_message", { p_brewery: breweryId, p_channel: channel,
          p_ts: ts, p_thread: thread, p_user: "U1", p_text: text }).throwOnError();
      }
      sql(`update private.slack_messages set created_at=now()-interval '10 seconds' where brewery_id='${breweryId}'`);
      const run = (await claimSlackRun(breweryId, root))!;
      const another = (await claimSlackRun(breweryId, other))!;
      const invoke = (name: string, args = {}, bearer = token) => call("tools/call", {
        name, arguments: { slackRunId: run.id, ...args },
      }, bearer, routine).then(resultOf);
      const list = "list_slack_messages";
      expect((await invoke(list)).isError).toBe(true);
      await recordSlackRun(run.id, { provider: "routine" });
      await recordSlackRun(another.id, { provider: "routine" });
      expect((await invoke(list, { slackRunId: crypto.randomUUID() })).isError).toBe(true);
      expect(indicators).toEqual([]);
      const batch = JSON.parse((await invoke(list)).content[0].text);
      expect(batch.messages.map((m: { text: string }) => m.text)).toEqual(["New warehouse", "Call it West"]);
      expect((await invoke(list, {}, second.token)).isError).toBe(true);
      expect((await invoke(list)).isError).toBeFalsy();
      expect(indicators).toEqual([{ channel_id: channel, thread_ts: root, status: "is working…" }]);
      const proposal = { name: "create_location", input: { name: "West", uses: ["warehouse"] } };
      expect((await invoke("run_query", proposal)).isError).toBe(true);
      expect((await invoke("propose_command", { ...proposal, slackMessageId: another.messages[0].messageId })).isError).toBe(true);
      await configure(true, false);
      expect((await invoke(list, { slackRunId: another.id })).isError).toBeFalsy();
      expect(indicators).toHaveLength(1);
      expect((await invoke("react_to_slack_message", { emoji: "eyes" })).isError).toBe(true);
      expect((await invoke("reply_in_slack_thread", { purpose: "confirm", text: "Add storage" })).isError).toBe(true);
      expect((await invoke("propose_command", proposal)).isError).toBe(true);
      await configure(true);
      expect((await invoke("propose_command", { name: "get_today" })).isError).toBe(true);
      expect((await invoke("propose_command", { name: proposal.name, input: {} })).isError).toBe(true);
      expect((await invoke("reply_in_slack_thread", { purpose: "proposal", text: "no proposal yet" })).isError).toBe(true);
      const proposals = await Promise.all([invoke("propose_command", proposal), invoke("propose_command", proposal)]);
      expect(proposals.filter(r => !r.isError)).toHaveLength(1);
      expect((await invoke("mark_slack_message_handled")).isError).toBe(true);
      const reply = { purpose: "proposal", text: "adding West as a warehouse" };
      expect((await invoke("reply_in_slack_thread", { ...reply, purpose: "confirm" })).isError).toBe(true);
      expect((await invoke("reply_in_slack_thread", { ...reply, messageId: another.messages[0].messageId })).isError).toBe(true);
      expect((await invoke("reply_in_slack_thread", reply)).isError).toBeFalsy();
      expect((await invoke("reply_in_slack_thread", reply)).isError).toBe(true);
      expect(posts).toEqual([expect.objectContaining({ channel, thread_ts: root, text: "I proposed adding West as a warehouse. It needs approval in MGR." })]);
      expect((await invoke("mark_slack_message_handled")).isError).toBeFalsy();
      expect(indicators).toHaveLength(1);
      expect((await invoke(list)).isError).toBe(true);
      expect(sql(`select status,slack_thread_ts from public.agent_proposals where brewery_id='${breweryId}' and slack_thread_ts='${root}'`)).toEqual([`pending|${root}`]);
      expect(sql(`select name from public.locations where brewery_id='${breweryId}'`)).toEqual([]);
      await configure(false);
      await configure(true);
      expect((await invoke("mark_slack_message_handled", { slackRunId: another.id })).isError).toBe(true);
      expect((await tool(token, list)).body.messages.map((m: { ts: string }) => m.ts)).toEqual([other]);
      const silent = "1900000000.000004";
      await admin.rpc("enqueue_slack_message", { p_brewery: breweryId, p_channel: channel,
        p_ts: silent, p_thread: silent, p_user: "U1", p_text: "Never mind" }).throwOnError();
      sql(`update private.slack_messages set created_at=now()-interval '10 seconds' where brewery_id='${breweryId}' and ts='${silent}'`);
      const { id: slackRunId } = (await claimSlackRun(breweryId, silent))!;
      await recordSlackRun(slackRunId, { provider: "routine" });
      expect((await invoke(list, { slackRunId })).isError).toBeFalsy();
      await configure(true, false);
      expect((await invoke("mark_slack_message_handled", { slackRunId })).isError).toBeFalsy();
      expect(indicators.slice(1)).toEqual(["is working…", ""].map(status => ({ channel_id: channel, thread_ts: silent, status })));
      expect(posts).toHaveLength(1);
    } finally {
      await configure(false);
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("tells a fresh agent who it acts for and where", async () => {
    const { body } = await tool(token, "get_started");
    expect(body.breweries).toEqual([{ id: breweryId, name: "Mcp Brewing", timezone: "America/New_York", roles: ["admin"] }]);
    expect(body.today).toEqual([]);
    expect(body.todayTruncated).toBe(false);
    expect(body.workflow).toEqual({ state: "nothing_waiting", actions: [] });
  });

  it("shows the start of a busy day and lets a model read every tied order exactly once", async () => {
    const { id } = await makeBrewery();
    const person = await makeStaff(id);
    const buyer = await seedCustomer(id);
    const location = await seedLocation(id);
    sql(`update public.breweries set agents_enabled = true where id = '${id}'`);
    const agent = await connectAgent(person.email);
    const ids = Array.from({ length: 55 }, () => crypto.randomUUID()).sort().reverse();
    await admin.from("orders").insert(ids.map(orderId => ({
      id: orderId, brewery_id: id, kind: "wholesale" as const, status: "submitted" as const,
      created_by: person.id, created_at: "2026-09-20T12:00:00.123456Z", from_location_id: location.id,
      customer_id: buyer.customerId, ship_to_id: buyer.shipToId, sale_channel_id: buyer.saleChannelId,
    }))).throwOnError();
    const { body } = await tool(agent.token, "get_started");
    expect(body.todayTruncated).toBe(true);
    expect(body.todayMessage).toContain("of the 55");
    expect(body.today[0].reason).toBe("submitted_order");
    expect(body.workflow).toBeUndefined();
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(20_000);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await tool(agent.token, "run_query", { name: "list_orders", input: { limit: 100, ...(cursor ? { cursor } : { page: 1 }) } });
      expect(JSON.stringify(page.body).length).toBeLessThanOrEqual(20_000);
      if (!cursor) expect(page.body.data.total).toBe(55);
      const { rows, nextCursor } = page.body.data;
      expect(rows.length).toBeGreaterThan(0);
      seen.push(...rows.map((row: { id: string }) => row.id));
      expect(seen).toEqual(ids.slice(0, seen.length));
      cursor = nextCursor;
    } while (cursor);
    expect(seen).toEqual(ids);
  });

  it("finds operations by words in their name or description", async () => {
    const { body } = await tool(token, "find_operations", { text: "invoices unpaid" });
    expect(body.map((op: { name: string }) => op.name)).toContain("list_invoices");
  });

  it("finds only what the person may run", async () => {
    const warehouse = await connectAgent((await makeStaff(breweryId, "warehouse")).email);
    const found = async (agentToken: string) => (await tool(agentToken, "find_operations", {})).body.map((op: { name: string }) => op.name);
    const everything = await found(token);
    expect(everything.length).toBeGreaterThan(100);
    expect(everything).toContain("get_inventory_value");
    expect(await found(warehouse.token)).not.toContain("get_inventory_value");
    expect(everything).not.toContain("get_qbo_connection");
    expect(everything).toContain("record_movement");
    expect(everything).not.toContain("update_staff_role");
  });

  it("describes an operation's input, with an example", async () => {
    const { body } = await tool(token, "describe_operation", { name: "get_today" });
    expect(body.description).toContain("Role-filtered work");
    expect(body.input.properties).toMatchObject({ now: { format: "date-time" }, occupancyId: { format: "uuid" } });
    expect(body.input).not.toHaveProperty("required");
    expect(body.example).toEqual({});
  });

  it("says what each field means, from a schema or the shared vocabulary", async () => {
    const { body } = await tool(token, "describe_operation", { name: "get_today" });
    expect(body.meanings.now.meaning).toEqual(expect.any(String));
    const { body: lots } = await tool(token, "describe_operation", { name: "list_batches" });
    expect(Object.keys(lots.meanings).length).toBeGreaterThan(0);
    expect(Object.values(lots.meanings).every((field) => (field as { meaning?: string }).meaning)).toBe(true);
  });

  it("will not describe what the agent cannot run", async () => {
    expect((await tool(token, "describe_operation", { name: "get_qbo_connection" })).body.code).toBe("agent_not_allowed");
    expect((await tool(token, "describe_operation", { name: "update_staff_role" })).body.code).toBe("agent_not_allowed");
  });

  it("suggests only proposals that the signed-in person's agent can make", async () => {
    const { body } = await tool(token, "run_query", { name: "get_first_run_state" });
    expect(body.data).toMatchObject({ hasLocation: false, hasBrand: false });
    expect(body.workflow.actions).toContainEqual(expect.objectContaining({ command: "create_location", mode: "propose" }));
    const sales = await connectAgent((await makeStaff(breweryId, "sales")).email);
    const { body: limited } = await tool(sales.token, "run_query", { name: "get_first_run_state" });
    expect(limited.workflow.attention).toContain("location_required");
    expect(limited.workflow.actions).toMatchObject([{ command: "upsert_brand", mode: "propose" }]);
  });

  it("runs a query its person's roles allow, defaulting a single brewery", async () => {
    const { isError, body } = await tool(token, "run_query", { name: "get_today" });
    expect(isError).toBe(false);
    expect(body.data).toEqual([]);
  });

  it("runs a query that was never marked for AI", async () => {
    expect((await tool(token, "run_query", { name: "list_invoices", input: {} })).isError).toBe(false);
  });

  it("refuses a hidden query with a code the agent can act on", async () => {
    const { isError, body } = await tool(token, "run_query", { name: "get_qbo_connection" });
    expect(isError).toBe(true);
    expect(body.code).toBe("agent_not_allowed");
  });

  it.each(["list_qbo_customers", "list_chat_channels", "search_colas", "get_chat_history"])("refuses %s, which reaches past the person's database access", async (name) => {
    expect((await tool(token, "run_query", { name, input: {} })).body.code).toBe("agent_not_allowed");
  });

  it("lists the guide's sections, reads a whole one, and records the call (#2694)", async () => {
    const { body: { sections } } = await tool(token, "read_guide");
    expect(sections).toContainEqual({ section: "staff-guide#taproom-counts", title: "Taproom physical counts" });
    const { body } = await tool(token, "read_guide", { section: "staff-guide#taproom-counts" });
    expect(body).toMatchObject({ section: "staff-guide#taproom-counts", title: "Taproom physical counts", text: expect.stringContaining("enter remaining whole packaged units") });
    expect(await tool(token, "read_guide", { section: "staff-guide#nope" })).toMatchObject({
      isError: true, body: { code: "not_found", message: expect.stringContaining("without one to list them") },
    });
    expect(sql(`select outcome from public.agent_session_steps where brewery_id='${breweryId}' and tool='read_guide' order by created_at`)).toEqual(["ok", "ok", "refused"]);
  });

  it("searches the public guides and links each hit", async () => {
    vi.stubEnv("APP_URL", "https://mgr.test");
    const realFetch = globalThis.fetch;
    const hits = [
      { id: "1", type: "page", content: "How MGR works", url: "/docs/how-mgr-works" },
      { id: "2", type: "text", content: "A reversal is a new entry.", url: "/docs/how-mgr-works#reversals" },
    ];
    const search = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).startsWith("https://mgr.test/") ? Promise.resolve(Response.json(hits)) : realFetch(input, init));
    const { body } = await tool(token, "search_guide", { query: "reversal" });
    expect(search.mock.calls.map(([input]) => String(input))).toContain("https://mgr.test/api/search?query=reversal");
    expect(body).toEqual([
      { text: "How MGR works", url: "https://mgr.test/docs/how-mgr-works" },
      { text: "A reversal is a new entry.", url: "https://mgr.test/docs/how-mgr-works#reversals" },
    ]);
    search.mockRestore();
  });

  it("refuses a command", async () => {
    expect((await tool(token, "run_query", { name: "record_movement", input: {} })).body.code).toBe("agent_not_allowed");
  });

  it("rejects unknown filters and proposal fields before dropping them or saving a proposal", async () => {
    const input = { customer_id: crypto.randomUUID() };
    const read = await tool(token, "run_query", { name: "list_orders", input });
    expect(read.body).toMatchObject({
      code: "invalid_input", message: expect.stringContaining("customerId"), issues: [{ path: ["customer_id"] }],
    });
    const proposalCount = () => sql(`select count(*) from public.agent_proposals where brewery_id='${breweryId}'`)[0];
    const before = proposalCount();
    const write = await tool(token, "propose_command", { name: "create_location", input: { name: "West", uses: ["warehouse"], ...input } });
    expect(write.body).toMatchObject({ code: "invalid_input", issues: [{ path: ["customer_id"] }] });
    expect(proposalCount()).toBe(before);
    for (const name of ["get_qbo_connection", "record_movement"]) {
      const denied = await tool(token, "run_query", { name, input });
      expect(denied.body.code).toBe("agent_not_allowed");
      expect(denied.body).not.toHaveProperty("issues");
    }
  });

  it("names the failing field so a model can correct itself", async () => {
    const { body } = await tool(token, "run_query", { name: "get_today", input: { now: "not a date" } });
    expect(body.code).toBe("invalid_input");
    expect(body.issues[0].path).toEqual(["now"]);
  });

  it("reaches nothing when the brewery has agents off", async () => {
    sql(`update public.breweries set agents_enabled = false where id = '${breweryId}'`);
    try {
      expect((await tool(token, "get_started")).body.breweries).toEqual([]);
      expect((await tool(token, "run_query", { name: "get_today" })).isError).toBe(true);
    } finally {
      sql(`update public.breweries set agents_enabled = true where id = '${breweryId}'`);
    }
  });
});

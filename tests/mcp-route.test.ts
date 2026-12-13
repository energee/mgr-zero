// tests/mcp-route.test.ts — the MCP endpoint at /api/mcp: who may call it, and what
// an agent can reach through it. Drives the real route with a real agent token.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { GET as resourceMetadata } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { POST } from "@/app/api/mcp/route";
import { API, client, connectAgent } from "./agent-oauth";
import { admin, asUser, makeBrewery, makeStaff, sql } from "./helpers";

const call = (method: string, params: unknown, token?: string) => POST(new Request("http://localhost/api/mcp", {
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
      "mark_slack_message_handled", "propose_command", "react_to_slack_message", "reply_in_slack_thread", "run_query", "search_guide",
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

  it("tells a fresh agent who it acts for and where", async () => {
    const { body } = await tool(token, "get_started");
    expect(body.breweries).toEqual([{ id: breweryId, name: "Mcp Brewing", timezone: "America/New_York", roles: ["admin"] }]);
    expect(body.today).toEqual([]);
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
    expect(body.fields).toEqual([{ name: "now", type: expect.any(String), required: false }]);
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

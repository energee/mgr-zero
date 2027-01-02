// tests/mcp-auth.test.ts — how the MCP endpoint checks a caller and what one tool call costs.
// Supabase is a stub on fetch, so a failure and a call count can be forced without a database.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const USER = "11111111-1111-4111-8111-111111111111";
const BREWERY = "22222222-2222-4222-8222-222222222222";
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

let token: string;
let keys: unknown[];
let calls: string[];
let answers: Record<string, () => Response>;
let POST: (request: Request) => Promise<Response>;

// PostgREST's exact count, which a complete list read checks.
const list = (rows: unknown[]) => Response.json(rows, { headers: { "content-range": `0-${rows.length}/${rows.length}` } });
const failure = (status: number) => Response.json({ message: "timeout", code: "57014" }, { status });
const post = (method: string, params: unknown, bearer = token) => POST(new Request("http://localhost/api/mcp", {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}` },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
}));
async function tool(name: string, args: object = {}) {
  const text = await (await post("tools/call", { name, arguments: args })).text();
  const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find(line => line.startsWith("data: "))!.slice(6));
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  keys = [{ ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "test", alg: "ES256" }];
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "ES256", kid: "test", typ: "JWT" })}.${encode({ sub: USER, client_id: "client", exp: now + 3600, iat: now })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(body));
  token = `${body}.${Buffer.from(signature).toString("base64url")}`;
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname.split("/").at(-1)!;
    calls.push(path);
    return (answers[path] ?? (() => list([])))();
  });
  ({ POST } = await import("@/app/api/mcp/route"));
}, 60_000); // Importing the routes can pass the 10-second default on a busy machine.

beforeEach(() => {
  calls = [];
  answers = {
    "jwks.json": () => Response.json({ keys }),
    agent_session_is_live: () => Response.json(true),
    list_my_agent_breweries: () => list([{ id: BREWERY, name: "Test", timezone: "UTC" }]),
    brewery_users: () => Response.json({ roles: ["admin"] }),
    consume_command_admission: () => Response.json([{ allowed: true, retry_after: 0 }]),
  };
});

describe("checking the caller", () => {
  // First in the file: once the keys are read, auth-js keeps them for every later check.
  it.each([500, 503, 429])("answers 503 when the signing keys cannot be read (%i)", async status => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answers["jwks.json"] = () => failure(status);
    expect((await post("tools/list", {})).status).toBe(503);
  });

  it("answers 503, not 401, when the check itself fails, so the client does not ask its person to sign in again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answers.agent_session_is_live = () => failure(500);
    const response = await post("tools/list", {});
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("still answers 401 for a revoked grant and for a token that is not one", async () => {
    answers.agent_session_is_live = () => Response.json(false);
    expect((await post("tools/list", {})).status).toBe(401);
    expect((await post("tools/list", {}, "nonsense")).status).toBe(401);
  });
});

describe("one tool call", () => {
  it("refuses an argument the tool does not take, instead of answering without it", async () => {
    const response = await (await post("tools/call", { name: "run_query", arguments: { name: "list_vessels", nextOffset: 50 } })).text();
    expect(response).toContain("nextOffset");
    expect(calls).not.toContain("vessels");
  });

  it("checks the token, the breweries and the roles once each", async () => {
    await post("tools/list", {});
    calls = [];
    expect((await tool("run_query", { name: "list_vessels" })).isError).toBe(false);
    expect(calls).toEqual(["agent_session_is_live", "list_my_agent_breweries", "brewery_users", "consume_command_admission", "vessels", "record_agent_step"]);
  });

  it("says how long to wait when the request budget is spent", async () => {
    answers.consume_command_admission = () => Response.json([{ allowed: false, retry_after: 17 }]);
    expect(await tool("run_query", { name: "list_vessels" })).toMatchObject({ isError: true, body: { code: "rate_limited", retryAfterSeconds: 17 } });
  });

  it("hides an unexpected error from the agent, and logs it under the reference the agent is given", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("APP_URL", "http://mgr.test");
    answers.search = () => new Response("private detail", { status: 500 });
    const { isError, body } = await tool("search_guide", { query: "loss" });
    expect(isError).toBe(true);
    expect(body).toEqual({ code: "internal_error", message: "internal error", correlationId: expect.any(String) });
    expect(logged.mock.calls.flat().join(" ")).toContain(body.correlationId);
  });

  it("marks each tool as a read or a write, so a client need not ask before a read", async () => {
    const text = await (await post("tools/list", {})).text();
    const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find(line => line.startsWith("data: "))!.slice(6));
    const reads = result.tools.filter((t: { annotations?: { readOnlyHint?: boolean } }) => t.annotations?.readOnlyHint).map((t: { name: string }) => t.name).sort();
    expect(reads).toEqual(["describe_operation", "find_operations", "get_started", "list_slack_messages", "read_guide", "run_query", "search_guide"]);
    expect(result.tools.every((t: { annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean } }) => t.annotations?.readOnlyHint || t.annotations?.destructiveHint === false)).toBe(true);
  });
});

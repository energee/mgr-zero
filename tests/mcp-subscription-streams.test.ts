// tests/mcp-subscription-streams.test.ts — neither MCP endpoint invites or
// serves a subscriptions/listen stream, and both still answer an ordinary
// call; app/api/mcp/route.ts says why. The token check is stubbed so this file
// needs no database. tests/mcp-route.test.ts covers the real token.
import { describe, expect, it, vi } from "vitest";
import { POST as agents } from "@/app/api/mcp/route";
import { POST as routine } from "@/app/api/slack/mcp/route";

vi.mock(import("@/lib/agent/mcp-tools"), async original => ({
  ...await original(),
  verifyAgentToken: async () => ({ token: "test-token", clientId: "test-agent", scopes: [] }),
}));

describe.each([["/api/mcp", agents], ["/api/slack/mcp", routine]] as const)("%s on the 2026-07-28 protocol", (path, endpoint) => {
  // The SDK serves subscriptions/listen only to a call that carries the
  // 2026-07-28 header and _meta envelope, so every call here sends both.
  const ask = (method: string, params: Record<string, unknown> = {}, signal?: AbortSignal) => endpoint(new Request(`http://localhost${path}`, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer test-token",
      "mcp-protocol-version": "2026-07-28", "mcp-method": method,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method,
      params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
    }),
  }));

  it("says its tool list never changes, so a client has no reason to subscribe", async () => {
    const { result } = await (await ask("server/discover")).json();
    expect(result.capabilities.tools.listChanged).toBe(false);
  });

  it("refuses a subscription stream instead of holding the call open", async () => {
    const hangUp = new AbortController();
    const response = await ask("subscriptions/listen", { notifications: { toolsListChanged: true } }, hangUp.signal);
    const body = await Promise.race([response.text(), new Promise<string>(resolve => setTimeout(resolve, 1500, "still open"))]);
    // If the stream did open, close it so a failing run leaves nothing running.
    hangUp.abort();
    expect(body).not.toBe("still open");
    // -32603 with this message is the SDK's answer when the limit is 0.
    expect(JSON.parse(body).error).toMatchObject({ code: -32603, message: "Subscription limit reached" });
  });

  // Turning subscriptions off must not cost a client its ordinary calls.
  it("still lists the tools the Slack bot calls", async () => {
    const { result } = await (await ask("tools/list")).json();
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(["list_slack_messages", "reply_in_slack_thread", "mark_slack_message_handled"]));
  });
});

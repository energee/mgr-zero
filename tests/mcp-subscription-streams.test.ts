// tests/mcp-subscription-streams.test.ts — both MCP endpoints refuse a
// subscriptions/listen call. The SDK answers one with a stream that stays
// open. On Vercel that holds a function call until the platform ends it, and
// the client then opens the next. MGR publishes no change event, so the stream
// could never carry one. tests/mcp-route.test.ts covers the token check with a
// real token; it is stubbed here so this file needs no database.
import { describe, expect, it, vi } from "vitest";
import { POST as agents } from "@/app/api/mcp/route";
import { POST as routine } from "@/app/api/slack/mcp/route";

vi.mock(import("@/lib/agent/mcp-tools"), async original => ({
  ...await original(),
  verifyAgentToken: async (_request: Request, token?: string) => token ? { token, clientId: "test-agent", scopes: [] } : undefined,
}));

describe("subscriptions/listen", () => {
  it.each([["/api/mcp", agents], ["/api/slack/mcp", routine]] as const)("%s refuses the stream instead of holding the call open", async (path, endpoint) => {
    const hangUp = new AbortController();
    const response = await endpoint(new Request(`http://localhost${path}`, {
      method: "POST",
      signal: hangUp.signal,
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer test-token",
        "mcp-protocol-version": "2026-07-28", "mcp-method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "subscriptions/listen",
        params: {
          notifications: { toolsListChanged: true },
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
        },
      }),
    }));
    const body = await Promise.race([response.text(), new Promise<string>(resolve => setTimeout(resolve, 1500, "still open"))]);
    hangUp.abort();
    expect(body).not.toBe("still open");
    expect(JSON.parse(body).error).toMatchObject({ code: -32603, message: "Subscription limit reached" });
  });
});

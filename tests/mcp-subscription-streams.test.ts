// tests/mcp-subscription-streams.test.ts — both MCP endpoints refuse a
// subscriptions/listen call; app/api/mcp/route.ts says why. The token check is
// stubbed so this file needs no database. tests/mcp-route.test.ts covers the
// real token.
import { describe, expect, it, vi } from "vitest";
import { POST as agents } from "@/app/api/mcp/route";
import { POST as routine } from "@/app/api/slack/mcp/route";

vi.mock(import("@/lib/agent/mcp-tools"), async original => ({
  ...await original(),
  verifyAgentToken: async () => ({ token: "test-token", clientId: "test-agent", scopes: [] }),
}));

describe("subscriptions/listen", () => {
  it.each([["/api/mcp", agents], ["/api/slack/mcp", routine]] as const)("%s refuses the stream instead of holding the call open", async (path, endpoint) => {
    // The SDK serves subscriptions/listen only to a call that carries the
    // 2026-07-28 header and _meta envelope, so the test sends both.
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
    // If the stream did open, close it so a failing run leaves nothing running.
    hangUp.abort();
    expect(body).not.toBe("still open");
    // -32603 with this message is the SDK's answer when the limit is 0.
    expect(JSON.parse(body).error).toMatchObject({ code: -32603, message: "Subscription limit reached" });
  });
});

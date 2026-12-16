// app/api/mcp/route.ts — the MCP endpoint for outside agents. Thin by design:
// lib/agent/mcp-tools.ts owns the tools, and the command registry owns the rest.
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { AGENT_INSTRUCTIONS, registerAgentTools, verifyAgentToken } from "@/lib/agent/mcp-tools";
import "@/lib/commands/all";

// No subscription streams. The handler would answer subscriptions/listen with
// a stream that stays open, which holds a function call until Vercel ends it
// at its default limit of 300 s, and the client opens the next. MGR publishes
// no change event, so the stream could never carry one. listChanged false
// tells clients the tool list never changes, so they have no reason to ask.
// maxSubscriptions 0 refuses a client that asks anyway
// (tests/mcp-subscription-streams.test.ts).
const handler = withMcpAuth(createMcpHandler(registerAgentTools, {
  instructions: AGENT_INSTRUCTIONS,
  serverInfo: { name: "MGR", version: "1.0.0" },
  capabilities: { tools: { listChanged: false } },
  maxSubscriptions: 0,
}), verifyAgentToken, {
  required: true,
  resourceMetadataPath: "/.well-known/oauth-protected-resource/api/mcp",
});

export { handler as GET, handler as POST };

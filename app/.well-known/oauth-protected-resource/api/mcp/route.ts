// app/.well-known/oauth-protected-resource/api/mcp/route.ts — tells an MCP client
// where to sign in for /api/mcp (RFC 9728). Supabase Auth is the authorization server.
import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { mcpResource } from "@/lib/agent/mcp-resource";

export function GET(request: Request) {
  return mcpResource(request, "/api/mcp");
}

export const OPTIONS = metadataCorsOptionsRequestHandler();

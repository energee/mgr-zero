import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { mcpResource } from "@/lib/agent/mcp-resource";

export function GET(request: Request) {
  return mcpResource(request, "/api/slack/mcp");
}

export const OPTIONS = metadataCorsOptionsRequestHandler();

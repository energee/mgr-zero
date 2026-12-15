import { getPublicOrigin, protectedResourceHandler } from "mcp-handler";
import { publicEnv } from "@/lib/env/public";

/** RFC 9728: each connector advertises its own resource and the same Supabase OAuth server. */
export function mcpResource(request: Request, path: string) {
  return protectedResourceHandler({
    authServerUrls: [`${publicEnv.supabaseUrl}/auth/v1`],
    resourceUrl: `${getPublicOrigin(request)}${path}`,
  })(request);
}

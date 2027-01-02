import type { AuthInfo } from "@modelcontextprotocol/server";
import { getPublicOrigin, protectedResourceHandler, withMcpAuth } from "mcp-handler";
import { publicEnv } from "@/lib/env/public";

/** RFC 9728: each connector advertises its own resource and the same Supabase OAuth server. */
export function mcpResource(request: Request, path: string) {
  return protectedResourceHandler({
    authServerUrls: [`${publicEnv.supabaseUrl}/auth/v1`],
    resourceUrl: `${getPublicOrigin(request)}${path}`,
  })(request);
}

type Verify = (request: Request, token?: string) => Promise<AuthInfo | undefined>;

/**
 * Lets in only a verified agent. withMcpAuth answers 401 whenever `verify` throws, and a 401 makes the
 * client ask its person to sign in again. A check that could not run is a 503 instead: try again shortly.
 */
export function requireAgent(handler: (request: Request) => Promise<Response>, verify: Verify, path: string) {
  return async (request: Request) => {
    let checked = true;
    const guarded = withMcpAuth(handler, async (incoming, token) => {
      checked = false;
      const agent = await verify(incoming, token);
      checked = true;
      return agent;
    }, { required: true, resourceMetadataPath: `/.well-known/oauth-protected-resource${path}` });
    const response = await guarded(request);
    return checked ? response : new Response("Sign-in could not be checked. Try again shortly.", { status: 503, headers: { "Retry-After": "5" } });
  };
}

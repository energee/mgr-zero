// The background worker uses an explicitly approved public OAuth grant, never
// a person's session or a service-role token for domain reads.
import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import { leaseSlackGrant, saveSlackGrant } from "@/lib/chat/jobs";
import { readPublicEnv } from "@/lib/env/public";
import { sha256 } from "@/lib/hash";

export type SlackGrantConfig = { clientId: string; initialRefreshToken: string };

/** Use the same client for configuration, OAuth refresh and the bearer identity check. */
export function slackGrantConfig(): SlackGrantConfig | undefined {
  const clientId = process.env.SLACK_AGENT_CLIENT_ID?.trim();
  const initialRefreshToken = process.env.SLACK_AGENT_REFRESH_TOKEN?.trim();
  if (clientId && initialRefreshToken) return { clientId, initialRefreshToken };
}

/** Serializes refresh-token rotation through the service-only grant lease. */
export async function slackAgentToken(breweryId: string, config = slackGrantConfig()): Promise<string> {
  if (!config) throw new Error("Slack agent OAuth grant is not configured");
  const { clientId, initialRefreshToken } = config;
  const { supabaseUrl, supabasePublishableKey } = readPublicEnv();
  const seedHash = sha256(initialRefreshToken);
  const deadline = Date.now() + 5_000;

  while (true) {
    const grant = await leaseSlackGrant(breweryId, seedHash);
    if (grant) {
      if ("accessToken" in grant) return grant.accessToken;
      const refreshToken = grant.refreshToken ?? initialRefreshToken;
      let response: Response;
      let tokens: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; token_type?: unknown };
      try {
        response = await fetch(`${supabaseUrl}/auth/v1/oauth/token`, {
          method: "POST",
          headers: { apikey: supabasePublishableKey, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken }),
          signal: AbortSignal.timeout(10_000),
          redirect: "error",
          cache: "no-store",
        });
        if (!response.ok) throw new Error("OAuth refresh refused");
        tokens = await response.json() as typeof tokens;
      } catch {
        // Do not expose Auth response bodies or request credentials to job logs.
        // The database lease expires after 15 seconds; never retry a spent seed here.
        throw new Error("Slack agent OAuth refresh failed; reconnect the grant if it was revoked");
      }
      if (!tokens || typeof tokens.access_token !== "string" || !tokens.access_token
        || typeof tokens.expires_in !== "number" || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0
        || typeof tokens.token_type !== "string" || tokens.token_type.toLowerCase() !== "bearer"
        || (tokens.refresh_token !== undefined && (typeof tokens.refresh_token !== "string" || !tokens.refresh_token))) {
        throw new Error("Slack agent OAuth refresh returned invalid tokens");
      }
      // OAuth permits a refresh response to keep the existing refresh token.
      const rotatedRefreshToken = typeof tokens.refresh_token === "string" ? tokens.refresh_token : refreshToken;
      await saveSlackGrant(breweryId, grant.lease, tokens.access_token, rotatedRefreshToken, tokens.expires_in);
      return tokens.access_token;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Slack agent OAuth grant is busy; retry the job");
    await delay(Math.min(250, remaining));
  }
}

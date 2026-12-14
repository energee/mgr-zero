// Exercises the public-client setup and refresh grants against the isolated
// local Supabase stack. All credentials belong to newly created test fixtures.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { slackAgentToken } from "@/lib/agent/slack-grant";
import { leaseSlackGrant, saveSlackGrant } from "@/lib/chat/jobs";
import { buildContextFromBearer } from "@/lib/commands/context";
import { sha256 } from "@/lib/hash";
import { API, ANON, client } from "./agent-oauth";
import { makeBrewery, makeStaff, sql } from "./helpers";

const script = fileURLToPath(new URL("../scripts/connect-slack-agent.ts", import.meta.url));

/** Acts as the browser for the script, using a real fixture person's consent. */
async function connectPublicGrant() {
  const breweryId = (await makeBrewery()).id;
  const staff = await makeStaff(breweryId, "admin");
  sql(`update public.breweries set agents_enabled=true where id='${breweryId}'`);
  const person = client();
  const signedIn = await person.auth.signInWithPassword({ email: staff.email, password: "test-password-1" });
  if (signedIn.error) throw signedIn.error;
  const directory = await mkdtemp(join(tmpdir(), "mgr-slack-grant-"));
  const setup = spawn("bun", [script], {
    cwd: directory,
    env: { PATH: process.env.PATH, NODE_ENV: "test", NEXT_PUBLIC_SUPABASE_URL: API, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ANON },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const authorization = Promise.withResolvers<URL>();
  let output = "";
  let errors = "";
  setup.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
    const link = output.match(/^https?:\/\/\S+\/auth\/v1\/oauth\/authorize\?\S+$/m)?.[0];
    if (link) authorization.resolve(new URL(link));
  });
  setup.stderr.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
  const closed = once(setup, "close");
  try {
    const authorize = await Promise.race([
      authorization.promise,
      closed.then(() => { throw new Error(`Public OAuth setup exited before authorization: ${errors}`); }),
    ]);
    expect(authorize.searchParams.get("scope")).toBe("email");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const redirectUri = authorize.searchParams.get("redirect_uri")!;
    // An unrelated local request cannot finish or poison the pending approval.
    const wrongState = new URL(redirectUri);
    wrongState.search = "state=unrelated&code=not-an-authorization-code";
    expect((await fetch(wrongState)).status).toBe(400);
    const requested = await fetch(authorize, { redirect: "manual" });
    const authorizationId = new URL(requested.headers.get("location")!).searchParams.get("authorization_id")!;
    const details = await person.auth.oauth.getAuthorizationDetails(authorizationId);
    if (details.error) throw details.error;
    const approved = await person.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true });
    if (approved.error) throw approved.error;
    expect((await fetch(approved.data.redirect_url)).status).toBe(200);
    expect((await closed)[0], errors).toBe(0);
    const credentialPath = join(directory, ".env.slack-agent.local");
    const contents = await readFile(credentialPath, "utf8");
    const clientId = contents.match(/^SLACK_AGENT_CLIENT_ID='([^']+)'$/m)![1];
    const refreshToken = contents.match(/^SLACK_AGENT_REFRESH_TOKEN='([^']+)'$/m)![1];
    expect((await stat(credentialPath)).mode & 0o777).toBe(0o600);
    expect(output).not.toContain(refreshToken);
    expect(errors).not.toContain(refreshToken);
    expect(clientId).toBe(authorize.searchParams.get("client_id"));
    vi.stubEnv("SLACK_AGENT_CLIENT_ID", clientId);
    vi.stubEnv("SLACK_AGENT_REFRESH_TOKEN", refreshToken);
    return { breweryId, clientId, refreshToken, person };
  } finally {
    if (setup.exitCode === null && setup.signalCode === null) setup.kill("SIGTERM");
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
}

function expireAccessToken(breweryId: string): void {
  sql(`update private.slack_agent_grants set expires_at=clock_timestamp() where brewery_id='${breweryId}'`);
}

afterEach(() => { vi.unstubAllEnvs(); });

describe("Slack worker public OAuth grant", () => {
  it("bootstraps through PKCE, refreshes without a client secret, and caches the agent token", async () => {
    const grant = await connectPublicGrant();
    const token = await slackAgentToken(grant.breweryId);
    const ctx = await buildContextFromBearer(grant.breweryId, token);
    expect(ctx.agent).toEqual({ clientId: grant.clientId });
    expect(ctx.roles).toEqual(["admin"]);
    expect(await leaseSlackGrant(grant.breweryId, sha256(grant.refreshToken))).toEqual({ accessToken: token });
    expect(await slackAgentToken(grant.breweryId)).toBe(token);
    // The grant is not a user session: it cannot alter the approving account.
    const account = await fetch(`${API}/auth/v1/user`, {
      method: "PUT", headers: { apikey: ANON, authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ password: "agent-must-not-change-this-1" }),
    });
    expect(account.status).toBe(403);
  });

  it("persists rotated refresh credentials and serializes simultaneous refreshes", async () => {
    const grant = await connectPublicGrant();
    await slackAgentToken(grant.breweryId);
    expireAccessToken(grant.breweryId);
    const lease = await leaseSlackGrant(grant.breweryId, sha256(grant.refreshToken));
    if (!lease || !("lease" in lease) || !lease.refreshToken) throw new Error("Expected a stored public OAuth refresh grant");
    // Advance the real refresh lineage ourselves, then save that successor.
    // The worker must use it, not restart from its original environment seed.
    const response = await fetch(`${API}/auth/v1/oauth/token`, {
      method: "POST", headers: { apikey: ANON, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: grant.clientId, refresh_token: lease.refreshToken }),
    });
    expect(response.ok).toBe(true);
    const issued = await response.json() as { access_token: string; refresh_token: string };
    await saveSlackGrant(grant.breweryId, lease.lease, issued.access_token, issued.refresh_token, 1);
    const tokens = await Promise.all([slackAgentToken(grant.breweryId), slackAgentToken(grant.breweryId), slackAgentToken(grant.breweryId)]);
    for (const token of tokens) {
      expect(token).toBe(tokens[0]);
      expect((await buildContextFromBearer(grant.breweryId, token)).agent).toEqual({ clientId: grant.clientId });
    }
  });

  it("fails within a bounded wait when another worker holds the grant lease", async () => {
    const grant = await connectPublicGrant();
    const lease = await leaseSlackGrant(grant.breweryId, sha256(grant.refreshToken));
    expect(lease && "lease" in lease).toBe(true);
    const started = Date.now();
    await expect(slackAgentToken(grant.breweryId)).rejects.toThrow("grant is busy");
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("fails closed after revocation instead of falling back to a user or service token", async () => {
    const grant = await connectPublicGrant();
    await slackAgentToken(grant.breweryId);
    const revoked = await grant.person.auth.oauth.revokeGrant({ clientId: grant.clientId });
    if (revoked.error) throw revoked.error;
    expireAccessToken(grant.breweryId);
    await expect(slackAgentToken(grant.breweryId)).rejects.toThrow("Slack agent OAuth refresh failed");
    // A failed refresh leaves the lease held until its database expiry.
    expect(await leaseSlackGrant(grant.breweryId, sha256(grant.refreshToken))).toBeNull();
  });

  it("refuses an unconfigured worker before requesting a grant", async () => {
    vi.stubEnv("SLACK_AGENT_CLIENT_ID", "");
    vi.stubEnv("SLACK_AGENT_REFRESH_TOKEN", "");
    await expect(slackAgentToken(crypto.randomUUID())).rejects.toThrow("not configured");
  });
});

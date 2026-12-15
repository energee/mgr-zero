// Run with Bun from the project root. Only public project configuration is
// needed; the approving human signs in through MGR, never through this script.
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { open, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { readPublicEnv } from "../lib/env/public";

async function main(): Promise<void> {
  if (process.argv.includes("--help")) {
    console.log("Usage: NEXT_PUBLIC_SUPABASE_URL=... NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=... bun scripts/connect-slack-agent.ts\nOpen the printed link, sign in as an MGR brewery Admin, and approve MGR Slack worker.\nWrites .env.slack-agent.local in the current directory (refuses to overwrite).\nLoad its two server-only values into the worker environment; never commit them.");
    return;
  }
  const { supabaseUrl, supabasePublishableKey } = readPublicEnv();
  const project = new URL(supabaseUrl);
  if (project.protocol !== "https:" && !(project.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(project.hostname))) {
    throw new Error("The Supabase project must use HTTPS, except on localhost");
  }

  const outputPath = resolve(".env.slack-agent.local");
  // Reserve the ignored file before asking for authorization. Never replace an
  // existing deployment seed, or create a world-readable credential file.
  const output = await open(outputPath, "wx", 0o600);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  let saved = false;
  const { promise: callback, resolve: finishCallback, reject: failCallback } = Promise.withResolvers<string>();
  // Attach a handler immediately: a browser can return while registration is
  // still unwinding, before the main flow starts awaiting the callback.
  void callback.catch(() => {});
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    if (request.method !== "GET" || url.pathname !== "/callback") {
      response.writeHead(404).end("Not found");
      return;
    }
    if (url.searchParams.get("state") !== state) {
      response.writeHead(400).end("Invalid OAuth state. Return to the original authorization link.");
      return;
    }
    const code = url.searchParams.get("code");
    if (url.searchParams.has("error") || !code) {
      response.writeHead(400).end("Authorization was not approved. You can close this tab.");
      failCallback(new Error("OAuth authorization was denied or did not return a code"));
      return;
    }
    response.end("Authorization received. Check the setup terminal before closing it.");
    finishCallback(code);
  });
  const timer = setTimeout(() => failCallback(new Error("OAuth approval timed out after five minutes")), 300_000);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Could not bind the localhost OAuth callback");
    const redirectUri = `http://127.0.0.1:${address.port}/callback`;
    const registered = await fetch(`${supabaseUrl}/auth/v1/oauth/clients/register`, {
      method: "POST",
      headers: { apikey: supabasePublishableKey, "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "MGR Slack worker", client_type: "public", token_endpoint_auth_method: "none",
        redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "email",
      }),
      signal: AbortSignal.timeout(10_000), redirect: "error",
    });
    if (!registered.ok) throw new Error("OAuth client registration failed. Enable the Supabase OAuth server and dynamic client registration first.");
    const registration = await registered.json() as { client_id?: unknown; token_endpoint_auth_method?: unknown };
    if (typeof registration.client_id !== "string" || !registration.client_id || registration.token_endpoint_auth_method !== "none") {
      throw new Error("OAuth registration did not return a public client");
    }
    const clientId = registration.client_id;
    const authorize = new URL(`${supabaseUrl}/auth/v1/oauth/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "email", state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    }).toString();
    console.log(`Open this link in your browser, sign in as the brewery Admin, and approve MGR Slack worker:\n${authorize}`);
    const code = await callback;
    const exchanged = await fetch(`${supabaseUrl}/auth/v1/oauth/token`, {
      method: "POST",
      headers: { apikey: supabasePublishableKey, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier }),
      signal: AbortSignal.timeout(10_000), redirect: "error", cache: "no-store",
    });
    if (!exchanged.ok) throw new Error("OAuth code exchange failed. Run setup again and approve a fresh request.");
    const tokens = await exchanged.json() as { refresh_token?: unknown };
    // Keep the dotenv file safe to source; OAuth refresh tokens are opaque, not
    // shell code. Reject control characters and shell/dotenv interpolation.
    if (typeof tokens.refresh_token !== "string" || !/^[A-Za-z0-9._~+\/-]+=*$/.test(tokens.refresh_token)
      || !/^[A-Za-z0-9._~-]+$/.test(clientId)) throw new Error("OAuth returned invalid credential values");
    await output.writeFile(`SLACK_AGENT_CLIENT_ID='${clientId}'\nSLACK_AGENT_REFRESH_TOKEN='${tokens.refresh_token}'\n`, "utf8");
    await output.sync();
    saved = true;
    console.log("Saved .env.slack-agent.local (owner-only permissions). Load both values into the worker's server environment. No tokens were printed.");
  } finally {
    clearTimeout(timer);
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await output.close();
    if (!saved) await unlink(outputPath);
  }
}

main().catch(() => {
  // Provider responses and native fetch errors may contain credential material.
  console.error("Slack agent setup failed. Check the project URL/key, OAuth server and dynamic registration settings, approval, and whether .env.slack-agent.local already exists. No credentials were printed.");
  process.exitCode = 1;
});

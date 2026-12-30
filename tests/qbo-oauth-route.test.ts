import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({
  claim: vi.fn(), hold: vi.fn(), complete: vi.fn(), fail: vi.fn(), realmInUse: vi.fn(), exchangeState: vi.fn(),
}));
const session = vi.hoisted(() => ({ breweryCookie: "brewery-1" as string | undefined, roles: ["admin"] }));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: vi.fn((name: string) => name === "brewery" && session.breweryCookie ? { value: session.breweryCookie } : undefined),
    delete: vi.fn((name: string) => { if (name === "brewery") session.breweryCookie = undefined; }),
  })),
}));

vi.mock("@/lib/brewery", () => ({
  getActiveBrewery: vi.fn(async () => ({ id: "brewery-1", name: "Fixture brewery", roles: session.roles })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: vi.fn(async () => ({
    auth: { getClaims: vi.fn(async () => ({ data: { claims: { sub: "actor-1" } } })) },
  })),
}));

vi.mock("@/lib/supabase/integration-tokens", () => ({
  claimQboOAuth: lifecycle.claim,
  completeQboOAuthStore: lifecycle.complete,
  holdQboOAuthTokens: lifecycle.hold,
  failQboOAuth: lifecycle.fail,
  qboRealmInUse: lifecycle.realmInUse,
  qboOAuthExchangeState: lifecycle.exchangeState,
}));

import { GET } from "@/app/api/integrations/qbo/oauth/route";

describe("QuickBooks OAuth callback route", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    session.breweryCookie = "brewery-1";
    session.roles = ["admin"];
    vi.stubEnv("QBO_CLIENT_ID", "client-id");
    vi.stubEnv("QBO_CLIENT_SECRET", "client-secret");
    vi.stubEnv("QBO_REDIRECT_URI", "https://mgr.test/api/integrations/qbo/oauth");
    vi.stubEnv("QBO_API_BASE", "https://sandbox-quickbooks.api.intuit.com");
    lifecycle.claim.mockResolvedValue({ intentId: "intent-1", breweryId: "brewery-1", providerIntent: "connect", requestedScopes: ["com.intuit.quickbooks.accounting"] });
    lifecycle.fail.mockResolvedValue(undefined);
    lifecycle.hold.mockResolvedValue(undefined);
    lifecycle.realmInUse.mockResolvedValue(false);
    lifecycle.exchangeState.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("returns unavailable and does not claim a callback realm denied by CompanyInfo", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ Fault: { Detail: "access-secret" } }), { status: 403 }));
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=secret-code&state=opaque&realmId=known-victim-realm",
    ));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(lifecycle.complete).not.toHaveBeenCalled();
    expect(lifecycle.fail).toHaveBeenCalledWith("intent-1", "actor-1");
    expect(JSON.stringify([...response.headers])).not.toMatch(/access-secret|refresh-secret|secret-code/);
    expect(console.error).toHaveBeenCalledWith("qbo_oauth_failed", {
      name: "QboHttpError", status: 403, stage: "oauth_verify_realm",
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/access-secret|refresh-secret|secret-code/);
  });

  it("uses claimed scopes when the successful token response omits optional scope", async () => {
    vi.stubEnv("QBO_TAX_API_BASE", "https://qb-sandbox.api.intuit.com/graphql");
    const requestedScopes = ["com.intuit.quickbooks.accounting", "indirect-tax.tax-calculation.quickbooks"];
    lifecycle.claim.mockResolvedValue({
      intentId: "intent-1", breweryId: "brewery-1", providerIntent: "connect", requestedScopes,
    });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ CompanyInfo: { Id: "1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=secret-code&state=opaque&realmId=realm-1",
    ));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?connected=1");
    expect(lifecycle.complete).toHaveBeenCalledWith("intent-1", "actor-1", "realm-1",
      expect.objectContaining({ grantedScopes: requestedScopes }), null);
  });

  it("rejects invalid state before provider fetch", async () => {
    lifecycle.claim.mockResolvedValue(null);
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=secret-code&state=invalid&realmId=realm-1",
    ));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(lifecycle.exchangeState).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(lifecycle.complete).not.toHaveBeenCalled();
  });

  it("reports connected when a duplicate callback replays a state this Admin already completed", async () => {
    lifecycle.claim.mockResolvedValue(null);
    lifecycle.exchangeState.mockResolvedValue("completed");
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=second-code&state=opaque&realmId=realm-1",
    ));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?connected=1");
    expect(lifecycle.exchangeState).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/), "actor-1", "brewery-1");
    expect(fetch).not.toHaveBeenCalled();
    expect(lifecycle.complete).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("returns to Accounting with no flag while the first callback for this state is still exchanging", async () => {
    lifecycle.claim.mockResolvedValue(null);
    lifecycle.exchangeState.mockResolvedValue("exchanging");
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=second-code&state=opaque&realmId=realm-1",
    ));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting");
    expect(lifecycle.exchangeState).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/), "actor-1", "brewery-1");
    expect(fetch).not.toHaveBeenCalled();
    expect(lifecycle.complete).not.toHaveBeenCalled();
  });

  it("reports an OAuth error when a duplicate callback finds the first one failed", async () => {
    lifecycle.claim.mockResolvedValue(null);
    lifecycle.exchangeState.mockResolvedValue("recovery_required");
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=second-code&state=opaque&realmId=realm-1",
    ));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(fetch).not.toHaveBeenCalled();
    expect(lifecycle.complete).not.toHaveBeenCalled();
  });

  it("uses the verified membership default when an Admin returns without a brewery cookie", async () => {
    session.breweryCookie = undefined;
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ CompanyInfo: { Id: "1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=secret-code&state=opaque&realmId=realm-1",
    ));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?connected=1");
    expect(lifecycle.claim).toHaveBeenCalledWith(expect.any(String), "actor-1", "brewery-1", expect.any(String));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a stale brewery cookie", "brewery-2", "admin"],
    ["a non-Admin membership", "brewery-1", "sales"],
  ])("rejects %s before claiming state or fetching QuickBooks", async (_label, cookie, role) => {
    session.breweryCookie = cookie;
    session.roles = [role];
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request(
      "https://mgr.test/api/integrations/qbo/oauth?code=secret-code&state=opaque&realmId=realm-1",
    ));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(lifecycle.claim).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    // The stale choice is cleared, so it cannot refuse the next attempt too; a real one is kept.
    expect(session.breweryCookie).toBe(role === "admin" ? undefined : cookie);
  });

  it("logs missing configuration before any session or provider work", async () => {
    vi.stubEnv("QBO_CLIENT_ID", undefined);
    const response = await GET(new Request("https://mgr.test/api/integrations/qbo/oauth?code=code-secret"));
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(console.error).toHaveBeenCalledWith("qbo_oauth_callback_failed", {
      name: "Error", status: null, stage: "oauth_config",
    });
    expect(lifecycle.claim).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });

  it("logs database claim failures without their message", async () => {
    lifecycle.claim.mockRejectedValueOnce(new Error("database-secret"));
    const response = await GET(new Request("https://mgr.test/api/integrations/qbo/oauth?code=code-secret&state=state-secret&realmId=realm-1"));
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(console.error).toHaveBeenCalledWith("qbo_oauth_callback_failed", {
      name: "Error", status: null, stage: "oauth_claim",
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });

  it.each([400, 503])("logs Intuit token HTTP %i without the body", async (status) => {
    vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ error: "body-secret" }, { status })));
    const response = await GET(new Request("https://mgr.test/api/integrations/qbo/oauth?code=code-secret&state=state-secret&realmId=realm-1"));
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/accounting?error=oauth");
    expect(console.error).toHaveBeenCalledWith("qbo_oauth_failed", {
      name: "QboHttpError", status, stage: "oauth_exchange",
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });
});

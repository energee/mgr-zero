import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({ claim: vi.fn(), complete: vi.fn(), fail: vi.fn() }));
const session = vi.hoisted(() => ({ breweryCookie: "brewery-1" as string | undefined, roles: ["admin"] }));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: vi.fn((name: string) => name === "brewery" && session.breweryCookie ? { value: session.breweryCookie } : undefined),
    delete: vi.fn((name: string) => { if (name === "brewery") session.breweryCookie = undefined; }),
  })),
}));
vi.mock("@/lib/brewery", () => ({
  getActiveBrewery: vi.fn(async () => ({ id: "brewery-1", name: "Fixture", roles: session.roles })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerClient: vi.fn(async () => ({ auth: { getClaims: vi.fn(async () => ({ data: { claims: { sub: "actor-1" } } })) } })),
}));
vi.mock("@/lib/supabase/integration-tokens", () => ({
  claimSquareOAuth: lifecycle.claim, completeSquareOAuthStore: lifecycle.complete, failSquareOAuth: lifecycle.fail,
}));

import { GET } from "@/app/api/integrations/square/oauth/route";

describe("Square OAuth callback", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    session.breweryCookie = "brewery-1";
    session.roles = ["admin"];
    vi.stubEnv("SQUARE_APPLICATION_ID", "sandbox-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "sandbox-secret");
    vi.stubEnv("SQUARE_REDIRECT_URI", "https://mgr.test/api/integrations/square/oauth");
    vi.stubEnv("SQUARE_ENVIRONMENT", "sandbox");
    lifecycle.claim.mockResolvedValue({ intentId: "intent-1", breweryId: "brewery-1", providerIntent: "connect" });
    lifecycle.fail.mockResolvedValue(undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it.each([
    ["wrong brewery", "brewery-2", "admin"],
    ["wrong current role", "brewery-1", "warehouse"],
  ])("rejects %s before state claim or provider fetch", async (_label, breweryCookie, role) => {
    session.breweryCookie = breweryCookie;
    session.roles = [role];
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(new Request("https://mgr.test/api/integrations/square/oauth?code=secret&state=opaque"));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/pos?error=oauth");
    expect(lifecycle.claim).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("square_oauth_callback_failed", {
      name: "Error", status: null, stage: "oauth_session",
    });
    // The stale choice is cleared, so it cannot refuse the next attempt too; a real one is kept.
    expect(session.breweryCookie).toBe(role === "admin" ? undefined : breweryCookie);
  });

  it("rejects invalid durable state before provider fetch", async () => {
    lifecycle.claim.mockResolvedValue(null);
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);

    await GET(new Request("https://mgr.test/api/integrations/square/oauth?code=secret&state=bad"));

    expect(fetch).not.toHaveBeenCalled();
    expect(lifecycle.complete).not.toHaveBeenCalled();
  });

  it("exchanges a claimed code, verifies the merchant locations, and stores the connection", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: "access-secret", refresh_token: "refresh-secret",
        expires_at: "2030-01-01T12:00:00Z", merchant_id: "merchant-1",
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ locations: [
        { id: "location-1", name: "Taproom", status: "ACTIVE", merchant_id: "merchant-1" },
      ] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    lifecycle.complete.mockResolvedValue("connection-1");

    const response = await GET(new Request("https://mgr.test/api/integrations/square/oauth?code=one-time&state=opaque"));

    expect(response.headers.get("location")).toBe("https://mgr.test/settings/pos?connected=1");
    expect(lifecycle.complete).toHaveBeenCalledWith(
      "intent-1", "actor-1",
      expect.objectContaining({ merchantId: "merchant-1", accessToken: "access-secret" }),
      [{ id: "location-1", name: "Taproom", status: "ACTIVE" }],
    );
    expect(lifecycle.fail).not.toHaveBeenCalled();
  });

  it("classifies missing configuration before claiming OAuth state", async () => {
    vi.stubEnv("SQUARE_APPLICATION_SECRET", undefined);
    const response = await GET(new Request("https://mgr.test/api/integrations/square/oauth?code=code-secret"));
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/pos?error=oauth");
    expect(console.error).toHaveBeenCalledWith("square_oauth_callback_failed", {
      name: "Error", status: null, stage: "oauth_config",
    });
    expect(lifecycle.claim).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });

  it("logs provider failures with status and stage but no callback credentials", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ errors: [{ detail: "body-secret" }] }, { status: 403 })));
    const response = await GET(new Request("https://mgr.test/api/integrations/square/oauth?code=code-secret&state=state-secret"));
    expect(response.headers.get("location")).toBe("https://mgr.test/settings/pos?error=oauth");
    expect(console.error).toHaveBeenCalledWith("square_oauth_failed", {
      name: "Error", status: 403, stage: "oauth_exchange",
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });
});

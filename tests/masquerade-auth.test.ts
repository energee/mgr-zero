import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const boundary = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  server: vi.fn(),
  ssr: vi.fn(),
  stop: vi.fn(),
  signOut: vi.fn(),
  signIn: vi.fn(),
  listGrants: vi.fn(),
  squareComplete: vi.fn(),
  qboComplete: vi.fn(),
  slackComplete: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => boundary.cookies.has(name) ? { name, value: boundary.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => { boundary.cookies.set(name, value); },
    has: (name: string) => boundary.cookies.has(name),
  }),
}));
vi.mock("next/navigation", () => ({ redirect: (path: string): never => { throw new Error(`redirect:${path}`); }, unstable_rethrow: (error: unknown) => { throw error; } }));
vi.mock("@/lib/supabase/server", () => ({ createServerClient: boundary.server, verifyCurrentPassword: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: boundary.ssr }));
vi.mock("@/lib/auth/masquerade", () => ({ stopMasquerade: boundary.stop }));
vi.mock("@/lib/auth/request-context", () => ({
  createRequestAuthContext: () => ({ getCustomerMemberships: async () => [{ customerId: "target-customer" }] }),
  getRequestIdentity: vi.fn(),
}));
vi.mock("@/lib/commands/all", () => ({}));
vi.mock("@/lib/commands/context", () => ({ buildContext: vi.fn() }));
vi.mock("@/lib/qbo", () => ({ completeQboOAuth: boundary.qboComplete, qboConfig: vi.fn(), QboOAuthClient: vi.fn() }));
vi.mock("@/lib/pos", () => ({ completeSquareOAuth: boundary.squareComplete, squareConfig: vi.fn(), SquareClient: vi.fn() }));
vi.mock("@/lib/chat/oauth", () => ({ completeSlackInstall: boundary.slackComplete, slackAppOrigin: vi.fn(), slackRedirectUri: vi.fn() }));
vi.mock("@/lib/chat/slack-adapter", () => ({ slackOAuthPort: vi.fn() }));

import {
  acceptInvite, approveAgent, denyAgent, endPasswordSessions, login,
  logout, openInvite, revokeAgent, savePassword, sendReset, switchBrewery, switchCustomer,
} from "@/app/(auth)/actions";
import PasswordPage from "@/app/(auth)/password/page";
import AcceptPage from "@/app/(auth)/accept/page";
import AgentConsentPage from "@/app/(auth)/oauth/consent/page";
import ChatLinkPage from "@/app/(auth)/settings/chat/link/page";
import ConnectedAgentsPage from "@/app/(app)/settings/agents/page";
import { GET as confirmAuth } from "@/app/(auth)/auth/confirm/route";
import { GET as squareOAuth } from "@/app/api/integrations/square/oauth/route";
import { GET as qboOAuth } from "@/app/api/integrations/qbo/oauth/route";
import { GET as slackOAuth } from "@/app/api/chat/slack/oauth/route";
import { agentGrants, agentNames } from "@/lib/agent/agent-names";
import { PASSWORD_SAVED_COOKIE } from "@/lib/auth/password";

beforeEach(() => {
  vi.clearAllMocks();
  boundary.cookies.clear();
  boundary.cookies.set("mgr-masquerade", "private-session");
  boundary.server.mockResolvedValue({ auth: { signOut: boundary.signOut, signInWithPassword: boundary.signIn, oauth: { listGrants: boundary.listGrants } } });
  boundary.signOut.mockResolvedValue({ error: null });
  boundary.stop.mockImplementation(async () => { boundary.cookies.delete("mgr-masquerade"); });
});

afterEach(() => { vi.restoreAllMocks(); });

const protectedActions = [
  ["password login", () => login({}, new FormData())],
  ["email login", () => {
    const form = new FormData();
    form.set("signInMethod", "link");
    return login({}, form);
  }],
  ["password reset", () => sendReset({}, new FormData())],
  ["password change", () => savePassword(new FormData())],
  ["session revocation", () => endPasswordSessions()],
  ["emailed invitation code", () => openInvite(new FormData())],
  ["Auth invitation acceptance", () => acceptInvite(new FormData())],
  ["agent approval", () => approveAgent(new FormData())],
  ["agent denial", () => denyAgent(new FormData())],
  ["agent revocation", () => revokeAgent(new FormData())],
] as const;

describe.each(["private-session", "stale-session", ""])("Auth protection with cookie %j", cookie => {
  beforeEach(() => { boundary.cookies.set("mgr-masquerade", cookie); });

  it.each(protectedActions)("refuses %s before touching the operator's Auth session", async (_name, action) => {
    await expect(action()).rejects.toThrow("redirect:/masquerade");
    expect(boundary.server).not.toHaveBeenCalled();
  });
});

describe("identity-sensitive entry pages", () => {
  it.each([
    ["password, including a previously saved result", () => PasswordPage({ searchParams: Promise.resolve({ saved: "1" }) })],
    ["Auth invitation", () => AcceptPage({ searchParams: Promise.resolve({ audience: "staff" }) })],
    ["agent consent", () => AgentConsentPage({ searchParams: Promise.resolve({ authorization_id: "operator-request" }) })],
    ["Slack link consent", () => ChatLinkPage({ searchParams: Promise.resolve({ proof: "operator-proof" }) })],
    ["connected agents", () => ConnectedAgentsPage({ searchParams: Promise.resolve({}) })],
  ] as const)("does not show the operator's %s under the target identity", async (_name, page) => {
    boundary.cookies.set(PASSWORD_SAVED_COOKIE, "1");
    await expect(page()).rejects.toThrow("redirect:/masquerade");
    expect(boundary.server).not.toHaveBeenCalled();
  });

  it("does not read or name proposals with the operator's OAuth grants", async () => {
    boundary.listGrants.mockResolvedValue({ data: [{ client: { id: "operator-client", name: "Operator's private agent" } }], error: null });
    const grants = await agentGrants();
    expect(grants).toEqual([]);
    expect(agentNames(grants)("operator-client")).toBe("Your agent");
    expect(boundary.server).not.toHaveBeenCalled();
    expect(boundary.listGrants).not.toHaveBeenCalled();
  });
});

describe("Auth and integration callbacks", () => {
  it.each([
    "code=operator-recovery&next=%2Fpassword",
    "code=operator-login",
    "token_hash=operator-invite&type=invite&audience=staff",
  ])("does not consume a one-time Auth link during masquerade: %s", async query => {
    const response = await confirmAuth(new NextRequest(`https://mgr.test/auth/confirm?${query}`));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://mgr.test/masquerade");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(boundary.ssr).not.toHaveBeenCalled();
  });

  it.each([
    ["Square", squareOAuth], ["QuickBooks", qboOAuth], ["Slack", slackOAuth],
  ] as const)("refuses %s before any token exchange or state claim", async (_provider, callback) => {
    const response = await callback(new Request("https://mgr.test/callback?code=secret-code&state=secret-state"));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).not.toMatch(/secret-code|secret-state/);
    expect(boundary.server).not.toHaveBeenCalled();
    expect(boundary.squareComplete).not.toHaveBeenCalled();
    expect(boundary.qboComplete).not.toHaveBeenCalled();
    expect(boundary.slackComplete).not.toHaveBeenCalled();
  });
});

describe("exits and ordinary membership selection", () => {
  it("signs out even with a stale masquerade cookie and failed global Auth revocation", async () => {
    boundary.cookies.set("mgr-masquerade", "stale-session");
    boundary.signOut.mockResolvedValueOnce({ error: new Error("Auth unavailable") });
    await expect(logout(new FormData())).rejects.toThrow("redirect:/login");
    expect(boundary.stop).toHaveBeenCalledExactlyOnceWith();
    expect(boundary.cookies.has("mgr-masquerade")).toBe(false);
    expect(boundary.signOut.mock.calls).toEqual([[], [{ scope: "local" }]]);

    // The cleared cookie must not trap this browser at the Switch user screen.
    boundary.signIn.mockResolvedValue({ error: { status: 400 } });
    const form = new FormData();
    form.set("email", "operator@example.test");
    form.set("password", "wrong-password");
    await expect(login({}, form)).resolves.toEqual({ email: "operator@example.test", error: "Incorrect email or password." });
    expect(boundary.signIn).toHaveBeenCalled();
  });

  it("continues signing out when private-session revocation fails after cookie cleanup", async () => {
    boundary.stop.mockImplementation(async () => {
      boundary.cookies.delete("mgr-masquerade");
      throw new Error("private-session-secret");
    });
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(logout(new FormData())).rejects.toThrow("redirect:/login");
    expect(boundary.cookies.has("mgr-masquerade")).toBe(false);
    expect(boundary.signOut).toHaveBeenCalledExactlyOnceWith();
    expect(diagnostic).toHaveBeenCalledWith("masquerade_logout_cleanup_failed", {
      name: "Error", status: null, stage: "masquerade_revoke",
    });
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("private-session-secret");
  });

  it("signs out an ordinary session without invoking masquerade cleanup", async () => {
    boundary.cookies.delete("mgr-masquerade");
    await expect(logout(new FormData())).rejects.toThrow("redirect:/login");
    expect(boundary.stop).not.toHaveBeenCalled();
    expect(boundary.signOut).toHaveBeenCalledExactlyOnceWith();
  });

  it("returns a buyer who signs out to the portal sign-in page", async () => {
    boundary.cookies.delete("mgr-masquerade");
    const form = new FormData();
    form.set("portal", "1");
    await expect(logout(form)).rejects.toThrow("redirect:/portal/login");
    expect(boundary.signOut).toHaveBeenCalledExactlyOnceWith();
  });

  it("allows the target's brewery and customer selection without ending masquerade", async () => {
    const brewery = new FormData();
    brewery.set("breweryId", "target-brewery");
    await expect(switchBrewery(brewery)).rejects.toThrow("redirect:/");
    const customer = new FormData();
    customer.set("customerId", "target-customer");
    await expect(switchCustomer(customer)).rejects.toThrow("redirect:/portal");
    expect(boundary.cookies.get("brewery")).toBe("target-brewery");
    expect(boundary.cookies.get("customer")).toBe("target-customer");
    expect(boundary.cookies.get("mgr-masquerade")).toBe("private-session");
    expect(boundary.stop).not.toHaveBeenCalled();
  });
});

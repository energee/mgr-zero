// Gates the staff deep-link redirect, shared hidden form field, consent-first email callback,
// and the callback's local sign-out when a wrong-audience invite cannot be revoked.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as Registry from "@/lib/commands/registry";

const identity = vi.hoisted(() => vi.fn());
const pending = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
const requestHeaders = vi.hoisted(() => new Headers());
const exchangeCodeForSession = vi.hoisted(() => vi.fn());
const verifyOtp = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
vi.mock("@/lib/commands/registry", async original => ({ ...await original<typeof Registry>(), runCommand: pending }));
vi.mock("@/lib/auth/request-context", () => ({
  getRequestIdentity: identity,
  getStaffMemberships: async () => [],
  getRequestAuthContext: () => ({
    getIdentity: identity,
    getSupabaseClient: async () => ({}),
    getStaffMemberships: async () => [{}],
    getCustomerMemberships: async () => [],
  }),
  homePath: async () => "/",
}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders, cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: (path: string): never => { throw new Error(`redirect:${path}`); } }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { exchangeCodeForSession, verifyOtp, signOut } }) }));

import { getActiveBrewery } from "@/lib/brewery";
import { getActiveCustomer } from "@/lib/portal";
import LoginPage from "@/app/(auth)/login/page";
import PortalLoginPage from "@/app/(auth)/portal/login/page";
import { LoginForm } from "@/components/login-form";
import { GET } from "@/app/(auth)/auth/confirm/route";

beforeEach(() => {
  identity.mockResolvedValue(null);
  pending.mockResolvedValue([]);
  requestHeaders.delete("x-mgr-path");
  exchangeCodeForSession.mockResolvedValue({ data: { user: { id: "staff" } }, error: null });
});

describe("staff deep-link sign-in (#1399)", () => {
  it("encodes the requested staff path and query in the signed-out redirect", async () => {
    requestHeaders.set("x-mgr-path", "/settings/team?tab=invites");
    await expect(getActiveBrewery()).rejects.toThrow("redirect:/login?next=%2Fsettings%2Fteam%3Ftab%3Dinvites");
  });

  it("sends a signed-out buyer back to the portal page they asked for", async () => {
    requestHeaders.set("x-mgr-path", "/portal/invoices?page=2");
    await expect(getActiveCustomer()).rejects.toThrow("redirect:/portal/login?next=%2Fportal%2Finvoices%3Fpage%3D2");
  });

  it.each([
    ["staff", LoginPage, "/settings/team"], ["buyer", PortalLoginPage, "/portal/invoices"],
  ])("honors next on the %s sign-in page, signed out or already signed in", async (_who, Page, next) => {
    const page = await Page({ searchParams: Promise.resolve({ next }) });
    expect(page.type).toBe(LoginForm);
    expect(page.props.next).toBe(next);
    identity.mockResolvedValue({ userId: "someone" });
    await expect(Page({ searchParams: Promise.resolve({ next }) })).rejects.toThrow(`redirect:${next}`);
  });

  it("submits next with the shared form", () => {
    const html = renderToStaticMarkup(createElement(LoginForm, { next: "/settings/team" }));
    expect(html).toMatch(/<form[^>]*>[\s\S]*<input[^>]*name="next"[^>]*value="\/settings\/team"/);
    expect(html).toContain("Email me a link");
  });

  it.each([false, true])("keeps email-link invitations first (pending=%s)", async hasInvitations => {
    pending.mockResolvedValue(hasInvitations ? [{}] : []);
    const response = await GET(new NextRequest("http://localhost:3000/auth/confirm?code=valid&next=%2Fsettings%2Fteam%3Ftab%3Dinvites"));
    expect(response.headers.get("location")).toBe(`http://localhost:3000${hasInvitations ? "/invitations" : "/settings/team?tab=invites"}`);
    expect(exchangeCodeForSession).toHaveBeenCalledWith("valid");
  });

  it.each(["/password", "/password?portal=1"])("finishes recovery at %s even with pending invitations", async next => {
    pending.mockResolvedValue([{}]);
    const response = await GET(new NextRequest(`http://localhost:3000/auth/confirm?${new URLSearchParams({ code: "recovery", next })}`));
    expect(response.headers.get("location")).toBe(`http://localhost:3000${next}`);
    expect(exchangeCodeForSession).toHaveBeenCalledWith("recovery");
  });
});

describe("a failed emailed link", () => {
  const follow = async (query: Record<string, string>) =>
    (await GET(new NextRequest(`http://localhost:3000/auth/confirm?${new URLSearchParams(query)}`))).headers.get("location");

  // Auth answers a used or timed-out link with no code, and refuses a code from a link another browser asked for.
  it.each([
    ["used or timed out", {}], ["opened in another browser", { code: "elsewhere" }],
  ])("asks for a new link of the same kind when it is %s", async (_why, query) => {
    exchangeCodeForSession.mockResolvedValue({ data: { user: null }, error: { code: "pkce_code_verifier_not_found" } });
    // Only a reset link asks for /password; an address outside MGR falls back to it.
    expect(await follow({ ...query, next: "/password?portal=1" })).toBe("http://localhost:3000/reset?expired=1&portal=1");
    for (const next of ["/password", "https://evil.example/portal"]) {
      expect(await follow({ ...query, next })).toBe("http://localhost:3000/reset?expired=1");
    }
    for (const next of ["/orders", "/portal", "/portal/orders?page=2", "/"]) {
      expect(await follow({ ...query, next })).toBe(`http://localhost:3000/login?${new URLSearchParams({ error: "link", next })}`);
    }
  });

  it("replaces the old error once a new link is sent", async () => {
    const page = (query: Record<string, string>) => LoginPage({ searchParams: Promise.resolve(query) });
    // LoginForm keeps its first error for as long as React keeps the form, so a new outcome needs a new form.
    expect((await page({ sent: "1", next: "/orders" })).key).not.toBe((await page({ error: "link", next: "/orders" })).key);
  });

  it("says on the sign-in page what happened, with a new link one step away (#2766)", async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ error: "link", next: "/orders" }) }));
    expect(html).toContain("This sign-in link was used, has timed out, or was opened in a different browser.");
    expect(html).toContain("Email me a link");
    expect(html).toMatch(/<input[^>]*name="next"[^>]*value="\/orders"/);
  });
});

describe("wrong-audience invite link", () => {
  it("ends the verified session locally when Auth cannot revoke it", async () => {
    verifyOtp.mockResolvedValue({ data: { user: { user_metadata: { mgr_invite_kind: "staff" } } }, error: null });
    signOut.mockResolvedValueOnce({ error: { code: "unexpected_failure" } }).mockResolvedValueOnce({ error: null });
    const response = await GET(new NextRequest("http://localhost:3000/auth/confirm?token_hash=synthetic&type=invite&audience=customer"));
    expect(response.headers.get("location")).toBe("http://localhost:3000/invite-expired");
    expect(signOut.mock.calls).toEqual([[], [{ scope: "local" }]]);
  });
});

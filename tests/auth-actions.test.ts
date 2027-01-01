import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LoginForm } from "@/components/login-form";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Registry from "@/lib/commands/registry";

const auth = vi.hoisted(() => ({ signInWithOtp: vi.fn(), signInWithPassword: vi.fn(), resetPasswordForEmail: vi.fn(), updateUser: vi.fn(), getUser: vi.fn(), getClaims: vi.fn(), signOut: vi.fn(), verifyOtp: vi.fn() }));
const redirect = vi.hoisted(() => vi.fn((path: string): never => { throw new Error(`redirect:${path}`); }));
const verifyCurrentPassword = vi.hoisted(() => vi.fn());
const memberships = vi.hoisted(() => ({ staff: [{}] as unknown[], customer: [] as unknown[] }));
const cookieStore = vi.hoisted(() => ({ set: vi.fn(), get: vi.fn((): { value: string } | undefined => undefined), delete: vi.fn() }));
const pendingInvitations = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/commands/registry", async (original) => ({
  ...await original<typeof Registry>(),
  runCommand: pendingInvitations,
}));

vi.mock("@/lib/supabase/server", () => ({ createServerClient: async () => ({ auth }), verifyCurrentPassword }));
vi.mock("@/lib/auth/request-context", async (original) => ({
  ...await original<typeof import("@/lib/auth/request-context")>(),
  getRequestIdentity: async () => ({ userId: "owner" }),
  createRequestAuthContext: () => ({ getIdentity: async () => ({ userId: "owner" }), getSupabaseClient: async () => ({ auth }), getStaffMemberships: async () => memberships.staff, getCustomerMemberships: async () => memberships.customer }),
}));
vi.mock("@/lib/commands/context", async (original) => ({
  ...await original<typeof import("@/lib/commands/context")>(),
  buildRouteContext: async () => ({}),
}));
vi.mock("@/lib/env/server", () => ({ getServerEnv: () => ({ dedicated: false }) }));
vi.mock("next/headers", () => ({
  cookies: async () => cookieStore,
  headers: async () => new Headers({ origin: "https://attacker.invalid" }),
}));
vi.mock("next/navigation", () => ({
  redirect,
  // Next's own rethrow knows only its real redirect errors; this one knows the fake above.
  unstable_rethrow: (error: unknown) => { if (error instanceof Error && error.message.startsWith("redirect:")) throw error; },
}));

import { acceptAccountInvitation, acceptInvite, login, openInvite, savePassword, sendReset, switchBrewery, switchCustomer } from "@/app/(auth)/actions";
import CreateBreweryPage from "@/app/(auth)/create-brewery/page";
import { PASSWORD_SAVED_COOKIE } from "@/lib/auth/password";

vi.stubEnv("APP_URL", "https://mgr.example");
afterAll(() => vi.unstubAllEnvs());

describe("passwordless sign-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.signInWithOtp.mockResolvedValue({ error: null });
  });

  const email = "maria@example.com";
  function linkForm() {
    const form = new FormData();
    form.set("email", email);
    form.set("signInMethod", "link");
    return form;
  }

  it("replaces each result for link → wrong password → link at the same destination (#2916)", async () => {
    const html = renderToStaticMarkup(createElement(LoginForm));
    const button = html.match(/<button[^>]*>Email me a link<\/button>/)?.[0];
    const name = button?.match(/\bname="([^"]+)"/)?.[1];
    const value = button?.match(/\bvalue="([^"]+)"/)?.[1];
    if (!name || !value) throw new Error("Email me a link has no submitter name or value");

    const form = new FormData();
    form.set("email", email);
    form.set("next", "/settings/team?tab=invites");
    form.set(name, value);
    const sent = await login({ error: "Expired link" }, form);
    expect(sent).toEqual({ email, sent: true });

    form.delete(name);
    form.set("password", "wrong");
    auth.signInWithPassword.mockResolvedValueOnce({ error: { status: 400 } });
    const failed = await login(sent, form);
    expect(failed).toEqual({ email, error: "Incorrect email or password." });

    form.set(name, value);
    expect(await login(failed, form)).toEqual(sent);
    expect(auth.signInWithOtp).toHaveBeenLastCalledWith({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: "https://mgr.example/auth/confirm?next=%2Fsettings%2Fteam%3Ftab%3Dinvites" },
    });
  });

  it.each([0, 500, 503])("replaces success with a send outage (status %s)", async status => {
    const form = linkForm();
    const sent = await login({}, form);
    auth.signInWithOtp.mockResolvedValueOnce({ error: { status } });
    expect(await login(sent, form)).toEqual({ email, error: "The sign-in link could not be sent. Try again in a few minutes." });
  });

  it.each([422, 429])("keeps account and rate-limit responses indistinguishable from success (status %s)", async status => {
    auth.signInWithOtp.mockResolvedValueOnce({ error: { status } });
    expect(await login({}, linkForm())).toEqual({ email, sent: true });
  });

  it.each([undefined, "", "not-an-email"])("rejects invalid email %s before Auth even without browser validation (#708)", async value => {
    const form = linkForm();
    if (value === undefined) form.delete("email");
    else form.set("email", value);
    expect(await login({}, form)).toEqual({ error: "Enter a valid email address." });
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it("keeps portal sign-in password-only even with a link submitter", async () => {
    const form = linkForm();
    form.set("portal", "1");
    form.set("password", "wrong");
    auth.signInWithPassword.mockResolvedValueOnce({ error: { status: 400 } });
    expect(await login({}, form)).toEqual({ email, error: "Incorrect email or password." });
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it("uses the configured origin and rejects an unsafe destination", async () => {
    const form = linkForm();
    form.set("next", "//evil.example");
    await login({}, form);
    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: "https://mgr.example/auth/confirm?next=%2F" },
    });
  });
});

describe("set new password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getUser.mockResolvedValue({ data: { user: { id: "owner", email: "owner@example.com" } }, error: null });
    auth.getClaims.mockResolvedValue({ data: { claims: { sub: "owner", amr: [{ method: "password", timestamp: Date.now() / 1000 }] } }, error: null });
    verifyCurrentPassword.mockResolvedValue(null);
    auth.updateUser.mockResolvedValue({ error: null });
    auth.signOut.mockResolvedValue({ error: null });
    memberships.staff = [{}];
    memberships.customer = [];
  });

  function changeForm(overrides: Record<string, string> = {}) {
    const form = new FormData();
    for (const [name, value] of Object.entries({ currentPassword: "old-password", password: "new-password", confirmPassword: "new-password", ...overrides })) form.set(name, value);
    return form;
  }

  it("redirects with the Supabase error code, never its message (#472)", async () => {
    auth.updateUser.mockResolvedValue({ error: { code: "same_password", message: "provider detail" } });
    await expect(savePassword(changeForm())).rejects.toThrow(new Error("redirect:/password?error=same_password"));
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each([["/portal", "/reset?expired=1&portal=1"], ["/orders", "/reset?expired=1"]])("asks for a new link on the right side when the session has ended (next=%s)", async (next, destination) => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { code: "session_not_found" } });
    await expect(savePassword(changeForm({ next }))).rejects.toThrow(new Error(`redirect:${destination}`));
  });

  it("refuses mismatched confirmation before reauthentication or update", async () => {
    await expect(savePassword(changeForm({ confirmPassword: "a typo" }))).rejects.toThrow(new Error("redirect:/password?error=confirmPassword"));
    expect(verifyCurrentPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    { field: "currentPassword", value: "" },
    { field: "password", value: "short" },
    { field: "confirmPassword", value: "a typo" },
  ])("retains the local exit when $field is invalid", async ({ field, value }) => {
    await expect(savePassword(changeForm({ [field]: value, next: "/orders" }))).rejects.toThrow(`redirect:/password?error=${field}&next=%2Forders`);
    expect(verifyCurrentPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("rejects wrong current password and never changes the account", async () => {
    verifyCurrentPassword.mockResolvedValue("invalid_credentials");
    await expect(savePassword(changeForm({ email: "attacker@example.com", next: "/orders" }))).rejects.toThrow(new Error("redirect:/password?error=wrong_current&next=%2Forders"));
    expect(verifyCurrentPassword).toHaveBeenCalledWith("owner@example.com", "old-password", "owner");
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("retains the local exit when current-password verification fails", async () => {
    verifyCurrentPassword.mockResolvedValue("unexpected_failure");
    await expect(savePassword(changeForm({ next: "/orders" }))).rejects.toThrow("redirect:/password?error=reauth_failed&next=%2Forders");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("saves with current password then revokes only other sessions", async () => {
    await expect(savePassword(changeForm({ next: "/orders" }))).rejects.toThrow(new Error("redirect:/"));
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "new-password", current_password: "old-password" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(auth.signOut.mock.invocationCallOrder[0]);
  });

  it("does not trust form recovery flags or unverified claims", async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: { sub: "owner", amr: [{ method: "recovery", timestamp: Date.now() / 1000 }] } }, error: { code: "bad_jwt" } });
    await expect(savePassword(changeForm({ currentPassword: "", recovery: "true" }))).rejects.toThrow(new Error("redirect:/password?error=currentPassword"));
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("accepts Auth-verified recovery without an old password and ends the recovery session", async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: { sub: "owner", amr: [{ method: "recovery", timestamp: Math.floor(Date.now() / 1000) }] } }, error: null });
    await expect(savePassword(changeForm({ currentPassword: "", next: "/orders" }))).rejects.toThrow(new Error("redirect:/login"));
    expect(verifyCurrentPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "new-password" });
    expect(auth.signOut.mock.calls).toEqual([[{ scope: "others" }], [{ scope: "local" }]]);
  });

  it("reports a saved password separately when session revocation fails", async () => {
    auth.signOut.mockResolvedValue({ error: { code: "unexpected_failure" } });
    await expect(savePassword(changeForm({ next: "/orders" }))).rejects.toThrow(new Error("redirect:/password?saved=1&error=revoke_failed&next=%2Forders"));
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });

  it("retains the saved outcome and local exit when the recovery session cannot end", async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: { sub: "owner", amr: [{ method: "recovery", timestamp: Math.floor(Date.now() / 1000) }] } }, error: null });
    auth.signOut.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { code: "unexpected_failure" } });
    await expect(savePassword(changeForm({ currentPassword: "", next: "/orders" }))).rejects.toThrow("redirect:/password?saved=1&error=signout_failed&next=%2Forders");
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(cookieStore.set).toHaveBeenCalledWith(PASSWORD_SAVED_COOKIE, "1", expect.objectContaining({ httpOnly: true }));
  });

  it("sends a buyer's recovery back to the portal sign-in", async () => {
    memberships.staff = [];
    memberships.customer = [{}];
    auth.getClaims.mockResolvedValue({ data: { claims: { sub: "owner", amr: [{ method: "recovery", timestamp: Math.floor(Date.now() / 1000) }] } }, error: null });
    await expect(savePassword(changeForm({ currentPassword: "", next: "/orders" }))).rejects.toThrow(new Error("redirect:/portal/login"));
  });

  it("keeps a buyer's saved outcome on the portal and marks it as really saved", async () => {
    memberships.staff = [];
    memberships.customer = [{}];
    auth.signOut.mockResolvedValue({ error: { code: "unexpected_failure" } });
    await expect(savePassword(changeForm())).rejects.toThrow(new Error("redirect:/password?saved=1&portal=1&error=revoke_failed"));
    expect(cookieStore.set).toHaveBeenCalledWith(PASSWORD_SAVED_COOKIE, "1", expect.objectContaining({ path: "/password", httpOnly: true }));
  });

  it("does not ask an account without an email for a current password", async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: "owner", email: undefined } }, error: null });
    await expect(savePassword(changeForm({ next: "/orders" }))).rejects.toThrow(new Error("redirect:/password?error=reauth_failed&next=%2Forders"));
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("preserves the local exit after a refused password (#1250)", async () => {
    auth.updateUser.mockResolvedValue({ error: { code: "same_password" } });
    await expect(savePassword(changeForm({ next: "/orders" }))).rejects.toThrow("redirect:/password?error=same_password&next=%2Forders");
  });

  it.each(["https://attacker.example", "//attacker.example", "/password"])("does not preserve unsafe or looping next %s", async (next) => {
    auth.updateUser.mockResolvedValue({ error: { code: "same_password" } });
    await expect(savePassword(changeForm({ next }))).rejects.toThrow("redirect:/password?error=same_password&next=%2F");
  });
});

describe("password sign-in failure (#1398)", () => {
  it.each([false, true])("returns useful state without redirecting or retaining the password (portal=%s)", async (portal) => {
    redirect.mockClear();
    auth.signInWithPassword.mockResolvedValue({ error: { code: "invalid_credentials", message: "Private provider detail" } });
    const form = new FormData();
    form.set("email", "qa+buyer@example.com");
    form.set("password", "never-put-password-in-url");
    if (portal) form.set("portal", "1");
    await expect(login({}, form)).resolves.toEqual({ email: "qa+buyer@example.com", error: "Incorrect email or password." });
    expect(redirect).not.toHaveBeenCalled();
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "qa+buyer@example.com", password: "never-put-password-in-url" });
  });

  // Status 0 is supabase-js's network failure; 500 is Auth answering without its database.
  it.each([0, 500, 503])("says the database is unavailable instead of blaming the credentials (status %s)", async (status) => {
    auth.signInWithPassword.mockResolvedValue({ error: { status, message: "Private provider detail" } });
    const form = new FormData();
    form.set("email", "qa+buyer@example.com");
    form.set("password", "correct-password");
    await expect(login({}, form)).resolves.toEqual({ email: "qa+buyer@example.com", error: "MGR cannot reach its database. Try again in a few minutes." });
  });
});

describe("staff sign-in return target (#1399)", () => {
  beforeEach(() => {
    auth.signInWithPassword.mockResolvedValue({ error: null });
    pendingInvitations.mockResolvedValue([]);
    memberships.staff = [{}];
    memberships.customer = [];
  });

  it.each([
    ["/settings/team?tab=invites", "/settings/team?tab=invites"],
    ["//evil.example", "/"],
    ["https://evil.example", "/"],
    ["/\\evil.example", "/"],
    ["/password", "/"],
    ["", "/"],
  ])("routes next=%s to %s", async (next, destination) => {
    const form = new FormData();
    form.set("email", "maria@example.com");
    form.set("password", "password");
    form.set("next", next);
    await expect(login({}, form)).rejects.toThrow(`redirect:${destination}`);
  });

  it("keeps pending invitations ahead of a return target", async () => {
    pendingInvitations.mockResolvedValue([{}]);
    const form = new FormData();
    form.set("next", "/settings/team");
    await expect(login({}, form)).rejects.toThrow("redirect:/invitations");
  });

  it("falls back to the account home for unsafe next", async () => {
    memberships.staff = [];
    memberships.customer = [{}];
    const form = new FormData();
    form.set("next", "//evil.example");
    await expect(login({}, form)).rejects.toThrow("redirect:/portal");
  });
});

describe("reset submission outcome (#1398)", () => {
  it.each([false, true])("confirms only a successful Auth request (portal=%s)", async (portal) => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    const form = new FormData();
    form.set("email", "buyer@example.com");
    if (portal) form.set("portal", "1");
    await expect(sendReset({}, form)).resolves.toEqual({ email: "buyer@example.com", sent: true });
    expect(auth.resetPasswordForEmail).toHaveBeenLastCalledWith("buyer@example.com", {
      redirectTo: `https://mgr.example/auth/confirm?next=${encodeURIComponent(portal ? "/password?portal=1" : "/password")}`,
    });
  });

  // Auth limits sending only for an email that has an account, so a different answer would reveal it.
  it.each([false, true])("answers a send limit like any other request and logs it without the email (#2864, portal=%s)", async (portal) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    auth.resetPasswordForEmail.mockResolvedValue({ error: { code: "over_email_send_rate_limit", status: 429 } });
    const form = new FormData();
    form.set("email", "buyer@example.com");
    if (portal) form.set("portal", "1");
    await expect(sendReset({}, form)).resolves.toEqual({ email: "buyer@example.com", sent: true });
    expect(log.mock.calls).toEqual([["reset_email_rate_limited"]]);
    log.mockRestore();
  });

  it("replaces a previous success with a safe failure when Auth refuses the request", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: { message: "Private provider detail" } });
    const form = new FormData();
    form.set("email", "buyer@example.com");
    await expect(sendReset({ sent: true }, form)).resolves.toEqual({
      email: "buyer@example.com", error: "The reset link could not be requested. Try again.",
    });
  });
});

describe("accepting an emailed invitation (#2697)", () => {
  beforeEach(() => vi.clearAllMocks());
  const press = async (audience: string) => {
    cookieStore.get.mockImplementation(((name: string) => name === "mgr-invite" ? { value: `${audience}:synthetic` } : undefined) as typeof cookieStore.get);
    try { return await openInvite(new FormData()); } finally { cookieStore.get.mockImplementation(() => undefined); }
  };

  it("ends a wrong-audience session locally when Auth cannot revoke it", async () => {
    auth.verifyOtp.mockResolvedValueOnce({ data: { user: { user_metadata: { mgr_invite_kind: "staff" } } }, error: null });
    auth.signOut.mockResolvedValueOnce({ error: { code: "unexpected_failure" } }).mockResolvedValueOnce({ error: null });
    await expect(press("customer")).rejects.toThrow(new Error("redirect:/invite-expired?audience=customer"));
    expect(auth.signOut.mock.calls).toEqual([[], [{ scope: "local" }]]);
    expect(cookieStore.delete).toHaveBeenCalledWith({ name: "mgr-invite", path: "/accept" });
  });

  it.each([0, 429, 500, 503])("keeps the invitation for another press when Auth cannot answer (status %s)", async status => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    auth.verifyOtp.mockResolvedValueOnce({ data: { user: null }, error: { status } });
    await expect(press("staff")).rejects.toThrow(new Error("redirect:/accept?error=1"));
    expect(cookieStore.delete).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic");
    log.mockRestore();
  });
});

describe("remembered brewery and customer choice (#2696)", () => {
  it.each([
    ["customer", switchCustomer, "customerId", "/portal"],
    ["brewery", switchBrewery, "breweryId", "/"],
  ])("keeps the chosen %s as long as the sign-in lasts", async (cookie, action, field, destination) => {
    memberships.customer = [{ customerId: "second" }];
    const form = new FormData();
    form.set(field, "second");
    await expect(action(form)).rejects.toThrow(new Error(`redirect:${destination}`));
    expect(cookieStore.set).toHaveBeenLastCalledWith(cookie, "second", { path: "/", sameSite: "lax", maxAge: 400 * 24 * 60 * 60 });
  });
});

describe("a form that fails on the server (#2765)", () => {
  it("marks the failure and keeps the original error for the log", async () => {
    const cause = new Error("Auth is down");
    auth.signInWithOtp.mockRejectedValueOnce(cause);
    const form = new FormData();
    form.set("email", "maria@example.com");
    form.set("signInMethod", "link");
    await expect(login({}, form)).rejects.toMatchObject({ digest: expect.stringMatching(/^action-/), cause });
  });

  it("marks a failed Accept invitation, by password or on Invitations", async () => {
    const cause = new Error("Auth is down");
    auth.getUser.mockRejectedValueOnce(cause);
    const password = new FormData();
    for (const [name, value] of Object.entries({ audience: "staff", name: "Maria", password: "new-password" })) password.set(name, value);
    await expect(acceptInvite(password)).rejects.toMatchObject({ digest: expect.stringMatching(/^action-/), cause });

    pendingInvitations.mockRejectedValueOnce(cause);
    await expect(acceptAccountInvitation(new FormData())).rejects.toMatchObject({ digest: expect.stringMatching(/^action-/), cause });
  });

  it("refuses an account the buyer has just lost with a marked failure, keeping their choice", async () => {
    cookieStore.set.mockClear();
    memberships.customer = [{ customerId: "first" }];
    const form = new FormData();
    form.set("customerId", "second");
    await expect(switchCustomer(form)).rejects.toMatchObject({ digest: expect.stringMatching(/^action-/), cause: { code: "permission_denied" } });
    expect(cookieStore.set).not.toHaveBeenCalled();
  });
});

describe("create brewery (#2696, #2765)", () => {
  async function submit() {
    const page = await CreateBreweryPage();
    const { action, requestId } = page.props.children.props;
    const form = new FormData();
    for (const [name, value] of Object.entries({ requestId, actorId: crypto.randomUUID(), name: "Alder Brewing" })) form.set(name, value);
    return action({}, form);
  }

  it("remembers the new brewery as long as the sign-in lasts", async () => {
    pendingInvitations.mockResolvedValueOnce("new-brewery" as unknown as unknown[]);
    await expect(submit()).rejects.toThrow(new Error("redirect:/"));
    expect(cookieStore.set).toHaveBeenLastCalledWith("brewery", "new-brewery", expect.objectContaining({ maxAge: 400 * 24 * 60 * 60, httpOnly: true }));
  });

  it("marks an unexpected failure", async () => {
    const cause = new Error("database is down");
    pendingInvitations.mockRejectedValueOnce(cause);
    await expect(submit()).rejects.toMatchObject({ digest: expect.stringMatching(/^action-/), cause });
  });
});

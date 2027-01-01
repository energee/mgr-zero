// app/(auth)/actions.ts — login, logout, password recovery and the brewery
// switch stay outside the membership-based command endpoint: they are the
// Supabase Auth platform boundary (screen records Sign in, Reset password,
// Set new password, Me). Login reuses the newly signed-in client for its one
// post-login identity and membership composition.
"use server";

import "@/lib/commands/all";
import { buildContext } from "@/lib/commands/context";
import { runCommand, CommandError } from "@/lib/commands/registry";
import { z } from "zod";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createRequestAuthContext, homePath } from "@/lib/auth/request-context";
import { acceptInviteErrorPath, inviteAudience, inviteExpiredPath, inviteHome, inviteLanding, signInDestination, type InviteAudience } from "@/lib/auth/invite";
import { forgetOpenedInvite, openedInvite, rememberUsedInvite, usedInviteHere } from "@/lib/auth/invite-cookie";
import { passwordReturnHref } from "@/lib/mgr/entry-view";
import { brewerySelectionWorkflow } from "@/lib/mgr/administration-workflow";
import { expiredResetPath, hasRecentRecovery, PASSWORD_SAVED_COOKIE, passwordChangeErrors, signInPath } from "@/lib/auth/password";
import { createServerClient, verifyCurrentPassword } from "@/lib/supabase/server";
import { readAppUrl } from "@/lib/env/server-parser";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";
import { stopMasquerade } from "@/lib/auth/masquerade";
import { formAction } from "@/lib/auth/action-failure";
import { SELECTION_COOKIE } from "@/lib/auth/selection-cookie";
import { integrationFailureCause } from "@/lib/integration-failure";

type LoginState = { email?: string; error?: string; sent?: boolean };

// Supabase reports network failures as status 0 and service failures as 5xx.
function authUnreachable(error: { status?: number }) {
  return error.status === 0 || (error.status ?? 0) >= 500;
}

export async function login(_previous: LoginState, form: FormData): Promise<LoginState> {
  return signIn(form);
}

const signIn = formAction(async (form: FormData): Promise<LoginState> => {
  if (await hasMasquerade()) redirect("/masquerade");
  if (form.get("signInMethod") === "link" && !form.has("portal")) return emailLogin(form);
  const email = String(form.get("email") ?? "");
  const failure = { email, error: "Incorrect email or password." };
  const db = await createServerClient();
  const { error } = await db.auth.signInWithPassword({
    email,
    password: String(form.get("password")),
  });
  if (error) {
    return authUnreachable(error) ? { email, error: "MGR cannot reach its database. Try again in a few minutes." } : failure;
  }
  const auth = createRequestAuthContext(() => Promise.resolve(db));
  const identity = await auth.getIdentity();
  if (!identity) return failure;
  const next = form.get("next");
  redirect(await signInDestination(auth, typeof next === "string" ? next : undefined));
});

/** Passwordless sign-in validates email even when browser validation is unavailable. */
async function emailLogin(form: FormData): Promise<LoginState> {
  const next = form.get("next");
  const destination = passwordReturnHref(typeof next === "string" ? next : undefined);
  const email = z.string().email().safeParse(form.get("email"));
  if (!email.success) return { error: "Enter a valid email address." };
  const db = await createServerClient();
  const origin = new URL(readAppUrl()).origin;
  const { error } = await db.auth.signInWithOtp({
    email: email.data,
    options: { shouldCreateUser: false, emailRedirectTo: `${origin}/auth/confirm?${new URLSearchParams({ next: destination })}` },
  });
  // Hide unknown addresses and rate limits. During a mail outage only a real
  // account may get a 5xx: #2794 accepts that distinction to explain the failure.
  if (error && authUnreachable(error)) return { email: email.data, error: "The sign-in link could not be sent. Try again in a few minutes." };
  return { email: email.data, sent: true };
}

/** `portal` is set by the portal's Me sheet: a buyer signs in again on the portal's page. */
export const logout = formAction(async (form: FormData) => {
  if (await hasMasquerade()) {
    try {
      await stopMasquerade();
    } catch (error) {
      // Cleanup clears the cookie even when revocation fails; still end the Auth session.
      console.error("masquerade_logout_cleanup_failed", integrationFailureCause(error, "masquerade_revoke"));
    }
  }
  const db = await createServerClient();
  const { error } = await db.auth.signOut();
  // A failed global sign-out keeps the session; local scope clears this browser before it asks Auth.
  if (error) await db.auth.signOut({ scope: "local" });
  redirect(signInPath(form.has("portal")));
});

/** Reset password / Portal forgot password: never confirms whether the email exists. */
export const sendReset = formAction(async (_previous: LoginState, form: FormData): Promise<LoginState> => {
  if (await hasMasquerade()) redirect("/masquerade");
  const email = String(form.get("email") ?? "");
  const db = await createServerClient();
  const origin = new URL(readAppUrl()).origin;
  const next = form.get("portal") ? "/password?portal=1" : "/password";
  const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/auth/confirm?${new URLSearchParams({ next })}` });
  // Auth limits sending only for an email that has an account, so saying so would reveal it.
  // The limit can also be the whole project's, which only an operator can fix: log it, never the email.
  if (error?.code === "over_email_send_rate_limit") console.error("reset_email_rate_limited");
  else if (error) return { email, error: "The reset link could not be requested. Try again." };
  return { email, sent: true };
});

/** Changing a password requires current credentials or an Auth-verified recovery grant. */
export const savePassword = formAction(async (form: FormData) => {
  if (await hasMasquerade()) redirect("/masquerade");
  const db = await createServerClient();
  const next = form.get("next");
  const returnQuery = typeof next === "string" ? `&${new URLSearchParams({ next: passwordReturnHref(next) })}` : "";
  const { data: { user }, error: identityError } = await db.auth.getUser();
  if (identityError || !user) redirect(expiredResetPath(String(next).startsWith("/portal")));
  const { data: verified, error: claimsError } = await db.auth.getClaims();
  const recovery = !claimsError && hasRecentRecovery(verified?.claims ?? null, user.id);
  const fields = {
    currentPassword: String(form.get("currentPassword") ?? ""),
    password: String(form.get("password") ?? ""),
    confirmPassword: String(form.get("confirmPassword") ?? ""),
  };
  const errors = passwordChangeErrors(fields, recovery);
  const invalid = Object.keys(errors)[0];
  if (invalid) redirect(`/password?error=${invalid}${returnQuery}`);
  if (!recovery) {
    // A password is checked against the account's email; without one there is nothing to check.
    if (!user.email) redirect(`/password?error=reauth_failed${returnQuery}`);
    // Use the server-verified account, never an email or recovery flag from the form.
    const reauthError = await verifyCurrentPassword(user.email, fields.currentPassword, user.id);
    if (reauthError) redirect(`/password?error=${reauthError === "invalid_credentials" ? "wrong_current" : "reauth_failed"}${returnQuery}`);
  }
  const { error } = await db.auth.updateUser({
    password: fields.password,
    ...(!recovery ? { current_password: fields.currentPassword } : {}),
  });
  if (error) redirect(`/password?error=${encodeURIComponent(error.code ?? "1")}${returnQuery}`);
  // Read while the session still exists: a buyer signs in again on the portal's page.
  const destination = await homePath(createRequestAuthContext(() => Promise.resolve(db)));
  const portal = destination === "/portal";
  // Only a real save opens Password saved: the page requires this cookie, so a crafted
  // `?saved=1` link cannot claim a password changed. Auth sign-out does not clear it.
  (await cookies()).set(PASSWORD_SAVED_COOKIE, "1", { path: "/password", maxAge: 600, httpOnly: true, sameSite: "lax" });
  const { error: revokeError } = await db.auth.signOut({ scope: "others" });
  // The password has already changed: never ask the user to resubmit it on a revocation failure.
  if (revokeError) redirect(`${savedPath(portal, "revoke_failed")}${returnQuery}`);
  if (recovery) {
    const { error: signOutError } = await db.auth.signOut({ scope: "local" });
    if (signOutError) redirect(`${savedPath(portal, "signout_failed")}${returnQuery}`);
    redirect(signInPath(portal));
  }
  redirect(destination);
});

/** Explicit recovery when password saved but session revocation failed. */
export const endPasswordSessions = formAction(async () => {
  if (await hasMasquerade()) redirect("/masquerade");
  const db = await createServerClient();
  const { data: { user }, error: identityError } = await db.auth.getUser();
  if (identityError || !user) redirect(savedPath(false, "revoke_failed"));
  const portal = (await homePath(createRequestAuthContext(() => Promise.resolve(db)))) === "/portal";
  const { error } = await db.auth.signOut({ scope: "global" });
  if (error) redirect(savedPath(portal, "revoke_failed"));
  redirect(signInPath(portal));
});

/** The Password saved outcome; `portal` only picks which sign-in page it links to. */
function savedPath(portal: boolean, error: string) {
  return `/password?saved=1${portal ? "&portal=1" : ""}&error=${error}`;
}

/** Where an invitation whose code no longer works leads. The person who used it in this browser
 *  goes back to Join, or home if they joined. */
async function usedInvitePath(db: Awaited<ReturnType<typeof createServerClient>>, audience: InviteAudience | null, digest: string) {
  const { data: { user } } = await db.auth.getUser();
  return audience && user && await usedInviteHere(user.id, digest) ? `/accept?audience=${audience}` : inviteExpiredPath(audience);
}

/** Accept invitation on the page the email opens. Only this press spends the emailed code: opening
 *  the link must not, because Auth counts a spent code as the person's first sign-in. */
export const openInvite = formAction(async (form: FormData) => {
  if (await hasMasquerade()) redirect("/masquerade");
  const invite = await openedInvite();
  const db = await createServerClient();
  // The code was used by an earlier press, or opened too long ago. The page's form still names it.
  if (!invite) redirect(await usedInvitePath(db, inviteAudience(form.get("audience")), String(form.get("code") ?? "")));
  const { audience, tokenHash, digest } = invite;
  const { data, error } = await db.auth.verifyOtp({ token_hash: tokenHash, type: "invite" });
  // Auth is unreachable, failing or busy: the code may still be good, so keep it for another press.
  if (error && (!error.status || error.status >= 500 || error.status === 429)) {
    console.error("invite_accept_unavailable", integrationFailureCause(error, "invite_accept"));
    redirect("/accept?error=1");
  }
  await forgetOpenedInvite();
  if (error) redirect(await usedInvitePath(db, audience, digest));
  if (data.user?.user_metadata?.mgr_invite_kind === audience) {
    await rememberUsedInvite(data.user.id, digest);
    redirect(`/accept?audience=${audience}`);
  }
  const { error: signOutError } = await db.auth.signOut();
  // A failed global sign-out keeps the session; local scope clears this browser before it asks Auth.
  if (signOutError) await db.auth.signOut({ scope: "local" });
  redirect(inviteExpiredPath(audience));
});

export const acceptInvite = formAction(async (form: FormData) => {
  if (await hasMasquerade()) redirect("/masquerade");
  const audience = inviteAudience(form.get("audience"));
  const name = String(form.get("name") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!audience || !name || password.length < 8) redirect(acceptInviteErrorPath(audience, name));

  const db = await createServerClient();
  const auth = createRequestAuthContext(() => Promise.resolve(db));
  const { data } = await db.auth.getUser();
  if (data.user?.user_metadata?.mgr_invite_kind !== audience || data.user.user_metadata.mgr_invite_accepted || !(await inviteLanding(auth, audience))) {
    // The page tells a joined person from an invitation that no longer works.
    redirect(`/accept?audience=${audience}`);
  }
  // full_name is the key every staff label reads (private.staff_identity_label).
  const { error } = await db.auth.updateUser({ password, data: { full_name: name, mgr_invite_accepted: true } });
  if (error) redirect(`/accept?audience=${audience}&error=1`);
  redirect(inviteHome(audience));
});

/** Me: operate as another of the caller's breweries. lib/brewery.ts reads the cookie. */
export async function switchBrewery(form: FormData) {
  (await cookies()).set("brewery", String(form.get("breweryId")), SELECTION_COOKIE);
  redirect("/");
}

/** The invitation id is also the stable acceptance request id across reloads. */
export const acceptAccountInvitation = formAction(async (form: FormData) => {
  const inviteId = String(form.get("inviteId") ?? "");
  type Accepted = { breweryId: string; kind: string; customerId: string | null };
  let result: Accepted;
  try {
    result = await runCommand("accept_account_invitation", { inviteId }, await buildContext(), {
      requestId: inviteId, correlationId: crypto.randomUUID(),
    }) as Accepted;
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    redirect("/invitations?error=1");
  }
  const jar = await cookies();
  if (result.kind === "staff") jar.set("brewery", result.breweryId, SELECTION_COOKIE);
  if (result.customerId) jar.set("customer", result.customerId, SELECTION_COOKIE);
  redirect(result.kind === "staff" ? "/" : "/portal");
});

/** Records the person's decision and sends them back to the agent. A failed decision
 *  reloads the consent page, which shows the request's true state. */
async function decideAgent(form: FormData, decide: "approveAuthorization" | "denyAuthorization") {
  if (await hasMasquerade()) redirect("/masquerade");
  const authorizationId = String(form.get("authorizationId") ?? "");
  const consent = `/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`;
  if (decide === "approveAuthorization") {
    const breweries = await runCommand("list_my_agent_breweries", {}, await buildContext()) as { agentsEnabled: boolean }[];
    if (brewerySelectionWorkflow(breweries).state !== "brewery_selection_required") redirect(consent);
  }
  const db = await createServerClient();
  const { data, error } = await db.auth.oauth[decide](authorizationId, { skipBrowserRedirect: true });
  redirect(error ? consent : data.redirect_url);
}

export const approveAgent = formAction(async (form: FormData) => {
  await decideAgent(form, "approveAuthorization");
});

export const denyAgent = formAction(async (form: FormData) => {
  await decideAgent(form, "denyAuthorization");
});

export const revokeAgent = formAction(async (form: FormData) => {
  if (await hasMasquerade()) redirect("/masquerade");
  const db = await createServerClient();
  const { error } = await db.auth.oauth.revokeGrant({ clientId: String(form.get("clientId") ?? "") });
  redirect(error ? "/settings/agents?error=1" : "/settings/agents");
});

export const switchCustomer = formAction(async (form: FormData) => {
  const customerId = String(form.get("customerId") ?? "");
  const auth = createRequestAuthContext();
  if (!(await auth.getCustomerMemberships()).some(m => m.customerId === customerId)) {
    throw new CommandError("permission denied", 403, "permission_denied");
  }
  (await cookies()).set("customer", customerId, SELECTION_COOKIE);
  redirect("/portal");
});

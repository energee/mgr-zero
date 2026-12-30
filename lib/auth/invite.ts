import "@/lib/commands/all";
import type { SupabaseClient } from "@supabase/supabase-js";
import { homePath, type RequestAuthContext } from "@/lib/auth/request-context";
import { runCommand } from "@/lib/commands/registry";
import type { Database } from "@/lib/supabase/database";
import { passwordReturnHref } from "@/lib/mgr/entry-view";

export type InviteAudience = "staff" | "customer";

export function inviteAudience(value: unknown): InviteAudience | null {
  return value === "staff" || value === "customer" ? value : null;
}

export function safeNextUrl(requestUrl: string, wanted: string | null) {
  const fallback = new URL("/password", requestUrl).href;
  if (!wanted) return fallback;
  const request = new URL(requestUrl);
  try {
    const destination = new URL(wanted, request.origin);
    return destination.origin === request.origin ? destination.href : fallback;
  } catch {
    return fallback;
  }
}

/** Where an accepted invitation lands. */
export function inviteHome(audience: InviteAudience) {
  return audience === "staff" ? "/" : "/portal";
}

/** The audience only picks which sign-in pages Invite expired links to. */
export function inviteExpiredPath(audience: InviteAudience | null) {
  return audience ? `/invite-expired?audience=${audience}` : "/invite-expired";
}

export function acceptInviteErrorPath(audience: InviteAudience | null, name: string) {
  if (!audience) return inviteExpiredPath(null);
  const query = new URLSearchParams({ audience, error: "1" });
  if (name) query.set("name", name);
  return `/accept?${query}`;
}

export async function inviteLanding(auth: RequestAuthContext, audience: InviteAudience) {
  const identity = await auth.getIdentity();
  if (!identity) return null;

  if (audience === "staff") {
    const [membership] = await auth.getStaffMemberships();
    return membership && { audience, name: membership.breweryName, roles: membership.roles, email: identity.email };
  }

  const [membership] = await auth.getCustomerMemberships();
  return membership && { audience, name: membership.breweryName, roles: ["customer"], email: identity.email };
}

/** Sign-in landings send an account with consent invitations waiting to /invitations first. */
export async function hasPendingInvitations(db: SupabaseClient<Database>, userId: string) {
  const pending = await runCommand("list_my_invitations", {}, { db, userId, breweryId: null, roles: [] }) as unknown[];
  return pending.length > 0;
}

/** Password entry and already-authenticated sign-in pages share consent-first routing. */
export async function signInDestination(auth: RequestAuthContext, next?: string): Promise<string> {
  const identity = await auth.getIdentity();
  if (!identity) return homePath(auth);
  const db = await auth.getSupabaseClient();
  const [pending, home] = await Promise.all([
    hasPendingInvitations(db, identity.userId),
    homePath(auth),
  ]);
  return pending ? "/invitations" : passwordReturnHref(next, home);
}

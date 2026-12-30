// lib/auth/invite-cookie.ts — carries an emailed invitation's one-time code from its link to the
// Accept invitation button. Whoever holds the code can accept the invitation, so it stays out of
// the page and its address: page-speed telemetry and server logs record addresses.
import { cookies } from "next/headers";
import { inviteAudience, type InviteAudience } from "@/lib/auth/invite";

const NAME = "mgr-invite";
const OPTIONS = { path: "/accept", sameSite: "lax", httpOnly: true, secure: process.env.NODE_ENV === "production" } as const;

/** The cookie /auth/confirm sets. A newer link replaces an older one. After an hour the
 *  person opens the email again; the code itself lasts a day. */
export function inviteCookie(audience: InviteAudience, tokenHash: string) {
  return { name: NAME, value: `${audience}:${tokenHash}`, maxAge: 60 * 60, ...OPTIONS };
}

/** The invitation this browser opened from an email and has not used, or null. */
export async function openedInvite() {
  const [kind, tokenHash] = ((await cookies()).get(NAME)?.value ?? "").split(":");
  const audience = inviteAudience(kind);
  return audience && tokenHash ? { audience, tokenHash } : null;
}

export async function forgetOpenedInvite() {
  (await cookies()).delete({ name: NAME, path: OPTIONS.path });
}

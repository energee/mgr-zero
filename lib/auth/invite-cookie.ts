// lib/auth/invite-cookie.ts — carries an emailed invitation's one-time code from its link to the
// Accept invitation button. Whoever holds the code can accept the invitation, so it stays out of
// the page and its address: page-speed telemetry and server logs record addresses.
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { inviteAudience, type InviteAudience } from "@/lib/auth/invite";

const NAME = "mgr-invite";
const USED_NAME = "mgr-invite-used";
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

/** Names one person's use of one code without holding the code. */
const usedMark = (userId: string, tokenHash: string) => createHash("sha256").update(`${userId}:${tokenHash}`).digest("hex");

/** Remember that this person used this code here. It lasts 400 days, as the sign-in cookie does. */
export async function rememberUsedInvite(userId: string, tokenHash: string) {
  (await cookies()).set(USED_NAME, usedMark(userId, tokenHash), { ...OPTIONS, maxAge: 400 * 24 * 60 * 60 });
}

/** Auth refuses a used code and a dead one alike. True only for a code this person used in this browser. */
export async function usedInviteHere(userId: string, tokenHash: string) {
  return (await cookies()).get(USED_NAME)?.value === usedMark(userId, tokenHash);
}

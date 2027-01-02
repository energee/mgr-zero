import type { Database } from "@/lib/supabase/database";
// app/(auth)/auth/confirm/route.ts — where a Supabase Auth email link lands
// (password reset and Email me a link). Exchanges the one-time code for a session
// cookie, then continues to `next`. A link that is used, timed out or was asked for
// by another browser goes where a new one of its kind is sent: a reset link to
// /reset (the buyer's page with `portal=1`), a sign-in link to /login with its `next`.
// An invitation's code is only passed on to /accept in a cookie, never used here.
import { type NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { countPendingInvitations, inviteAudience, inviteExpiredPath, safeNextUrl } from "@/lib/auth/invite";
import { inviteCookie } from "@/lib/auth/invite-cookie";
import { expiredResetPath } from "@/lib/auth/password";
import { publicEnv } from "@/lib/env/public";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";

function authClient(req: NextRequest) {
  type Cookie = { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] };
  const requestCookies = new Map(req.cookies.getAll().map(({ name, value }) => [name, { name, value, options: {} } as Cookie]));
  const pending = new Map<string, Cookie>();
  const db = createServerClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
    cookies: {
      getAll: () => [...requestCookies.values()],
      setAll: (cookies) => { cookies.forEach((cookie) => { requestCookies.set(cookie.name, cookie); pending.set(cookie.name, cookie); }); },
    },
  });
  const redirect = (path: string) => {
    const response = NextResponse.redirect(new URL(path, req.url));
    pending.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
    return response;
  };
  return { db, redirect };
}

export async function GET(req: NextRequest) {
  // Never replace the operator's Auth session while acting as someone else.
  if (await hasMasquerade()) return NextResponse.redirect(new URL("/masquerade", req.url), 303);
  const code = req.nextUrl.searchParams.get("code");
  const tokenHash = req.nextUrl.searchParams.get("token_hash");
  const type = req.nextUrl.searchParams.get("type");
  const audience = inviteAudience(req.nextUrl.searchParams.get("audience"));
  // Same-origin paths only: "//host" would be a protocol-relative open redirect.
  const next = safeNextUrl(req.url, req.nextUrl.searchParams.get("next"));
  if (tokenHash || type === "invite") {
    if (!tokenHash || type !== "invite" || !audience) return NextResponse.redirect(new URL(inviteExpiredPath(audience), req.url));
    // Mail scanners request every link, and Next answers HEAD by running GET. The code
    // is spent only when the person presses Accept invitation (openInvite).
    const response = NextResponse.redirect(new URL("/accept", req.url));
    response.cookies.set(inviteCookie(audience, tokenHash));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  const wanted = new URL(next);
  // Only a reset link asks for /password; emailLogin never does (passwordReturnHref).
  const expired = wanted.pathname === "/password"
    ? expiredResetPath(wanted.searchParams.get("portal") === "1")
    : `/login?${new URLSearchParams({ error: "link", next: `${wanted.pathname}${wanted.search}` })}`;
  if (code) {
    const { db, redirect } = authClient(req);
    const { data, error } = await db.auth.exchangeCodeForSession(code);
    if (!error) {
      // Recovery must reach the password form before any invitation consent.
      if (wanted.pathname !== "/password" && await countPendingInvitations(db, data.user.id) > 0) return redirect("/invitations");
      return redirect(next);
    }
    return redirect(expired);
  }
  return NextResponse.redirect(new URL(expired, req.url));
}

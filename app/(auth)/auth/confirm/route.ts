import type { Database } from "@/lib/supabase/database";
// app/(auth)/auth/confirm/route.ts — where a Supabase Auth email link lands
// (password recovery today). Exchanges the one-time code for a session cookie,
// then continues to `next` (Set new password); a used or timed-out code lands
// on Expired reset copy at /reset instead of opening the password form.
import { type NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { hasPendingInvitations, inviteAudience, safeNextUrl } from "@/lib/auth/invite";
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
    if (!tokenHash || type !== "invite" || !audience) return NextResponse.redirect(new URL("/invite-expired", req.url));
    const { db, redirect } = authClient(req);
    const { data, error } = await db.auth.verifyOtp({ token_hash: tokenHash, type: "invite" });
    const kind: unknown = data.user?.user_metadata?.mgr_invite_kind;
    if (!error && kind === audience) return redirect(`/accept?audience=${audience}`);
    if (!error) {
      const { error: signOutError } = await db.auth.signOut();
      // A failed global sign-out keeps the session; local scope clears this browser before it asks Auth.
      if (signOutError) await db.auth.signOut({ scope: "local" });
    }
    return redirect("/invite-expired");
  }
  if (code) {
    const { db, redirect } = authClient(req);
    const { data, error } = await db.auth.exchangeCodeForSession(code);
    if (!error) {
      // Recovery must reach the password form before any invitation consent.
      if (new URL(next).pathname !== "/password" && await hasPendingInvitations(db, data.user.id)) return redirect("/invitations");
      return redirect(next);
    }
    return redirect("/reset?expired=1");
  }
  return NextResponse.redirect(new URL("/reset?expired=1", req.url));
}

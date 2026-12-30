import { integrationFailureCause } from "@/lib/integration-failure";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getActiveBrewery } from "@/lib/brewery";
import { completeSquareOAuth, squareConfig, SquareClient } from "@/lib/pos";
import { createServerClient } from "@/lib/supabase/server";
import { claimSquareOAuth, completeSquareOAuthStore, failSquareOAuth } from "@/lib/supabase/integration-tokens";

export async function GET(request: Request) {
  if (await hasMasquerade()) {
    return new Response("Exit Switch user before connecting an integration.", { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const destination = new URL("/settings/pos", request.url);
  let stage = "oauth_config";
  try {
    const config = squareConfig();
    stage = "oauth_session";
    const db = await createServerClient();
    const { data } = await db.auth.getClaims();
    const actorId = data?.claims.sub;
    const picked = (await cookies()).get("brewery")?.value;
    const activeBrewery = await getActiveBrewery();
    if (picked && picked !== activeBrewery.id) {
      // The cookie lasts 400 days and names a brewery this person is not in: clear it, so the next attempt works.
      (await cookies()).delete("brewery");
      throw new Error("oauth state invalid");
    }
    if (typeof actorId !== "string" || !activeBrewery.roles.includes("admin")) throw new Error("oauth state invalid");
    stage = "oauth_complete";
    await completeSquareOAuth({
      request, actorId, selectedBreweryId: activeBrewery.id, redirectUri: config.redirectUri,
      client: new SquareClient(config),
      store: { claim: claimSquareOAuth, complete: completeSquareOAuthStore, fail: failSquareOAuth },
    });
    destination.searchParams.set("connected", "1");
  } catch (error) {
    console.error("square_oauth_callback_failed", integrationFailureCause(error, stage));
    destination.searchParams.set("error", "oauth");
  }
  return NextResponse.redirect(destination, 303);
}

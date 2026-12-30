import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import { completeQboOAuth, qboConfig, QboOAuthClient } from "@/lib/qbo";
import { claimQboOAuth, completeQboOAuthStore, failQboOAuth, holdQboOAuthTokens, qboOAuthExchangeState, qboRealmInUse } from "@/lib/supabase/integration-tokens";
import { getActiveBrewery } from "@/lib/brewery";
import { integrationFailureCause } from "@/lib/integration-failure";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";

export async function GET(request: Request) {
  if (await hasMasquerade()) {
    return new Response("Exit Switch user before connecting an integration.", { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const destination = new URL("/settings/accounting", request.url);
  let stage = "oauth_config";
  try {
    const config = qboConfig();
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
    // QuickBooks can deliver a second callback for one consent. Its claim
    // fails because the first one claimed the state; if the first is still
    // exchanging or already completed, the replay is not a failure (#1034).
    const claim = async (stateHash: string, actor: string, breweryId: string, redirectUri: string) => {
      stage = "oauth_claim";
      const claimed = await claimQboOAuth(stateHash, actor, breweryId, redirectUri);
      if (claimed) {
        stage = "oauth_complete";
        return claimed;
      }
      const first = await qboOAuthExchangeState(stateHash, actor, breweryId);
      if (first === "completed" || first === "exchanging") throw new DuplicateCallback(first);
      return null;
    };
    stage = "oauth_complete";
    try {
      await completeQboOAuth({
        request, actorId, selectedBreweryId: activeBrewery.id, redirectUri: config.redirectUri,
        client: new QboOAuthClient(config),
        store: { claim, hold: holdQboOAuthTokens, complete: completeQboOAuthStore, fail: failQboOAuth, realmInUse: qboRealmInUse },
      });
    } catch (error) {
      if (!(error instanceof DuplicateCallback)) throw error;
      // The first callback is still exchanging: return with no flag, so
      // Accounting shows only its stored connection status (#1034).
      if (error.firstState === "exchanging") return NextResponse.redirect(destination, 303);
    }
    destination.searchParams.set("connected", "1");
  } catch (error) {
    console.error("qbo_oauth_callback_failed", integrationFailureCause(error, stage));
    destination.searchParams.set("error", "oauth");
  }
  return NextResponse.redirect(destination, 303);
}

class DuplicateCallback extends Error {
  constructor(readonly firstState: "completed" | "exchanging") { super("duplicate QuickBooks OAuth callback"); }
}

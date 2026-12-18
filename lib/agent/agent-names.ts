// lib/agent/agent-names.ts — the agents connected to a person's account, from their
// OAuth grants, and the names they go by. A proposal stores only the client id. A
// revoked grant is no longer listed, so its waiting proposals read "Your agent" and
// can still be decided.
import type { OAuthGrant } from "@supabase/supabase-js";
import { createServerClient } from "@/lib/supabase/server";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";

/** The person's OAuth grants, omitted during masquerade; null when the OAuth server is off. */
export async function agentGrants(): Promise<OAuthGrant[] | null> {
  // Auth still belongs to the operator; target proposals must never use their grants.
  if (await hasMasquerade()) return [];
  const db = await createServerClient();
  const { data, error } = await db.auth.oauth.listGrants();
  // Auth answers 404 feature_disabled while the OAuth server is off. Then no agent can
  // connect and no grant can be listed or revoked, so the pages say agent access is not
  // available rather than showing an empty list. Every other error still throws.
  if (error?.code === "feature_disabled") return null;
  if (error) throw error;
  return data;
}

/** Each client id's agent name; "Your agent" for one with no grant, or for every one when grants are null. */
export function agentNames(grants: OAuthGrant[] | null): (clientId: string) => string {
  const names = new Map((grants ?? []).map(grant => [grant.client.id, grant.client.name]));
  return clientId => names.get(clientId) || "Your agent";
}

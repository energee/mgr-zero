import "server-only";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { MASQUERADE_COOKIE, OPERATOR_EMAIL, masqueradeProof } from "@/lib/auth/masquerade-cookie";
import { SELECTION_COOKIE } from "@/lib/auth/selection-cookie";
import { unwrap } from "@/lib/commands/registry";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

type Membership = {
  userId: string;
  breweryId: string | null;
  customerId: string | null;
};

type MasqueradeUser = Membership & {
  email: string;
  name: string | null;
  breweryName: string | null;
  customerName: string | null;
  roles: string[];
};

export async function searchMasqueradeUsers(query: string): Promise<MasqueradeUser[]> {
  const db = await createServerClient();
  const { data: rows, error } = await db.rpc("search_masquerade_users", { p_query: query });
  if (error) throw error;
  return rows.map(row => ({
    userId: row.user_id, email: row.email, name: row.name, roles: row.roles,
    breweryId: row.brewery_id, breweryName: row.brewery_name,
    customerId: row.customer_id, customerName: row.customer_name,
  }));
}

export async function beginMasquerade({ userId, breweryId, customerId }: Membership): Promise<boolean> {
  const jar = await cookies();
  if (jar.get(MASQUERADE_COOKIE) || !isUuid(userId) || (breweryId && !isUuid(breweryId)) || (customerId && !isUuid(customerId))) return false;
  const db = await createServerClient();
  const { data, error } = await db.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims || claims.client_id || claims.email?.toLowerCase() !== OPERATOR_EMAIL
    || claims.app_metadata?.superadmin !== true || !isUuid(claims.session_id)) return false;

  const nonce = randomUUID();
  const started = await unwrap(createAdminClient().rpc("start_masquerade", {
    p_actor: claims.sub, p_session: claims.session_id, p_target: userId,
    p_brewery: breweryId, p_customer: customerId, p_proof: masqueradeProof(nonce),
  }));
  if (!started) return false;

  // Keep a marker until explicit exit, even after the database deadline. An
  // expired page must never fall through to an operation as the operator.
  const options = { path: "/", sameSite: "lax", httpOnly: true, secure: process.env.NODE_ENV === "production" } as const;
  jar.set(MASQUERADE_COOKIE, nonce, options);
  for (const key of ["brewery", "customer"]) {
    const previous = jar.get(key)?.value;
    if (isUuid(previous)) jar.set(`mgr-original-${key}`, previous, options);
    jar.delete(key);
  }
  if (customerId) jar.set("customer", customerId, { path: "/", sameSite: "lax" });
  else if (breweryId) jar.set("brewery", breweryId, { path: "/", sameSite: "lax" });
  return true;
}

export async function stopMasquerade(): Promise<void> {
  const jar = await cookies();
  const marker = jar.get(MASQUERADE_COOKIE);
  if (!marker) return;
  try {
    const db = await createServerClient();
    const { data } = await db.auth.getClaims();
    if (data) await unwrap(db.rpc("end_masquerade", { p_proof: masqueradeProof(marker.value) }));
  } finally {
    jar.delete(MASQUERADE_COOKIE);
    for (const key of ["brewery", "customer"]) {
      const previous = jar.get(`mgr-original-${key}`)?.value;
      jar.delete(`mgr-original-${key}`);
      if (isUuid(previous)) jar.set(key, previous, SELECTION_COOKIE);
      else jar.delete(key);
    }
  }
}

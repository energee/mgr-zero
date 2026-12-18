import "server-only";
import { createHmac } from "node:crypto";
import { cookies } from "next/headers";
import { getServerEnv } from "@/lib/env/server";

export const MASQUERADE_COOKIE = "mgr-masquerade";
export const OPERATOR_EMAIL = "ted@lolev.beer";

export async function hasMasquerade(): Promise<boolean> {
  return (await cookies()).get(MASQUERADE_COOKIE) !== undefined;
}

// The browser holds a nonce, not the capability accepted by PostgREST.
export function masqueradeProof(nonce: string): string {
  return createHmac("sha256", getServerEnv().supabaseSecretKey).update(`mgr-masquerade:${nonce}`).digest("hex");
}

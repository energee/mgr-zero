import type { Database } from "@/lib/supabase/database";
import { pickedCustomerId } from "@/lib/portal";
// lib/commands/context.ts — resolves a command caller's verified identity and brewery membership.
import { cache } from "react";
import { createClient, isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";
import {
  createRequestAuthContext,
  getRequestAuthContext,
  staffRolesAt,
  type RequestAuthContext,
} from "@/lib/auth/request-context";
import { isUuid } from "@/lib/uuid";
import { publicEnv } from "@/lib/env/public";
import { CommandError, unwrap } from "./registry";
import type { Ctx, PreTenantCtx, OperationCtx } from "./registry";
import type { CommandContextExpectation } from "./registry";


const notMember = () => new CommandError("not a member of this brewery", 403, "not_member");
const unauthenticated = () => new CommandError("unauthenticated", 401, "unauthenticated");

// Exported for tests; production callers go through bearerCaller.
// Both membership reads go through unwrap so a database failure is a 500
// db_error rather than being mistaken for "not a member" (403). Both the bearer
// and cookie contexts reject a malformed breweryId up front (Postgres would
// raise 22P02 → db_error), so it reads as not_member, the contract
// tests/api-command.test.ts and tests/route-context-reads.test.ts pin.
export async function ctxForBearer(db: SupabaseClient<Database>, userId: string, breweryId: string, customerId?: string): Promise<Ctx> {
  if (!isUuid(breweryId)) throw notMember();
  const roles = customerId ? null : await staffRolesAt(db, userId, breweryId);
  if (roles) return { db, userId, breweryId, roles };

  let customerQuery = db
    .from("portal_customers")
    .select("id")
    .eq("brewery_id", breweryId)
    .limit(1);
  if (customerId) customerQuery = customerQuery.eq("id", customerId);
  const customer = await unwrap(customerQuery);
  if (customer?.[0]?.id) {
    return { db, userId, breweryId, roles: ["customer"], customerId: customer[0].id };
  }

  throw notMember();
}

const contextChanged = () => new CommandError("Signed-in account or active workspace changed. Return to the original context to retry this unchanged action.", 409, "context_changed");

function assertExpectedContext(ctx: OperationCtx, expected?: CommandContextExpectation) {
  if (!expected) return;
  if (expected.actorId !== ctx.userId
    || expected.breweryId !== (ctx.breweryId ?? undefined)
    || expected.customerId !== (ctx.breweryId !== null && ctx.roles.includes("customer") ? ctx.customerId : undefined)) throw contextChanged();
}

function scopeHeaders(ctx: OperationCtx): Record<string, string> {
  return {
    "x-mgr-actor-id": ctx.userId,
    ...(ctx.breweryId ? { "x-mgr-brewery-id": ctx.breweryId } : {}),
    ...(ctx.breweryId !== null && ctx.roles.includes("customer") && ctx.customerId ? { "x-mgr-customer-id": ctx.customerId } : {}),
  };
}

async function buildCookieContext(breweryId: string | undefined, request: RequestAuthContext, expected?: CommandContextExpectation, customerId?: string): Promise<OperationCtx> {
  const identity = await request.getIdentity();
  if (!identity) throw unauthenticated();

  const discoveryDb = await request.getSupabaseClient();
  if (breweryId === undefined) {
    const discovered = { db: discoveryDb, userId: identity.userId, breweryId: null, roles: [], masquerade: identity.masquerade } satisfies PreTenantCtx;
    assertExpectedContext(discovered, expected);
    return { ...discovered, db: await request.getScopedSupabaseClient(scopeHeaders(discovered)) };
  }
  if (!isUuid(breweryId)) throw notMember();
  const roles = customerId ? null : await request.getStaffRoles(breweryId);
  if (roles) {
    const discovered = { db: discoveryDb, userId: identity.userId, breweryId, roles, masquerade: identity.masquerade } satisfies Ctx;
    assertExpectedContext(discovered, expected);
    return { ...discovered, db: await request.getScopedSupabaseClient(scopeHeaders(discovered)) };
  }

  const customer = await request.getCustomerMembership(breweryId, customerId);
  if (customer) {
    const discovered = {
      db: discoveryDb,
      userId: identity.userId,
      breweryId,
      roles: ["customer"],
      customerId: customer.customerId,
      masquerade: identity.masquerade,
    } satisfies Ctx;
    assertExpectedContext(discovered, expected);
    return { ...discovered, db: await request.getScopedSupabaseClient(scopeHeaders(discovered)) };
  }

  throw notMember();
}

// Server Components share React's request cache through the RSC composition.
function cookieContext(breweryId: string, customerId?: string): Promise<Ctx>;
function cookieContext(breweryId?: undefined): Promise<PreTenantCtx>;
function cookieContext(breweryId?: string, customerId?: string): Promise<OperationCtx> {
  return buildCookieContext(breweryId, getRequestAuthContext(), undefined, customerId);
}
export const buildContext = cache(cookieContext);

/** A caller whose session or token is verified, before their membership is
 *  read. `db` acts as them with no brewery scope. `context` reads the
 *  membership and returns the scoped command context. /api/command checks the
 *  rate limit on `db` while `context` runs (docs/plans/hosted-latency.md). */
type Caller = { db: SupabaseClient<Database>; context: () => Promise<OperationCtx> };

/** The customer account a buyer's request acts as: the one they last picked, so a
 *  stale tab expecting another account fails assertExpectedContext. A picked
 *  account that is not theirs is ignored, as portal pages ignore it. */
async function buyerCustomerId(request: RequestAuthContext, expectedId: string): Promise<string> {
  const picked = await pickedCustomerId();
  const memberships = await request.getCustomerMemberships();
  return memberships.find(m => m.customerId === picked)?.customerId ?? expectedId;
}

/** The signed-in caller of a route handler, from the session cookie.
 *  Route handlers have no React Server Component cache, so compose explicitly. */
export async function routeCaller(breweryId?: string, expected?: CommandContextExpectation): Promise<Caller> {
  const request = createRequestAuthContext(undefined, "api");
  // buildCookieContext checks this again for pages. It is checked here so a
  // request with no session never reaches the rate limit.
  if (!(await request.getIdentity())) throw unauthenticated();
  return {
    db: await request.getSupabaseClient(),
    async context() {
      // Read here, not above, so the membership read runs alongside the rate limit.
      const customerId = expected?.customerId ? await buyerCustomerId(request, expected.customerId) : undefined;
      return buildCookieContext(breweryId, request, expected, customerId);
    },
  };
}

/** The command context of a route handler's signed-in caller. */
export async function buildRouteContext(breweryId?: string, expected?: CommandContextExpectation): Promise<OperationCtx> {
  return (await routeCaller(breweryId, expected)).context();
}

/** Who a bearer token belongs to, checked once. `db` acts as them with no brewery scope. */
export type BearerIdentity = { accessToken: string; userId: string; db: SupabaseClient<Database>; agent?: Ctx["agent"] };

/** Checks a bearer token. Its client is intentionally explicit rather than sharing
 *  cookie-scoped request state. A check that could not run is never
 *  `unauthenticated`, which tells a client to sign in again. */
export async function verifyBearer(accessToken: string): Promise<BearerIdentity> {
  if (!accessToken) throw unauthenticated();

  const verifier = createClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await verifier.auth.getClaims(accessToken);
  if (error && (isAuthRetryableFetchError(error) || error.status === 429 || (error.status ?? 0) >= 500)) {
    throw new CommandError("Sign-in could not be checked. Try again shortly.", 503, "auth_unavailable");
  }
  const userId = data?.claims.sub;
  if (error || typeof userId !== "string") throw unauthenticated();

  const db = createClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    accessToken: async () => accessToken,
  });
  // getClaims only checks the signature, which outlives a revoked grant, so an
  // agent token with no live session is a 401: the client must connect again.
  const clientId: unknown = data?.claims.client_id;
  const agent = typeof clientId === "string" ? { clientId } : undefined;
  if (agent && !(await unwrap(db.rpc("agent_session_is_live")))) throw unauthenticated();
  return { accessToken, userId, db, agent };
}

/** The command context of a checked token's owner at one brewery, or at none. */
export async function bearerContext({ accessToken, userId, db: discoveryDb, agent }: BearerIdentity, breweryId: string | undefined, expected?: CommandContextExpectation): Promise<OperationCtx> {
  const discovered = breweryId === undefined
    ? ({ db: discoveryDb, userId, breweryId: null, roles: [] } satisfies PreTenantCtx)
    : await ctxForBearer(discoveryDb, userId, breweryId, expected?.customerId);
  assertExpectedContext(discovered, expected);
  const db = createClient<Database>(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    accessToken: async () => accessToken,
    global: { headers: scopeHeaders(discovered) },
  });
  return { ...discovered, db, agent };
}

/** The caller of an API request, from its bearer token. */
export async function bearerCaller(breweryId: string | undefined, accessToken: string, expected?: CommandContextExpectation): Promise<Caller> {
  const identity = await verifyBearer(accessToken);
  return { db: identity.db, context: () => bearerContext(identity, breweryId, expected) };
}

/** The command context of a bearer token's caller. */
export async function buildContextFromBearer(breweryId: string | undefined, accessToken: string, expected?: CommandContextExpectation): Promise<OperationCtx> {
  return (await bearerCaller(breweryId, accessToken, expected)).context();
}

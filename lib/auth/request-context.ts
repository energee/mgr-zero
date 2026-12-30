import type { Database } from "@/lib/supabase/database";
// lib/auth/request-context.ts — request-scoped Supabase identity and membership lookups shared by layouts and commands.
import { masqueradeEnded, unwrap, type StaffRole } from "@/lib/commands/registry";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { MASQUERADE_COOKIE, OPERATOR_EMAIL, masqueradeProof } from "@/lib/auth/masquerade-cookie";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@/lib/supabase/server";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { membershipWorkflow } from "@/lib/mgr/administration-workflow";

export interface RequestIdentity {
  userId: string;
  /** From the session claims; the Me sheet prints it. */
  email: string | null;
  /** Platform-wide MGR operator, set only through auth app_metadata (service role); gates Ask MGR. */
  superadmin: boolean;
  canMasquerade?: boolean;
  masquerade?: { operatorId: string; expiresAt: string };
}

export interface StaffMembership {
  breweryId: string;
  breweryName: string;
  roles: StaffRole[];
  /** breweries.timezone (IANA): every timestamp on a staff page prints in it (#442). */
  timeZone: string;
  gravityUnit: GravityUnit;
  myGravityUnit: GravityUnit | null;
}

export interface CustomerMembership {
  breweryId: string;
  breweryName: string;
  customerId: string;
  customerName: string;
  /** breweries.timezone (IANA), from portal_brewery: a portal timestamp prints its day in it. */
  timeZone: string;
  /** breweries.customer_phone, from portal_brewery: the number a buyer calls; null when the brewery set none. */
  breweryPhone: string | null;
}

type StaffMembershipRow = {
  brewery_id: string;
  roles: StaffMembership["roles"];
  gravity_unit: GravityUnit | null;
};

type CustomerMembershipRow = {
  id: string;
  brewery_id: string;
  name: string;
};

type RequestClientFactory = (headers?: Record<string, string>) => Promise<SupabaseClient<Database>>;

export interface RequestAuthContext {
  getSupabaseClient(): Promise<SupabaseClient<Database>>;
  getScopedSupabaseClient(headers: Record<string, string>): Promise<SupabaseClient<Database>>;
  getIdentity(): Promise<RequestIdentity | null>;
  getStaffMemberships(): Promise<StaffMembership[]>;
  getCustomerMemberships(): Promise<CustomerMembership[]>;
  /** The caller's roles at one brewery, or null when not staff there: the facts a command needs. */
  getStaffRoles(breweryId: string): Promise<StaffRole[] | null>;
  getCustomerMembership(breweryId: string, customerId?: string): Promise<CustomerMembership | null>;
}

/** One user's roles at one brewery (null when not staff there), read from the
 *  single brewery_users row; a database failure is a 500 db_error via unwrap.
 *  Shared by the cookie and bearer command contexts. */
export async function staffRolesAt(db: SupabaseClient<Database>, userId: string, breweryId: string): Promise<StaffRole[] | null> {
  const row = await unwrap(db.from("brewery_users").select("roles").eq("user_id", userId).eq("brewery_id", breweryId).maybeSingle());
  return row?.roles ?? null;
}

/** Where a signed-in account belongs: staff on Today, a buyer in the portal.
 *  Login and Save password land here; the password page uses it to keep a buyer on portal pages. */
export async function homePath(auth: RequestAuthContext) {
  const signedIn = Boolean(await auth.getIdentity());
  const hasStaff = signedIn && (await auth.getStaffMemberships()).length > 0;
  const hasCustomer = signedIn && !hasStaff && (await auth.getCustomerMemberships()).length > 0;
  switch (membershipWorkflow({ signedIn, hasStaff, hasCustomer }).state) {
    case "sign_in_required": return "/login?error=1";
    case "staff_access": return "/";
    case "customer_access": return "/portal";
    case "membership_required": return "/no-membership";
  }
}

/**
 * Composes auth work for one non-RSC request, including route handlers.
 * Each resolver shares one client and one promise per lookup within this context.
 */
export function createRequestAuthContext(
  createClient: RequestClientFactory = createServerClient,
  surface: "page" | "api" = "page",
): RequestAuthContext {
  let client: Promise<SupabaseClient<Database>> | undefined;
  let identity: Promise<RequestIdentity | null> | undefined;
  let staffMemberships: Promise<StaffMembership[]> | undefined;
  let customerMemberships: Promise<CustomerMembership[]> | undefined;

  let proof: string | undefined;
  const getIdentity = () => (identity ??= (async () => {
    client = createClient();
    const db = await client;
    const { data, error } = await db.auth.getClaims();
    const userId = data?.claims.sub;
    // An agent token in a cookie is refused: only the bearer path applies agent limits.
    if (error || typeof userId !== "string" || data?.claims.client_id) return null;
    const email = data?.claims.email;
    // app_metadata, never user_metadata: a user can write their own user_metadata.
    const superadmin = data?.claims.app_metadata?.superadmin === true;
    const operator = { userId, email: typeof email === "string" ? email : null, superadmin };
    if (operator.email?.toLowerCase() !== OPERATOR_EMAIL) return operator;
    const marker = (await cookies()).get(MASQUERADE_COOKIE);
    if (!marker) return { ...operator, canMasquerade: superadmin };

    // Require positive acknowledgement from the pre-request hook before any
    // membership lookup. Never continue as the operator if the switch fails.
    proof = masqueradeProof(marker.value);
    client = createClient({ "x-mgr-masquerade": proof });
    const switched = await client;
    const current = await switched.rpc("current_masquerade").maybeSingle();
    if (current.error && current.error.code !== "42501") throw current.error;
    if (!current.data || current.data.operator_id !== userId) {
      if (surface === "api") throw masqueradeEnded();
      redirect("/masquerade");
    }
    return {
      userId: current.data.user_id, email: current.data.email, superadmin: false,
      masquerade: { operatorId: userId, expiresAt: current.data.expires_at },
    };
  })());
  async function getSupabaseClient(): Promise<SupabaseClient<Database>> {
    await getIdentity();
    return client!;
  }
  const getStaffMemberships = () => (staffMemberships ??= (async () => {
    const requestIdentity = await getIdentity();
    if (!requestIdentity) return [];

    const db = await getSupabaseClient();
    // staff_brewery_rows() joins brewery_users on auth.uid(), so staff_brewery
    // returns only the caller's breweries without an id filter; both reads run
    // at once instead of the second waiting on the first's ids.
    const [{ data, error }, { data: breweries, error: breweryError }] = await Promise.all([
      db.from("brewery_users").select("brewery_id, roles, gravity_unit").eq("user_id", requestIdentity.userId).returns<StaffMembershipRow[]>(),
      db.from("staff_brewery").select("id, name, timezone, gravity_unit"),
    ]);
    if (error) throw error;
    if (breweryError) throw breweryError;
    const breweryRows = new Map((breweries ?? []).map((brewery) => [brewery.id, brewery]));
    // In name order: the first is the brewery someone gets until they pick one.
    return (data ?? []).map(({ brewery_id, roles, gravity_unit }) => {
      const brewery = breweryRows.get(brewery_id);
      if (!brewery?.name || !brewery.timezone) throw new Error("staff membership brewery is unavailable");
      return {
        breweryId: brewery_id, breweryName: brewery.name, roles, timeZone: brewery.timezone,
        gravityUnit: (brewery.gravity_unit ?? "plato") as GravityUnit,
        myGravityUnit: gravity_unit,
      };
    }).sort((a, b) => a.breweryName.localeCompare(b.breweryName) || a.breweryId.localeCompare(b.breweryId));
  })());
  const getCustomerMemberships = () => (customerMemberships ??= (async () => {
    const requestIdentity = await getIdentity();
    if (!requestIdentity) return [];

    const db = await getSupabaseClient();
    // portal_customers, not a customers embed: the buyer policy on the customers
    // base table would hide embedded rows. portal_brewery_rows() filters to
    // my_customer_ids(), so the brewery read needs no id filter and runs alongside.
    // In name order: the first is the account a buyer gets until they pick one.
    const [{ data, error }, { data: breweries, error: breweryError }] = await Promise.all([
      db.from("portal_customers").select("id, brewery_id, name").order("name").order("id").returns<CustomerMembershipRow[]>(),
      db.from("portal_brewery").select("id, name, timezone, customer_phone"),
    ]);
    if (error) throw error;
    if (breweryError) throw breweryError;
    const breweriesById = new Map((breweries ?? []).map((brewery) => [brewery.id, brewery]));

    return (data ?? []).map(({ id, brewery_id, name }) => {
      const brewery = breweriesById.get(brewery_id);
      if (!brewery?.name || !brewery.timezone) throw new Error("customer membership brewery is unavailable");
      return { customerId: id, breweryId: brewery_id, breweryName: brewery.name, customerName: name, timeZone: brewery.timezone, breweryPhone: brewery.customer_phone };
    });
  })());

  return {
    getSupabaseClient,
    async getScopedSupabaseClient(headers) {
      await getIdentity();
      return createClient(proof ? { ...headers, "x-mgr-masquerade": proof } : headers);
    },
    getIdentity,
    getStaffMemberships,
    getCustomerMemberships,
    // A command needs only roles, so it reads one brewery_users row rather than
    // every membership plus the staff_brewery name/timezone a layout prints (#759).
    // When this request already loaded the memberships (getActiveBrewery does,
    // before buildContext), the roles come from them and keep their contract on
    // purpose: a page whose staff_brewery row is missing has already failed there.
    async getStaffRoles(breweryId) {
      if (staffMemberships) {
        const membership = (await staffMemberships).find((m) => m.breweryId === breweryId);
        return membership?.roles ?? null;
      }
      const requestIdentity = await getIdentity();
      if (!requestIdentity) return null;
      return staffRolesAt(await getSupabaseClient(), requestIdentity.userId, breweryId);
    },
    async getCustomerMembership(breweryId, customerId) {
      return (await getCustomerMemberships()).find((membership) => membership.breweryId === breweryId && (!customerId || membership.customerId === customerId)) ?? null;
    },
  };
}


// RSC callers retain React's request cache. Route handlers use an explicit
// RequestAuthContext instead because React cache is scoped to RSC rendering.
const getRscRequestAuthContext = cache(() => createRequestAuthContext());
/** Returns the React-cached auth composition for an RSC request. */
export const getRequestAuthContext = cache(() => getRscRequestAuthContext());

/** Returns a JWT-verified request identity, or null when no valid session exists. */
export const getRequestIdentity = cache(() => getRscRequestAuthContext().getIdentity());

/** Returns every staff membership for the authenticated RSC request. */
export const getStaffMemberships = cache(() => getRscRequestAuthContext().getStaffMemberships());

/** Returns every customer membership for the authenticated RSC request. */
export const getCustomerMemberships = cache(() => getRscRequestAuthContext().getCustomerMemberships());

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/command/route";
import { beginMasquerade, searchMasqueradeUsers, stopMasquerade } from "@/lib/auth/masquerade";
import { createRequestAuthContext } from "@/lib/auth/request-context";
import { SELECTION_COOKIE } from "@/lib/auth/selection-cookie";
import { buildRouteContext } from "@/lib/commands/context";
import { runCommand } from "@/lib/commands/registry";
import { createServerClient } from "@/lib/supabase/server";
import { admin, asUser, makeBrewery, makeCustomerUser, makeStaff, seedCustomer, sql } from "./helpers";
import "@/lib/commands/all";

// Only the Next request cookie jar is simulated. Auth, PostgREST and RPCs run
// against the disposable local stack, including its pre-request hook.
const jar = vi.hoisted(() => new Map<string, string>());
const setCookie = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({
  get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined,
  getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
  set: (name: string, value: string, options?: object) => { setCookie(name, value, options); jar.set(name, value); },
  delete: (name: string) => jar.delete(name),
}) }));

const email = "ted@lolev.beer";
const password = crypto.randomUUID();
let operatorId: string;
let breweryId: string;
let target: { userId: string; breweryId: string; customerId: null };
let staffEmail: string;

beforeAll(async () => {
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { superadmin: true } });
  if (error) throw error;
  operatorId = data.user.id;
  breweryId = (await makeBrewery()).id;
  const staff = await makeStaff(breweryId, "sales");
  staffEmail = staff.email;
  target = { userId: staff.id, breweryId, customerId: null };
});

afterAll(async () => {
  if (!operatorId) return;
  const { error } = await admin.auth.admin.deleteUser(operatorId);
  if (error) throw error;
});

beforeEach(async () => {
  jar.clear();
  const db = await createServerClient();
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) throw error;
});

describe("Switch user", () => {
  it("refuses other accounts even with a server-issued superadmin claim, forged headers and forged audit attempts", async () => {
    const other = await makeStaff(breweryId);
    const { error } = await admin.auth.admin.updateUserById(other.id, { app_metadata: { superadmin: true } });
    expect(error).toBeNull();
    const db = await asUser(other.email);
    expect((await db.rpc("search_masquerade_users", { p_query: "" })).error?.code).toBe("42501");
    expect((await db.rpc("audit_masquerade_command", { p_brewery: breweryId, p_name: "test", p_request_id: crypto.randomUUID() })).data).toBe(false);
    const forged = await createServerClient({ "x-mgr-masquerade": crypto.randomUUID() });
    expect((await forged.from("staff_brewery").select("id")).error?.code).toBe("42501");
  });

  it("validates the chosen membership, switches staff RLS, audits writes and restores the operator without a target login", async () => {
    const other = (await makeBrewery()).id;
    jar.set("brewery", other);
    expect(await createRequestAuthContext().getIdentity()).toMatchObject({ userId: operatorId, canMasquerade: true });
    expect(await searchMasqueradeUsers(staffEmail)).toMatchObject([{ ...target, roles: ["sales"] }]);
    expect(await beginMasquerade({ ...target, breweryId: other })).toBe(false);
    expect(await beginMasquerade(target)).toBe(true);
    expect(await beginMasquerade(target)).toBe(false);
    const auth = createRequestAuthContext();
    expect(await auth.getIdentity()).toMatchObject({ userId: target.userId, email: staffEmail, superadmin: false, masquerade: { operatorId } });
    expect((await (await auth.getSupabaseClient()).auth.getClaims()).data?.claims.sub).toBe(operatorId);
    expect(await auth.getStaffMemberships()).toMatchObject([{ breweryId, roles: ["sales"] }]);
    await expect(buildRouteContext(other)).rejects.toMatchObject({ code: "not_member" });
    await expect(buildRouteContext(breweryId, { actorId: operatorId, breweryId })).rejects.toMatchObject({ code: "context_changed" });
    const ctx = await buildRouteContext(breweryId);
    const requestId = crypto.randomUUID();
    await runCommand("set_my_gravity_unit", { unit: "sg" }, ctx, { requestId, correlationId: requestId });
    expect(sql(`select gravity_unit from public.brewery_users where user_id='${target.userId}'`)).toEqual(["sg"]);
    expect(sql(`select operator_id, target_id, command_name from private.masquerade_sessions s join private.masquerade_commands c on c.session_id=s.id where c.request_id='${requestId}'`)).toEqual([`${operatorId}|${target.userId}|set_my_gravity_unit`]);
    await stopMasquerade();
    expect(jar.get("brewery")).toBe(other);
    expect(setCookie).toHaveBeenLastCalledWith("brewery", other, SELECTION_COOKIE);
    expect(await createRequestAuthContext().getIdentity()).toMatchObject({ userId: operatorId });
    expect((await ctx.db.from("staff_brewery").select("id")).error?.code).toBe("42501");
  });

  it.each(["expired", "revoked"])("returns a context conflict for a command from an %s switch session", async reason => {
    expect(await beginMasquerade(target)).toBe(true);
    const column = reason === "expired" ? "expires_at" : "ended_at";
    sql(`update private.masquerade_sessions set ${column}=now() where target_id='${target.userId}' and ended_at is null`);

    const requestId = crypto.randomUUID();
    const response = await POST(new Request("http://localhost/api/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        breweryId, requestId, name: "set_my_gravity_unit", input: { unit: "plato" },
        expectedContext: { actorId: target.userId, breweryId },
      }),
    }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false, requestId,
      error: { code: "context_changed", message: expect.stringContaining("Switch user session ended") },
    });
    await expect(createRequestAuthContext().getIdentity()).rejects.toThrow("NEXT_REDIRECT");
  });

  it("limits a buyer to the actual portal account and expires even a previously resolved DB client", async () => {
    const { customerId } = await seedCustomer(breweryId);
    const buyer = await makeCustomerUser(customerId);
    const member = { userId: buyer.id, breweryId, customerId };
    expect(await searchMasqueradeUsers(buyer.email)).toMatchObject([member]);
    expect(await beginMasquerade({ ...member, customerId: crypto.randomUUID() })).toBe(false);
    expect(await beginMasquerade(member)).toBe(true);
    const auth = createRequestAuthContext();
    expect(await auth.getStaffMemberships()).toEqual([]);
    expect(await auth.getCustomerMemberships()).toMatchObject([{ customerId, breweryId }]);
    const ctx = await buildRouteContext(breweryId, { actorId: buyer.id, breweryId, customerId });
    expect(ctx.roles).toEqual(["customer"]);
    sql(`update private.masquerade_sessions set expires_at=now() where target_id='${buyer.id}'`);
    expect((await ctx.db.from("portal_customers").select("id")).error?.code).toBe("42501");
    await expect(createRequestAuthContext().getIdentity()).rejects.toThrow("NEXT_REDIRECT");
    await stopMasquerade();
    expect(jar.has("customer")).toBe(false);
  });

  it("rejects a copied marker under another login and revokes access immediately on removal of the grant", async () => {
    expect(await beginMasquerade(target)).toBe(true);
    const ctx = await buildRouteContext(breweryId);
    const db = await createServerClient();
    expect((await db.auth.signInWithPassword({ email, password })).error).toBeNull();
    await expect(createRequestAuthContext().getIdentity()).rejects.toThrow("NEXT_REDIRECT");
    sql(`update auth.users set raw_app_meta_data=raw_app_meta_data-'superadmin' where id='${operatorId}'`);
    try {
      expect((await ctx.db.from("staff_brewery").select("id")).error?.code).toBe("42501");
      expect((await db.rpc("search_masquerade_users", { p_query: "" })).error?.code).toBe("42501");
      jar.delete("mgr-masquerade");
      expect(await beginMasquerade(target)).toBe(false);
    } finally {
      sql(`update auth.users set raw_app_meta_data=raw_app_meta_data || '{"superadmin":true}' where id='${operatorId}'`);
    }
  });
});

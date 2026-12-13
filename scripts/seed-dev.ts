#!/usr/bin/env node
// Local fictional workflows only. Existing developer accounts and breweries are never adopted.
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database";
import { unwrap, type Ctx, type StaffRole } from "@/lib/commands/registry";
import { readServerEnv } from "@/lib/env/server-parser";
import { assertLocalSeedUrl } from "@/scripts/seed-dev-url";
import { assertSeedUserOwnership, DEMO_SEED, findUserByEmail, seedRequestId } from "@/scripts/seed-dev-user";

const configuredSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (configuredSupabaseUrl !== undefined) assertLocalSeedUrl(configuredSupabaseUrl.trim());
const env = readServerEnv();
assertLocalSeedUrl(env.supabaseUrl);
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient<Database>(env.supabaseUrl, env.supabaseSecretKey, options);
const breweryId = seedRequestId("brewery");
const name = "Demo Brewing — Local Workflows";
const password = "dev-password-1"; // Intentionally public, local-only credentials.
const roles = ["admin", "sales", "warehouse", "brewer", "taproom", "customer"] as const;

async function seed() {
  const brewery = await unwrap(admin.from("breweries").select("id,name,settings").eq("id", breweryId).maybeSingle());
  if (brewery && (brewery.name !== name || (brewery.settings as Record<string, unknown>).local_demo_seed !== DEMO_SEED)) {
    throw new Error("Demo brewery identity is already owned by another dataset");
  }
  const namesakes = (await unwrap(admin.from("breweries").select("id").eq("name", name)))!;
  if (namesakes.some(row => row.id !== breweryId)) throw new Error("Ambiguous demo brewery ownership");

  // Validate every existing identity before creating anything. Never reset passwords or replace roles.
  const users = new Map<string, { id: string }>();
  for (const role of roles) {
    const email = `demo-${role}@mgr.local`;
    const user = await findUserByEmail(admin.auth.admin, email);
    if (!user) continue;
    assertSeedUserOwnership(user, DEMO_SEED, role);
    const staff = (await unwrap(admin.from("brewery_users").select("brewery_id,roles").eq("user_id", user.id)))!;
    if (staff.some(row => row.brewery_id !== breweryId || row.roles.length !== 1 || row.roles[0] !== role) || (role === "customer" && staff.length)) {
      throw new Error(`Refusing mismatched staff membership for ${email}`);
    }
    const buyers = (await unwrap(admin.from("customer_users").select("customer_id,customers(brewery_id,name)").eq("user_id", user.id)))!;
    if (buyers.some(row => role !== "customer" || row.customers?.brewery_id !== breweryId || row.customers.name !== "Demo Juniper Bottle Shop") || buyers.length > 1) {
      throw new Error(`Refusing mismatched customer membership for ${email}`);
    }
    users.set(role, user);
  }

  if (!brewery) await unwrap(admin.from("breweries").insert({ id: breweryId, name, timezone: "America/New_York", settings: { local_demo_seed: DEMO_SEED } }));
  for (const role of roles) {
    if (!users.has(role)) {
      const { data, error } = await admin.auth.admin.createUser({
        email: `demo-${role}@mgr.local`, password, email_confirm: true,
        app_metadata: { local_demo_seed: DEMO_SEED, local_demo_role: role },
      });
      if (error) throw error;
      users.set(role, data.user);
    }
    if (role !== "customer") {
      const userId = users.get(role)!.id;
      const membership = await unwrap(admin.from("brewery_users").select("user_id").eq("brewery_id", breweryId).eq("user_id", userId).maybeSingle());
      if (!membership) await unwrap(admin.from("brewery_users").insert({ brewery_id: breweryId, user_id: userId, roles: [role] }));
    }
  }

  const contexts = {} as Record<StaffRole, Ctx>;
  for (const role of roles) {
    if (role === "customer") continue;
    const db = createClient<Database>(env.supabaseUrl, env.supabasePublishableKey, options);
    const { data, error } = await db.auth.signInWithPassword({ email: `demo-${role}@mgr.local`, password });
    if (error) throw error;
    contexts[role] = { db, userId: data.user.id, breweryId, roles: [role] };
  }
  const { seedDemoWorkflows } = await import("@/scripts/seed-dev-workflows");
  const result = await seedDemoWorkflows(contexts);
  const customerUserId = users.get("customer")!.id;
  const buyer = await unwrap(admin.from("customer_users").select("customer_id").eq("user_id", customerUserId).maybeSingle());
  if (buyer && buyer.customer_id !== result.customerId) throw new Error("Demo customer membership does not match its workflow account");
  if (!buyer) await unwrap(admin.from("customer_users").insert({ customer_id: result.customerId, user_id: customerUserId }));

  await seedOriginalLogin();

  console.log(JSON.stringify({ breweryId, ...result }, null, 2));
  for (const role of roles) console.log(`demo-${role}@mgr.local / ${password} — ${role === "customer" ? "/portal/login → /portal" : "/login → /"}`);
  console.log("Local seed complete. No email delivery, connected providers, hosted jobs, resets or deletion were run.");
}

/** Keep the original fresh-install login, without adopting any pre-existing developer data. */
async function seedOriginalLogin() {
  const legacySeed = `${DEMO_SEED}:original-login`;
  const existingUser = await findUserByEmail(admin.auth.admin, "dev@mgr.local");
  const breweries = (await unwrap(admin.from("breweries").select("id,settings").eq("name", "Demo Brewing")))!;
  if ((existingUser && existingUser.app_metadata.local_demo_seed !== legacySeed)
    || breweries.some(row => (row.settings as Record<string, unknown>).local_demo_seed !== legacySeed)) {
    console.log("Original dev login/brewery already exists; leaving developer data unchanged.");
    return;
  }
  if (breweries.length > 1) throw new Error("Ambiguous original demo brewery ownership");
  const legacyBreweryId = seedRequestId("original-brewery");
  if (breweries.length && breweries[0].id !== legacyBreweryId) throw new Error("Original demo brewery identity mismatch");
  if (!breweries.length) {
    await unwrap(admin.from("breweries").insert({
      id: legacyBreweryId, name: "Demo Brewing", settings: { local_demo_seed: legacySeed },
    }));
  }
  let user = existingUser;
  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({
      email: "dev@mgr.local", password, email_confirm: true,
      app_metadata: { local_demo_seed: legacySeed, local_demo_role: "admin" },
    });
    if (error) throw error;
    user = data.user;
  }
  assertSeedUserOwnership(user, legacySeed, "admin");
  const staff = (await unwrap(admin.from("brewery_users").select("brewery_id,roles").eq("user_id", user.id)))!;
  const buyers = (await unwrap(admin.from("customer_users").select("customer_id").eq("user_id", user.id)))!;
  if (buyers.length || staff.some(row => row.brewery_id !== legacyBreweryId || row.roles.length !== 1 || row.roles[0] !== "admin")) {
    throw new Error("Original demo login membership changed; refusing to overwrite it");
  }
  if (!staff.length) await unwrap(admin.from("brewery_users").insert({ brewery_id: legacyBreweryId, user_id: user.id, roles: ["admin"] }));
  console.log("Original dev@mgr.local / dev-password-1 login is available in Demo Brewing.");
}

seed().catch(error => { console.error("Seed failed:", error); process.exitCode = 1; });

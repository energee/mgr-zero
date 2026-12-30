import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Ctx, StaffRole } from "@/lib/commands/registry";
import { admin, makeBrewery, makeStaffCtx, seedPour, seedPriceGroup } from "./helpers";

let breweryId: string, groupId: string;

beforeAll(async () => {
  breweryId = (await makeBrewery()).id;
  groupId = await seedPriceGroup(breweryId);
});

function upsert(ctx: Ctx, extra: Record<string, unknown> = {}) {
  return ctx.db.rpc("upsert_format", {
    p_brewery: breweryId, p_id: null, p_name: crypto.randomUUID(), p_basis: "poured",
    p_package_type: null, p_keg_size: null, p_units_per_case: null, p_bbl_per_unit: null,
    p_price_group: groupId, p_ounces: 16, p_request_id: crypto.randomUUID(), ...extra,
  });
}

function remove(ctx: Ctx, id: string) {
  return ctx.db.rpc("delete_format", { p_brewery: breweryId, p_id: id, p_request_id: crypto.randomUUID() });
}

const packaged = { p_basis: "packaged", p_package_type: "can", p_bbl_per_unit: 0.004, p_price_group: null, p_ounces: null };
const formatResult = z.object({ id: z.uuid() });

describe("poured format writes authorize at the database boundary", () => {
  const denied: StaffRole[][] = [["sales"], ["pricing_manager"], ["warehouse"], ["brewer"], ["taproom"], ["sales", "warehouse"], ["pricing_manager", "warehouse"]];
  it.each(denied.map(roles => ({ roles })))("refuses insert, every edit, conversion and delete for $roles", async ({ roles }) => {
    const ctx = await makeStaffCtx(breweryId, roles);
    const name = crypto.randomUUID();
    const id = await seedPour(breweryId, { priceGroupId: groupId, name, ounces: 16 });
    expect((await upsert(ctx)).error).toMatchObject({ code: "42501" });
    for (const change of [{ p_name: "Renamed" }, { p_ounces: 20 }, packaged]) {
      expect((await upsert(ctx, { p_id: id, p_name: name, ...change })).error).toMatchObject({ code: "42501" });
    }
    expect((await remove(ctx, id)).error).toMatchObject({ code: "42501" });
    const stored = await admin.from("formats").select("name, basis, ounces, price_group_id").eq("id", id).single();
    expect(stored.error).toBeNull();
    expect(stored.data).toEqual({ name, basis: "poured", ounces: 16, price_group_id: groupId });
  });

  const allowed: StaffRole[][] = [["admin"], ["admin", "warehouse"], ["sales", "pricing_manager"], ["pricing_manager", "warehouse", "sales"]];
  it.each(allowed.map(roles => ({ roles })))("allows the full pour lifecycle and conversions for $roles", async ({ roles }) => {
    const ctx = await makeStaffCtx(breweryId, roles);
    const created = await upsert(ctx);
    expect(created.error).toBeNull();
    const { id } = formatResult.parse(created.data);
    const edited = await upsert(ctx, { p_id: id, p_name: "Renamed pour", p_ounces: 20 });
    expect(edited.error).toBeNull();
    expect(edited.data).toMatchObject({ id, name: "Renamed pour", ounces: 20, price_group_id: groupId });
    const converted = await upsert(ctx, { p_id: id, ...packaged });
    expect(converted.error).toBeNull();
    expect(converted.data).toMatchObject({ id, basis: "packaged", ounces: null, price_group_id: null });
    const restored = await upsert(ctx, { p_id: id });
    expect(restored.error).toBeNull();
    expect(restored.data).toMatchObject({ id, basis: "poured", ounces: 16, price_group_id: groupId });
    expect((await remove(ctx, id)).error).toBeNull();
    expect((await admin.from("formats").select("id").eq("id", id)).data).toEqual([]);
  });

  it("does not combine roles held in different breweries", async () => {
    const foreign = (await makeBrewery()).id;
    const ctx = await makeStaffCtx(breweryId, "sales");
    expect((await admin.from("brewery_users").insert({ brewery_id: foreign, user_id: ctx.userId, roles: ["pricing_manager"] })).error).toBeNull();
    const id = await seedPour(breweryId, { priceGroupId: groupId, name: "Tenant-bound pour", ounces: 16 });
    expect((await upsert(ctx, { p_id: id })).error).toMatchObject({ code: "42501" });
    expect((await remove(ctx, id)).error).toMatchObject({ code: "42501" });
    const outsider = await makeStaffCtx(foreign, ["sales", "pricing_manager"]);
    expect((await upsert(outsider)).error).toMatchObject({ code: "42501" });
    expect((await remove(outsider, id)).error).toMatchObject({ code: "42501" });
  });

  it("allows service setup and cleanup without granting direct format conversion", async () => {
    const id = await seedPour(breweryId, { priceGroupId: groupId, name: "Service pour", ounces: 16 });
    const edited = await admin.from("formats").update({ name: "Service renamed", ounces: 20 }).eq("id", id).select("name, ounces").single();
    expect(edited.error).toBeNull();
    expect(edited.data).toEqual({ name: "Service renamed", ounces: 20 });
    const converted = await admin.from("formats").update({ basis: "packaged", ounces: null, price_group_id: null, package_type: "can", bbl_per_unit: 0.004 }).eq("id", id).select("basis").single();
    // The existing volume guard reserves basis changes for the format RPC.
    expect(converted.error).toMatchObject({ code: "42501" });
    expect((await admin.from("formats").select("basis").eq("id", id).single()).data).toEqual({ basis: "poured" });
    expect((await admin.from("formats").delete().eq("id", id)).error).toBeNull();
    expect((await admin.from("formats").select("id").eq("id", id)).data).toEqual([]);
  });
});

describe("packaged format permissions remain unchanged", () => {
  const roles: StaffRole[][] = [["admin"], ["sales"], ["sales", "pricing_manager"], ["pricing_manager"], ["warehouse"], ["brewer"], ["taproom"]];
  it.each(roles.map(roles => ({ roles })))("keeps packaged creation, edits and deletion scoped for $roles", async ({ roles }) => {
    const ctx = await makeStaffCtx(breweryId, roles);
    const created = await upsert(ctx, packaged);
    if (!roles.includes("admin") && !roles.includes("sales")) {
      expect(created.error).toMatchObject({ code: "42501" });
      return;
    }
    expect(created.error).toBeNull();
    const { id } = formatResult.parse(created.data);
    const name = `Renamed package ${crypto.randomUUID()}`;
    const edited = await upsert(ctx, { ...packaged, p_id: id, p_name: name });
    expect(edited.error).toBeNull();
    expect(edited.data).toMatchObject({ id, name, basis: "packaged" });
    if (!roles.includes("admin") && !roles.includes("pricing_manager")) {
      expect((await upsert(ctx, { p_id: id })).error).toMatchObject({ code: "42501" });
    }
    const deleted = await remove(ctx, id);
    if (roles.includes("admin")) {
      expect(deleted.error).toBeNull();
      expect((await admin.from("formats").select("id").eq("id", id)).data).toEqual([]);
    } else {
      expect(deleted.error).toMatchObject({ code: "42501" });
      expect((await admin.from("formats").select("basis").eq("id", id)).data).toEqual([{ basis: "packaged" }]);
    }
  });
});

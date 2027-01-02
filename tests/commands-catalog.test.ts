import type { Database } from "@/lib/supabase/database";
import type { StaffRole } from "@/lib/commands/registry";
// tests/commands-catalog.test.ts — catalog commands must use the idempotent database API.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, closePgSessions, ins, makeBrewery, makeStaffCtx, pgSession, seedCatalog, seedCustomer, seedPriceGroup, staffSession } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import { BRAND_COLUMNS, savedColumns } from "../lib/mgr/saved-columns";
import "../lib/commands/all";

let adminCtx: { db: SupabaseClient<Database>; userId: string; breweryId: string; roles: StaffRole[] };
let salesCtx: { db: SupabaseClient<Database>; userId: string; breweryId: string; roles: StaffRole[] };

beforeAll(async () => {
  const brewery = await makeBrewery();
  [adminCtx, salesCtx] = await Promise.all([
    makeStaffCtx(brewery.id, "admin"),
    makeStaffCtx(brewery.id, "sales"),
  ]);
});

describe("catalog commands", () => {
  it("distinguishes an unpriced brand from an unchecked request and guards both assignment and clearing", async () => {
    const manager = await makeStaffCtx(adminCtx.breweryId, "pricing_manager");
    const { id } = await runCommand("upsert_brand", { name: "Example Lager" }, salesCtx) as { id: string };
    const first = await seedPriceGroup(adminCtx.breweryId, "Example A", 41);
    const second = await seedPriceGroup(adminCtx.breweryId, "Example B", 42);
    const assign = { brandId: id, priceGroupId: first };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const legacy = await runCommand("set_brand_price_group", assign, adminCtx, execution);
    const conflict = { status: 409, message: "This brand was changed after you opened it. Reload the page, then make your change again." };
    const fromEmpty = { ...assign, priceGroupId: second, expected: { price_group_id: null } };
    await expect(runCommand("set_brand_price_group", fromEmpty, manager)).rejects.toMatchObject(conflict);
    await runCommand("upsert_brand", { id, name: "Example Lager", description: "Updated" }, salesCtx);
    const clear = { brandId: id, priceGroupId: null, expected: { price_group_id: first } };
    await expect(runCommand("set_brand_price_group", clear, manager)).resolves.toMatchObject({ price_group_id: null, description: "Updated" });
    await expect(runCommand("set_brand_price_group", { ...assign, expected: clear.expected }, adminCtx)).rejects.toMatchObject(conflict);
    expect(await runCommand("set_brand_price_group", assign, adminCtx, execution)).toEqual(legacy);
    await expect(runCommand("set_brand_price_group", { ...assign, expected: fromEmpty.expected }, adminCtx, execution)).rejects.toMatchObject({ status: 409 });
    await expect(runCommand("set_brand_price_group", fromEmpty, manager)).resolves.toMatchObject({ price_group_id: second });
    await expect(runCommand("set_brand_price_group", clear, adminCtx)).rejects.toMatchObject(conflict);
    await expect(runCommand("set_brand_price_group", { ...assign, expected: { price_group_id: second } }, manager)).resolves.toMatchObject({ price_group_id: first });
  });

  it("validates price-group Position before Postgres integer conversion (#1385)", async () => {
    await expect(runCommand("upsert_price_group", { name: "Out of range", position: 99999999999 }, adminCtx))
      .rejects.toMatchObject({ code: "invalid_input", status: 400 });
    await expect(runCommand("upsert_price_group", { name: "Last position", position: 2_147_483_647 }, adminCtx))
      .resolves.toMatchObject({ position: 2_147_483_647 });
  });

  it("creates catalog records through RPC-backed commands: brand, format, sku = brand × format", async () => {
    const brand = await runCommand("upsert_brand", { name: "Command Lager", style: "Lager", abv: 5.1 }, salesCtx) as { id: string; style_id: string };
    await runCommand("set_brand_price_group", { brandId: brand.id, priceGroupId: await seedPriceGroup(salesCtx.breweryId, "Standard", 1) }, adminCtx);
    const fmt = await runCommand("upsert_format", { name: "16 oz can", basis: "packaged", packageType: "can", bblPerUnit: 0.004 }, salesCtx) as { id: string };
    const sku = await runCommand("create_sku", { brandId: brand.id, formatId: fmt.id }, salesCtx) as { id: string; name: string };
    const location = await runCommand("create_location", { name: "Command Warehouse", uses: ["warehouse"] }, adminCtx) as { id: string };

    expect(brand.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(brand.style_id).toMatch(/^[0-9a-f-]{36}$/i); // the style row was created with the brand
    expect(sku.name).toBe("Command Lager · 16 oz can");
    expect(location.id).toMatch(/^[0-9a-f-]{36}$/i);
    // one brand × one format, once
    await expect(runCommand("create_sku", { brandId: brand.id, formatId: fmt.id }, salesCtx))
      .rejects.toMatchObject({ status: 409, code: "conflict" }); // #422: a readable conflict, not a 500
    // a second location with the same name is a conflict, not a 500 "database error" (#422)
    await expect(runCommand("create_location", { name: "Command Warehouse", uses: ["warehouse"] }, adminCtx))
      .rejects.toMatchObject({ status: 409, code: "conflict", message: "That name is already used. Choose a different name.", issues: [{ path: ["name"], code: "duplicate" }] });
    // a poured format is never a sku
    const group = await runCommand("upsert_price_group", { name: `g-${crypto.randomUUID().slice(0, 8)}`, position: 99 }, adminCtx) as { id: string };
    const pour = await runCommand("upsert_format", { name: "pint", basis: "poured", priceGroupId: group.id, ounces: 16 }, adminCtx) as { id: string };
    await expect(runCommand("create_sku", { brandId: brand.id, formatId: pour.id }, salesCtx)).rejects.toThrow(/packaged/);
    // upsert by id renames; the same style name reuses the style row
    const again = await runCommand("upsert_brand", { id: brand.id, name: "Command Lager", style: "Lager", abv: 5.2 }, salesCtx) as { style_id: string };
    expect(again.style_id).toBe(brand.style_id);
    const brands = await runCommand("list_brands", {}, salesCtx) as { id: string; styles: { name: string } | null; skus: { id: string }[] }[];
    expect(brands.find((b) => b.id === brand.id)).toMatchObject({ styles: { name: "Lager" } });
    expect(brands.find((b) => b.id === brand.id)!.skus.map((s) => s.id)).toEqual([sku.id]);
  });

  it("keeps Sales edits unpriced or on the existing group and rejects pricing assignments through commands and raw RPCs", async () => {
    const groupId = await seedPriceGroup(adminCtx.breweryId, `Assignment ${crypto.randomUUID()}`, 2);
    const brand = await runCommand("upsert_brand", { name: "Sales unpriced" }, salesCtx) as { id: string };
    await expect(runCommand("upsert_brand", { name: "Sales priced", priceGroupId: groupId }, salesCtx)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("set_brand_price_group", { brandId: brand.id, priceGroupId: groupId }, salesCtx)).rejects.toMatchObject({ code: "permission_denied" });
    const manager = await makeStaffCtx(adminCtx.breweryId, "pricing_manager");
    await expect(runCommand("set_brand_price_group", { brandId: brand.id, priceGroupId: groupId }, manager)).resolves.toMatchObject({ price_group_id: groupId });
    await expect(runCommand("upsert_brand", { id: brand.id, name: "Sales renamed", description: "Updated" }, salesCtx)).resolves.toMatchObject({ name: "Sales renamed", description: "Updated", price_group_id: groupId });
    await expect(runCommand("upsert_brand", { id: brand.id, name: "Clear", priceGroupId: null }, salesCtx)).rejects.toMatchObject({ code: "permission_denied" });
    expect((await salesCtx.db.rpc("upsert_brand", {
      p_brewery: salesCtx.breweryId, p_id: brand.id, p_name: "Raw clear", p_style: null, p_abv: null,
      p_description: null, p_category: null, p_price_group: null, p_hops: null, p_request_id: crypto.randomUUID(),
    })).error?.code).toBe("42501");
    expect((await salesCtx.db.rpc("set_brand_price_group", {
      p_brewery: salesCtx.breweryId, p_brand: brand.id, p_price_group: null, p_request_id: crypto.randomUUID(),
    })).error?.code).toBe("42501");
    await expect(runCommand("upsert_brand", { id: brand.id, name: "PM cannot edit" }, manager)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("set_brand_price_group", { brandId: brand.id, priceGroupId: null }, manager)).resolves.toMatchObject({ name: "Sales renamed", description: "Updated", price_group_id: null });
    const foreign = await makeStaffCtx((await makeBrewery()).id);
    const foreignGroup = await seedPriceGroup(foreign.breweryId, "Foreign assignment", 1);
    await expect(runCommand("set_brand_price_group", { brandId: brand.id, priceGroupId: foreignGroup }, manager)).rejects.toBeTruthy();
    await expect(runCommand("set_brand_price_group", { brandId: brand.id, priceGroupId: groupId }, foreign)).rejects.toBeTruthy();
  });

  it("requires Sales and pricing authority for every pour edit and preserves additive roles", async () => {
    const groupId = await seedPriceGroup(adminCtx.breweryId, `Pour assignment ${crypto.randomUUID()}`, 3);
    const input = { name: "Assignment pint", basis: "poured", priceGroupId: groupId, ounces: 16 };
    await expect(runCommand("upsert_format", input, salesCtx)).rejects.toMatchObject({ code: "permission_denied" });
    expect((await salesCtx.db.rpc("upsert_format", {
      p_brewery: salesCtx.breweryId, p_id: null, p_name: "Raw assignment pint", p_basis: "poured",
      p_package_type: null, p_keg_size: null, p_units_per_case: null, p_bbl_per_unit: null,
      p_price_group: groupId, p_ounces: 16, p_request_id: crypto.randomUUID(),
    })).error?.code).toBe("42501");
    const manager = await makeStaffCtx(adminCtx.breweryId, "pricing_manager");
    await expect(runCommand("upsert_format", input, manager)).rejects.toMatchObject({ code: "permission_denied" });
    const combined = await makeStaffCtx(adminCtx.breweryId, ["sales", "pricing_manager"]);
    const pour = await runCommand("upsert_format", input, combined) as { id: string };
    await expect(runCommand("upsert_format", { ...input, id: pour.id, name: "Renamed assignment pint" }, salesCtx)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("upsert_format", { ...input, id: pour.id, name: "Renamed assignment pint" }, combined)).resolves.toMatchObject({ name: "Renamed assignment pint", price_group_id: groupId });
    await expect(runCommand("upsert_format", { id: pour.id, name: "Clear pour group", basis: "packaged" }, salesCtx)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("delete_format", { formatId: pour.id }, manager)).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("denies sales members admin-only location creation in the registry and raw RPC", async () => {
    await expect(runCommand("create_location", { name: "Sales Warehouse", uses: ["warehouse"] }, salesCtx))
      .rejects.toMatchObject({ code: "permission_denied" });

    const raw = await salesCtx.db.rpc("create_location", {
      p_brewery: salesCtx.breweryId,
      p_name: "Raw sales warehouse",
      p_uses: ["warehouse"],
      p_request_id: crypto.randomUUID(),
    });
    expect(raw.error).not.toBeNull();
  });
});

// #2733: a save sends every field, so one from an older page put back what someone else had changed.
describe("upsert_brand expected", () => {
  type Brand = { id: string; name: string; alias: string | null; style_id: string | null; abv: number | null; description: string | null; category: string | null; price_group_id: string | null; hops: string | null };
  const read = async (id: string) => (await runCommand("list_brands", {}, salesCtx) as Brand[]).find(b => b.id === id)!;
  const saved = ({ name, alias, style_id, abv, description, category, price_group_id, hops }: Brand) => ({ name, alias, style_id, abv, description, category, price_group_id, hops });

  it("refuses a save from an older copy and keeps the new price group", async () => {
    const [core, seasonal] = [await seedPriceGroup(salesCtx.breweryId, "Outdated core", 21), await seedPriceGroup(salesCtx.breweryId, "Outdated seasonal", 22)];
    const { id } = await runCommand("upsert_brand", { name: "Outdated Pils", priceGroupId: core }, adminCtx) as Brand;
    const opened = await read(id);
    await runCommand("upsert_brand", { id, name: "Outdated Pils", priceGroupId: seasonal, abv: 6.2, style: "Pils", category: "Core", expected: saved(opened) }, adminCtx);
    const stale = { id, name: "Outdated Pils", priceGroupId: core, description: "Crisp" };
    await expect(runCommand("upsert_brand", { ...stale, expected: saved(opened) }, adminCtx))
      .rejects.toMatchObject({ status: 409, code: "conflict", message: "This brand was changed after you opened it. Reload the page, then make your change again." });
    const kept = await read(id);
    expect(kept).toMatchObject({ price_group_id: seasonal, abv: 6.2, description: null });
    // The same save goes through once it starts from what is saved, and without expected as before.
    await expect(runCommand("upsert_brand", { ...stale, expected: saved(kept) }, adminCtx)).resolves.toMatchObject({ description: "Crisp" });
    await expect(runCommand("upsert_brand", { id, name: "Unchecked Pils" }, adminCtx)).resolves.toMatchObject({ name: "Unchecked Pils", description: null });
    // Only the saved columns can be compared.
    await expect(runCommand("upsert_brand", { id, name: "Unchecked Pils", expected: { brewery_id: null } }, adminCtx)).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("update_location", () => {
  it("admin renames a location and may change its kind; sales is denied", async () => {
    const loc = await runCommand("create_location", { name: "Old WH", uses: ["warehouse"] }, adminCtx) as { id: string };
    const row = await runCommand("update_location", { locationId: loc.id, name: "Main WH", uses: ["taproom"] }, adminCtx) as { id: string; name: string; kind: string };
    expect(row).toMatchObject({ id: loc.id, name: "Main WH", uses: ["taproom"] });
    await expect(runCommand("update_location", { locationId: loc.id, name: "Nope", uses: ["warehouse"] }, salesCtx))
      .rejects.toMatchObject({ code: "permission_denied" });
  });
});

// docs/plans/list-filters.md: Catalog's search, sort and category run in Postgres.
describe("list_brands filters", () => {
  type B = { name: string };
  let ctx: typeof salesCtx;
  const names = (rows: unknown) => (rows as B[]).map((b) => b.name);
  beforeAll(async () => {
    const brewery = await makeBrewery();
    ctx = await makeStaffCtx(brewery.id, "sales");
    // Created in this order, so "newest" is the reverse.
    await runCommand("upsert_brand", { name: "Amber", style: "Ale", abv: 5.2, category: "Core" }, ctx);
    await runCommand("upsert_brand", { name: "Big Stout", style: "Stout", abv: 9.5, category: "Seasonal", alias: "Field Notes #14" }, ctx);
    await runCommand("upsert_brand", { name: "Crisp 100% Lager", style: "Lager", category: "Core" }, ctx);
  });

  it("returns every brand A–Z with no input, as before", async () => {
    expect(names(await runCommand("list_brands", {}, ctx))).toEqual(["Amber", "Big Stout", "Crisp 100% Lager"]);
  });
  it("q matches anywhere in the name or alias, case-insensitively", async () => {
    expect(names(await runCommand("list_brands", { q: "stout" }, ctx))).toEqual(["Big Stout"]);
    expect(names(await runCommand("list_brands", { q: "field notes" }, ctx))).toEqual(["Big Stout"]);
  });
  it("q treats % and _ as literal text", async () => {
    expect(names(await runCommand("list_brands", { q: "100%" }, ctx))).toEqual(["Crisp 100% Lager"]);
    expect(names(await runCommand("list_brands", { q: "%" }, ctx))).toEqual(["Crisp 100% Lager"]);
  });
  it("q treats * as literal text in the name and the alias, and quotes commas and parentheses (#1029)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "sales");
    await runCommand("upsert_brand", { name: "Plain Pils", style: "Lager" }, own);
    await runCommand("upsert_brand", { name: "Dark*Star", style: "Stout" }, own);
    await runCommand("upsert_brand", { name: "Wild Card", style: "Sour", alias: "Wild*Card" }, own);
    await runCommand("upsert_brand", { name: "Fizz, (Dry)", style: "Cider" }, own);
    expect(names(await runCommand("list_brands", { q: "*" }, own))).toEqual(["Dark*Star", "Wild Card"]);
    expect(names(await runCommand("list_brands", { q: "wild*" }, own))).toEqual(["Wild Card"]);
    expect(names(await runCommand("list_brands", { q: "z, (d" }, own))).toEqual(["Fizz, (Dry)"]);
    expect(names(await runCommand("list_brands", { q: "." }, own))).toEqual([]);
  });
  it("q keeps \" and \\ literal through the or() double escape (#1029)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "sales");
    for (const name of ['Quote"Brand', "Back\\Slash", "Plain Pils"]) await runCommand("upsert_brand", { name, style: "Ale" }, own);
    expect(names(await runCommand("list_brands", { q: 'e"B' }, own))).toEqual(['Quote"Brand']);
    expect(names(await runCommand("list_brands", { q: "k\\S" }, own))).toEqual(["Back\\Slash"]);
  });
  it("sorts by ABV high to low with no ABV last, and by newest", async () => {
    expect(names(await runCommand("list_brands", { sort: "abv" }, ctx))).toEqual(["Big Stout", "Amber", "Crisp 100% Lager"]);
    expect(names(await runCommand("list_brands", { sort: "newest" }, ctx))).toEqual(["Crisp 100% Lager", "Big Stout", "Amber"]);
  });
  it("category narrows to one category", async () => {
    expect(names(await runCommand("list_brands", { category: "Core" }, ctx))).toEqual(["Amber", "Crisp 100% Lager"]);
  });
});

// #965: every staff role that reads Catalog reads its brands' recorded COLAs.
describe("list_brands COLA facts", () => {
  // A brewer cannot read formula rows at all; admin can, so admin proves the query's kind filter.
  it("returns only this brewery's COLA approvals to a brewer and to admin, never formulas", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, ["admin"]);
    const brewer = await makeStaffCtx(own.breweryId, "brewer");
    const other = await makeStaffCtx((await makeBrewery()).id, "admin");
    const brand = await runCommand("upsert_brand", { name: "Labeled", style: "Ale" }, own) as { id: string };
    const foreign = await runCommand("upsert_brand", { name: "Labeled", style: "Ale" }, other) as { id: string };
    await runCommand("upsert_brand_approval", { brandId: brand.id, kind: "cola", ttbId: "00123456789012", approvedOn: "2026-10-02" }, own);
    await runCommand("upsert_brand_approval", { brandId: brand.id, kind: "formula", ttbId: "F-1" }, own);
    await runCommand("upsert_brand_approval", { brandId: foreign.id, kind: "cola", ttbId: "99999999999999" }, other);
    for (const ctx of [brewer, own]) {
      const rows = await runCommand("list_brands", {}, ctx) as { id: string; colas: { ttb_id: string; approved_on: string | null }[] }[];
      expect(rows.map((b) => [b.id, b.colas.map(({ ttb_id, approved_on }) => ({ ttb_id, approved_on }))])).toEqual([[brand.id, [{ ttb_id: "00123456789012", approved_on: "2026-10-02" }]]]);
    }
  });
});

// #2732: a SKU keeps the name MGR gave it in step with its brand and format.
describe("renaming a brand or a format", () => {
  afterEach(closePgSessions);
  const save = (command: "upsert_brand" | "upsert_format", input: Record<string, unknown>) => runCommand(command, input, salesCtx) as Promise<{ id: string }>;
  const can = (name: string) => ({ name, basis: "packaged", packageType: "can", bblPerUnit: 0.004 });
  const sku = (brandId: string, formatId: string, name?: string) => runCommand("create_sku", { brandId, formatId, name }, salesCtx) as Promise<{ id: string }>;
  // What the brand page sends as `expected`, from the row it last read or got back from a save.
  const formOf = (row: object) => savedColumns(row as Database["public"]["Tables"]["brands"]["Row"], BRAND_COLUMNS);
  const namesOf = async (brandId: string) =>
    (await runCommand("list_skus", {}, salesCtx) as { name: string; brand_id: string }[]).filter(s => s.brand_id === brandId).map(s => s.name).sort();

  it("renames the brand's SKUs, except one with its own name, and leaves issued invoice lines alone", async () => {
    const [four, six, own] = [await save("upsert_format", can("Kite four-pack")), await save("upsert_format", can("Kite six-pack")), await save("upsert_format", can("Kite single"))];
    const brand = await save("upsert_brand", { name: "Copper Kiet" });
    const billed = await sku(brand.id, four.id);
    await sku(brand.id, six.id);
    await sku(brand.id, own.id, "Festival can");
    const { customerId } = await seedCustomer(salesCtx.breweryId);
    const invoice = await ins("invoices", { brewery_id: salesCtx.breweryId, customer_id: customerId, kind: "invoice", issued_on: "2026-09-01", due_on: "2026-10-01" });
    const line = await ins("invoice_lines", { brewery_id: salesCtx.breweryId, invoice_id: invoice.id, kind: "sku", sku_id: billed.id, qty: 1, unit_price_cents: 100, description: "Copper Kiet · Kite four-pack" });

    // Saving without a new name changes nothing.
    await save("upsert_brand", { id: brand.id, name: "Copper Kiet", abv: 5 });
    expect(await namesOf(brand.id)).toEqual(["Copper Kiet · Kite four-pack", "Copper Kiet · Kite six-pack", "Festival can"]);
    await save("upsert_brand", { id: brand.id, name: "Copper Kite", abv: 5 });
    expect(await namesOf(brand.id)).toEqual(["Copper Kite · Kite four-pack", "Copper Kite · Kite six-pack", "Festival can"]);
    expect((await admin.from("invoice_lines").select("description").eq("id", line.id).single().throwOnError()).data).toEqual({ description: "Copper Kiet · Kite four-pack" });
  });

  it("renames the format's SKUs under every brand", async () => {
    const [format, other] = [await save("upsert_format", can("Case")), await save("upsert_format", can("Tray"))];
    const [amber, brown] = [await save("upsert_brand", { name: "Rename Amber" }), await save("upsert_brand", { name: "Rename Brown" })];
    for (const brand of [amber, brown]) for (const f of [format, other]) await sku(brand.id, f.id);
    await save("upsert_format", { id: format.id, ...can("16 oz case") });
    expect(await namesOf(amber.id)).toEqual(["Rename Amber · 16 oz case", "Rename Amber · Tray"]);
    expect(await namesOf(brown.id)).toEqual(["Rename Brown · 16 oz case", "Rename Brown · Tray"]);
  });

  it("does not make the person's next save of a renamed beer look outdated, but still refuses a coworker's older page", async () => {
    const [format, brand] = [await save("upsert_format", can("Next case")), await save("upsert_brand", { name: "Next Kiet" })];
    await sku(brand.id, format.id);
    const open = formOf(brand);
    const renamed = await save("upsert_brand", { id: brand.id, name: "Next Kite", expected: open });
    await save("upsert_format", { id: format.id, ...can("Next tray") });
    await save("upsert_brand", { id: brand.id, name: "Next Kite", abv: 5, expected: formOf(renamed) });
    await expect(save("upsert_brand", { id: brand.id, name: "Next Kiet", expected: open })).rejects.toThrow("This brand was changed after you opened it");
    expect(await namesOf(brand.id)).toEqual(["Next Kite · Next tray"]);
  });

  it("renames the SKU of a package built from smaller ones and keeps its can count", async () => {
    const [four, brand] = [await save("upsert_format", { ...can("Built four"), unitsPerCase: 4 }), await save("upsert_brand", { name: "Built Kite" })];
    const built = await runCommand("create_composed_format", { name: "Built case", packageType: "can", components: [{ childFormatId: four.id, qty: 6 }] }, salesCtx) as { id: string };
    await sku(brand.id, built.id);
    await save("upsert_format", { id: built.id, name: "Built tray", basis: "packaged", packageType: "can", unitsPerCase: 24 });
    expect(await namesOf(brand.id)).toEqual(["Built Kite · Built tray"]);
    expect((await admin.from("formats").select("units_per_case, bbl_per_unit").eq("id", built.id).single().throwOnError()).data).toEqual({ units_per_case: 24, bbl_per_unit: null });
  });

  it("refuses a rename while an order holds one of the SKUs, so the two cannot deadlock, and saves it on a retry", async () => {
    const [format, brand] = [await save("upsert_format", can("Held case")), await save("upsert_brand", { name: "Held Kiet" })];
    const { id } = await sku(brand.id, format.id);
    const order = await pgSession();
    await order.query("begin");
    await order.query("select 1 from public.skus where id = $1 for update", [id]);
    const busy = { message: "Another change is using these packages. Nothing was saved. Save again.", status: 409 };
    await expect(save("upsert_brand", { id: brand.id, name: "Held Kite" })).rejects.toMatchObject(busy);
    await expect(save("upsert_format", { id: format.id, ...can("Held tray") })).rejects.toMatchObject(busy);
    await order.query("commit");
    await save("upsert_brand", { id: brand.id, name: "Held Kite" });
    await save("upsert_format", { id: format.id, ...can("Held tray") });
    expect(await namesOf(brand.id)).toEqual(["Held Kite · Held tray"]);
  });

  it("gives a SKU created during a rename the new name", async () => {
    const [format, brand] = [await save("upsert_format", can("Late case")), await save("upsert_brand", { name: "Late Kiet" })];
    const [rename, create, observer] = [await staffSession(salesCtx.userId), await staffSession(salesCtx.userId), await pgSession()];
    await rename.query("select public.upsert_brand($1,$2,'Late Kite',null,null,null,null,null,null,gen_random_uuid())", [salesCtx.breweryId, brand.id]);
    const { pid } = (await create.query("select pg_backend_pid() as pid")).rows[0];
    const waiting = create.query("select public.create_sku($1,$2,$3,null,null,gen_random_uuid())", [salesCtx.breweryId, brand.id, format.id]);
    await expect.poll(async () => (await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type, { timeout: 3000 }).toBe("Lock");
    await rename.query("commit");
    await waiting;
    await create.query("commit");
    expect(await namesOf(brand.id)).toEqual(["Late Kite · Late case"]);
  });
});

describe("update_sku portalFromStock", () => {
  it("keeps Orderable from stock when omitted and turns it off with false", async () => {
    const cat = await seedCatalog(salesCtx.breweryId, { product: "Portal Toggle", sku: "Portal Toggle case" });
    type Sku = { portal_from_stock: boolean; active: boolean };
    expect(await runCommand("update_sku", { skuId: cat.skuId, active: true }, salesCtx)).toMatchObject<Partial<Sku>>({ portal_from_stock: true });
    expect(await runCommand("update_sku", { skuId: cat.skuId, active: true, portalFromStock: false }, salesCtx)).toMatchObject<Partial<Sku>>({ portal_from_stock: false });
    // Omitted keeps it off, and the SKU stays active for staff orders.
    expect(await runCommand("update_sku", { skuId: cat.skuId, active: true }, salesCtx)).toMatchObject<Partial<Sku>>({ portal_from_stock: false, active: true });
  });
});

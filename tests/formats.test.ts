import { rawDatabase } from "./raw-database";
// tests/formats.test.ts — a format is the physical shape and the only place
// bbl_per_unit is typed (schema §16.2); packaged formats hold stock, poured
// ones belong to a price group, carry ounces, and hold none.
import pg from "pg";
import { describe, it, expect, beforeAll } from "vitest";
import { admin, closePgSessions, insertFixture, makeBrewery, makeStaffCtx, pgSession, seedLocation, seedMaterial, staffSession, DB } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let ctx: Ctx;
beforeAll(async () => { ctx = await makeStaffCtx((await makeBrewery()).id, "admin"); });

describe("formats", () => {
  it("an atomic packaged format stores bbl_per_unit; a poured format does not; packaged names are unique per brewery", async () => {
    const half = await runCommand("upsert_format", {
      name: "½ bbl keg", basis: "packaged", packageType: "keg", kegSize: "half_bbl", bblPerUnit: 0.5,
    }, ctx) as { id: string; bbl_per_unit: string };
    expect(Number(half.bbl_per_unit)).toBe(0.5);
    const group = await runCommand("upsert_price_group", { name: "1", position: 1 }, ctx) as { id: string };
    const pint = await runCommand("upsert_format", { name: "16 oz pour", basis: "poured", priceGroupId: group.id, ounces: 16 }, ctx) as { id: string; bbl_per_unit: string | null };
    expect(pint.bbl_per_unit).toBeNull();
    // packaged with a typed volume must be positive; poured must not carry one
    await expect(runCommand("upsert_format", { name: "bad", basis: "poured", priceGroupId: group.id, ounces: 16, bblPerUnit: 0.01 }, ctx)).rejects.toBeTruthy();
    // upsert by id renames in place
    const renamed = await runCommand("upsert_format", { id: half.id, name: "½ bbl", basis: "packaged", packageType: "keg", kegSize: "half_bbl", bblPerUnit: 0.5 }, ctx) as { id: string; name: string };
    expect(renamed).toMatchObject({ id: half.id, name: "½ bbl" });
    const list = await runCommand("list_formats", {}, ctx) as { name: string; basis: string }[];
    expect(list.map((f) => f.name).sort()).toEqual(["16 oz pour", "½ bbl"].sort());
    const sales = await makeStaffCtx(ctx.breweryId, "warehouse");
    await expect(runCommand("upsert_format", { name: "x", basis: "poured", priceGroupId: group.id, ounces: 16 }, sales)).rejects.toMatchObject({ code: "permission_denied" });
  });

  // #470: packaged → poured was guarded; poured → packaged orphaned POS rows.
  it("a poured format mapped to a POS item stays poured; an unused one may switch", async () => {
    const group = await runCommand("upsert_price_group", { name: "Mapped pour group", position: 2 }, ctx) as { id: string };
    const mapped = await runCommand("upsert_format", { name: "Mapped pint", basis: "poured", priceGroupId: group.id, ounces: 16 }, ctx) as { id: string };
    const connection = await admin.from("pos_connections").insert({
      brewery_id: ctx.breweryId, merchant_id: `merchant-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
    }).select("id").single();
    expect(connection.error).toBeNull();
    expect((await admin.from("pos_item_mappings").insert({
      brewery_id: ctx.breweryId, connection_id: connection.data!.id, external_item_id: "pint-variation", format_id: mapped.id,
    })).error).toBeNull();
    await expect(runCommand("upsert_format", { id: mapped.id, name: "Mapped pint", basis: "packaged", packageType: "can", bblPerUnit: 0.004 }, ctx))
      .rejects.toThrow(/must stay poured/);
    const unused = await runCommand("upsert_format", { name: "Unused pint", basis: "poured", priceGroupId: group.id, ounces: 16 }, ctx) as { id: string };
    const switched = await runCommand("upsert_format", { id: unused.id, name: "Unused can", basis: "packaged", packageType: "can", bblPerUnit: 0.004 }, ctx) as { basis: string };
    expect(switched.basis).toBe("packaged");
  });

  // #632: readers compute from bbl_per_unit, units_per_case and ounces at read
  // time (plans, order estimates, repack, pour math), so an in-use format keeps them.
  it("a format in use keeps its volume fields; a rename saves; an unused format changes freely", async () => {
    const can = { basis: "packaged", packageType: "can" } as const;
    const skuFormat = await runCommand("upsert_format", { ...can, name: "Volume SKU can", bblPerUnit: 0.004 }, ctx) as { id: string };
    const { data: brand } = await admin.from("brands").insert({ brewery_id: ctx.breweryId, name: "Volume IPA" }).select("id").single();
    await runCommand("create_sku", { brandId: brand!.id, formatId: skuFormat.id }, ctx);
    await expect(runCommand("upsert_format", { ...can, id: skuFormat.id, name: "Volume SKU can", bblPerUnit: 0.005 }, ctx))
      .rejects.toThrow(/in use.*cannot change/);
    const renamed = await runCommand("upsert_format", { ...can, id: skuFormat.id, name: "Renamed SKU can", bblPerUnit: 0.004 }, ctx) as { name: string; bbl_per_unit: string };
    expect(renamed).toMatchObject({ name: "Renamed SKU can" });
    expect(Number(renamed.bbl_per_unit)).toBe(0.004);

    const child = await runCommand("upsert_format", { ...can, name: "Volume child case", bblPerUnit: 0.09677419, unitsPerCase: 24 }, ctx) as { id: string };
    const parent = await runCommand("upsert_format", { ...can, name: "Volume pallet" }, ctx) as { id: string };
    await runCommand("replace_format_components", { formatId: parent.id, components: [{ childFormatId: child.id, qty: 2 }] }, ctx);
    await expect(runCommand("upsert_format", { ...can, id: child.id, name: "Volume child case", bblPerUnit: 0.09677419, unitsPerCase: 12 }, ctx))
      .rejects.toThrow(/in use.*cannot change/);

    const pourGroup = await runCommand("upsert_price_group", { name: "Volume pour group", position: 3 }, ctx) as { id: string };
    const pour = { basis: "poured", priceGroupId: pourGroup.id } as const;
    const pint = await runCommand("upsert_format", { ...pour, name: "Volume pint", ounces: 16 }, ctx) as { id: string };
    // one POS connection per brewery; the #470 test above may have made it
    const existing = await admin.from("pos_connections").select("id").eq("brewery_id", ctx.breweryId).maybeSingle();
    const connectionId = existing.data?.id ?? (await admin.from("pos_connections").insert({
      brewery_id: ctx.breweryId, merchant_id: `merchant-${crypto.randomUUID()}`, state: "connected", credential_version: 1,
    }).select("id").single()).data!.id;
    expect((await admin.from("pos_item_mappings").insert({
      brewery_id: ctx.breweryId, connection_id: connectionId, external_item_id: "volume-pint", format_id: pint.id,
    })).error).toBeNull();
    await expect(runCommand("upsert_format", { ...pour, id: pint.id, name: "Volume pint", ounces: 20 }, ctx))
      .rejects.toThrow(/in use.*cannot change/);

    const loose = await runCommand("upsert_format", { ...can, name: "Volume loose case", bblPerUnit: 0.004, unitsPerCase: 24 }, ctx) as { id: string };
    const changed = await runCommand("upsert_format", { ...can, id: loose.id, name: "Volume loose case", bblPerUnit: 0.005, unitsPerCase: 12 }, ctx) as { bbl_per_unit: string; units_per_case: number };
    expect([Number(changed.bbl_per_unit), changed.units_per_case]).toEqual([0.005, 12]);
    const loosePint = await runCommand("upsert_format", { ...pour, name: "Volume loose pint", ounces: 16 }, ctx) as { id: string };
    const poured = await runCommand("upsert_format", { ...pour, id: loosePint.id, name: "Volume loose pint", ounces: 20 }, ctx) as { ounces: string };
    expect(Number(poured.ounces)).toBe(20);
  });

  // A pour's prices, menu lines and Square variations are all filed under its
  // group; moving it would strand them, so a pour stays on the group it was made on.
  it("a pour cannot move to another price group", async () => {
    const from = await runCommand("upsert_price_group", { name: "Move from", position: 4 }, ctx) as { id: string };
    const to = await runCommand("upsert_price_group", { name: "Move to", position: 5 }, ctx) as { id: string };
    const pint = await runCommand("upsert_format", { basis: "poured", priceGroupId: from.id, name: "Moving pint", ounces: 16 }, ctx) as { id: string };
    await expect(runCommand("upsert_format", { id: pint.id, basis: "poured", priceGroupId: to.id, name: "Moving pint", ounces: 16 }, ctx))
      .rejects.toThrow(/cannot move to another price group/);
    const renamed = await runCommand("upsert_format", { id: pint.id, basis: "poured", priceGroupId: from.id, name: "Staying pint", ounces: 16 }, ctx) as { name: string };
    expect(renamed.name).toBe("Staying pint");
  });
});

describe("format_components", () => {
  it("a case of six four-packs derives 6 × child bbl; a movement freezes that volume; cycles and second levels are rejected", async () => {
    const four = await runCommand("upsert_format", { name: "4pk 16oz", basis: "packaged", packageType: "can", bblPerUnit: 0.002 }, ctx) as { id: string };
    const caseFmt = await runCommand("upsert_format", { name: "case 24×16oz", basis: "packaged", packageType: "can" }, ctx) as { id: string };
    const { data: brand } = await admin.from("brands").insert({ brewery_id: ctx.breweryId, name: "Comp IPA" }).select("id").single();
    await expect(runCommand("create_sku", { brandId: brand!.id, formatId: caseFmt.id }, ctx)).rejects.toThrow(/no volume/);
    const derived = await runCommand("replace_format_components", { formatId: caseFmt.id, components: [{ childFormatId: four.id, qty: 6 }] }, ctx) as { bbl_per_unit: string; composed: boolean };
    expect(Number(derived.bbl_per_unit)).toBeCloseTo(0.012, 6);
    expect(derived.composed).toBe(true);
    const listed = await runCommand("list_formats", { basis: "packaged" }, ctx) as { id: string; bbl_per_unit: number | null; effective_bbl_per_unit: number | null; components: { child_format_id: string; qty: number }[] }[];
    const composed = listed.find(format => format.id === caseFmt.id)!;
    expect(composed.bbl_per_unit).toBeNull();
    expect(Number(composed.effective_bbl_per_unit)).toBeCloseTo(0.012, 6);
    expect(composed.components).toEqual([expect.objectContaining({ child_format_id: four.id, qty: 6 })]);
    const sku = await runCommand("create_sku", { brandId: brand!.id, formatId: caseFmt.id }, ctx) as { id: string };
    const { id: locId, binId } = await seedLocation(ctx.breweryId, { name: "Comp WH" });
    const [mv] = insertFixture<{ bbl: number }>("inventory_movements", { brewery_id: ctx.breweryId, sku_id: sku.id, location_id: locId, bin_id: binId, qty: 10, type: "opening_balance", created_by: ctx.userId });
    expect(Number(mv.bbl)).toBeCloseTo(0.12, 6);
    await expect(runCommand("replace_format_components", { formatId: four.id, components: [{ childFormatId: caseFmt.id, qty: 1 }] }, ctx)).rejects.toThrow(/cycle|one level|derives/i);
    await expect(runCommand("replace_format_components", { formatId: caseFmt.id, components: [{ childFormatId: caseFmt.id, qty: 1 }] }, ctx)).rejects.toThrow(/cycle|one level/i);
  });

  it("keeps an in-use derived volume through replacements, clears, and volume-source edits", async () => {
    const child = await runCommand("upsert_format", { name: "Locked contents child", basis: "packaged", packageType: "can", bblPerUnit: 0.002 }, ctx) as { id: string };
    const replacement = await runCommand("upsert_format", { name: "Locked contents replacement", basis: "packaged", packageType: "can", bblPerUnit: 0.004 }, ctx) as { id: string };
    const parent = await runCommand("create_composed_format", { name: "Locked contents parent", packageType: "can", components: [{ childFormatId: child.id, qty: 6 }] }, ctx) as { id: string };
    const { data: brand } = await admin.from("brands").insert({ brewery_id: ctx.breweryId, name: "Locked contents beer" }).select("id").single().throwOnError();
    const sku = await runCommand("create_sku", { brandId: brand.id, formatId: parent.id }, ctx) as { id: string };
    await runCommand("update_sku", { skuId: sku.id, active: false }, ctx);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const equal = { formatId: parent.id, components: [{ childFormatId: replacement.id, qty: 3 }] };
    const saved = await runCommand("replace_format_components", equal, ctx, execution);
    expect(saved).toMatchObject({ composed: true, bbl_per_unit: 0.012 });
    expect(await runCommand("replace_format_components", equal, ctx, execution)).toEqual(saved);

    for (const components of [[], [{ childFormatId: replacement.id, qty: 4 }], [{ childFormatId: replacement.id, qty: 3.000001 }]]) {
      await expect(runCommand("replace_format_components", { formatId: parent.id, components }, ctx))
        .rejects.toThrow(/in use.*derived volume cannot change/);
    }
    await expect(runCommand("upsert_format", { id: parent.id, name: "Locked contents parent", basis: "packaged", packageType: "can", bblPerUnit: 0.012 }, ctx))
      .rejects.toThrow(/in use.*cannot change/);
    await expect(runCommand("upsert_format", { id: replacement.id, name: "Locked contents replacement", basis: "packaged", packageType: "can", bblPerUnit: 0.005 }, ctx))
      .rejects.toThrow(/in use.*cannot change/);
    expect(await runCommand("get_format_composition", { formatId: parent.id }, ctx)).toMatchObject({
      components: [{ child_format_id: replacement.id, qty: 3 }],
    });
    expect((await ctx.db.from("format_volumes").select("bbl_per_unit").eq("id", parent.id).single()).data)
      .toEqual({ bbl_per_unit: 0.012 });
  });

  it("accepts the first derived volume after packaging materials are assigned, then locks it", async () => {
    const child = await runCommand("upsert_format", { name: "First fill child", basis: "packaged", packageType: "can", bblPerUnit: 0.002 }, ctx) as { id: string };
    const parent = await runCommand("upsert_format", { name: "First fill case", basis: "packaged", packageType: "can" }, ctx) as { id: string };
    const material = await seedMaterial(ctx.breweryId, { name: "First fill tray", category: "packaging", uom: "each" });
    await runCommand("replace_format_bom", { formatId: parent.id, lines: [{ materialId: material, qtyPerUnit: 1 }] }, ctx);
    await expect(runCommand("replace_format_components", { formatId: parent.id, components: [{ childFormatId: child.id, qty: 6 }] }, ctx))
      .resolves.toMatchObject({ bbl_per_unit: 0.012 });
    await expect(runCommand("replace_format_components", { formatId: parent.id, components: [] }, ctx)).rejects.toThrow(/in use/);
  });

  it("allows unused contents to change, but packaging materials also lock their derived volume", async () => {
    const child = await runCommand("upsert_format", { name: "Unused contents child", basis: "packaged", packageType: "can", bblPerUnit: 0.002 }, ctx) as { id: string };
    const parent = await runCommand("create_composed_format", { name: "Unused contents parent", packageType: "can", components: [{ childFormatId: child.id, qty: 6 }] }, ctx) as { id: string };
    expect(await runCommand("replace_format_components", { formatId: parent.id, components: [{ childFormatId: child.id, qty: 5 }] }, ctx))
      .toMatchObject({ bbl_per_unit: 0.01 });
    const material = await seedMaterial(ctx.breweryId, { name: "Contents lock tray", category: "packaging", uom: "each" });
    await runCommand("replace_format_bom", { formatId: parent.id, lines: [{ materialId: material, qtyPerUnit: 1 }] }, ctx);
    await expect(runCommand("replace_format_components", { formatId: parent.id, components: [] }, ctx))
      .rejects.toThrow(/in use.*cannot change/);
    await runCommand("replace_format_bom", { formatId: parent.id, lines: [] }, ctx);
    expect(await runCommand("replace_format_components", { formatId: parent.id, components: [] }, ctx))
      .toMatchObject({ composed: false, bbl_per_unit: null });
  });

  it("counts a composed package's cans from its contents, unknown while a child has no count, and locks the count once sold", async () => {
    const pack = async (name: string, bblPerUnit: number, unitsPerCase?: number) => (await runCommand("upsert_format", { name, basis: "packaged", packageType: "can", bblPerUnit, unitsPerCase }, ctx) as { id: string }).id;
    const [four, eight, wide, uncounted] = [await pack("Counted 4", 0.016, 4), await pack("Counted 8", 0.032, 8), await pack("Counted 2 wide", 0.016, 2), await pack("Uncounted", 0.016)];
    const parent = await runCommand("create_composed_format", { name: "Counted case", packageType: "can", components: [{ childFormatId: four, qty: 6 }] }, ctx) as { id: string; units_per_case: number | null };
    expect(parent.units_per_case).toBe(24);
    const contents = async (components: { childFormatId: string; qty: number }[]) => {
      await runCommand("replace_format_components", { formatId: parent.id, components }, ctx);
      return (await admin.from("formats").select("units_per_case").eq("id", parent.id).single().throwOnError()).data.units_per_case;
    };
    expect(await contents([{ childFormatId: four, qty: 2 }, { childFormatId: eight, qty: 1 }])).toBe(16);
    expect(await contents([{ childFormatId: four, qty: 2 }, { childFormatId: uncounted, qty: 1 }])).toBeNull();
    expect(await contents([{ childFormatId: four, qty: 0.3 }])).toBeNull(); // 1.2 cans is no can count.
    expect(await contents([])).toBeNull();
    // Selling it with an unknown count still lets the count be filled in, once.
    await contents([{ childFormatId: uncounted, qty: 6 }]);
    const { data: brand } = await admin.from("brands").insert({ brewery_id: ctx.breweryId, name: "Counted beer" }).select("id").single().throwOnError();
    await runCommand("create_sku", { brandId: brand.id, formatId: parent.id }, ctx);
    expect(await contents([{ childFormatId: four, qty: 6 }])).toBe(24);
    expect(await contents([{ childFormatId: eight, qty: 3 }])).toBe(24);
    await expect(contents([{ childFormatId: wide, qty: 6 }])).rejects.toThrow(/in use.*containers per package cannot change/);
  });

  it("a case with its own volume composes when that volume is its contents' total; a mismatch is refused", async () => {
    const four = await runCommand("upsert_format", { name: "Typed four pack", basis: "packaged", packageType: "can", bblPerUnit: 0.01612903, unitsPerCase: 4 }, ctx) as { id: string };
    const caseFmt = await runCommand("upsert_format", { name: "Typed case", basis: "packaged", packageType: "can", bblPerUnit: 0.09677419, unitsPerCase: 24 }, ctx) as { id: string };
    const { data: brand } = await admin.from("brands").insert({ brewery_id: ctx.breweryId, name: "Typed composition beer" }).select("id").single().throwOnError();
    await runCommand("create_sku", { brandId: brand.id, formatId: caseFmt.id }, ctx);
    await expect(runCommand("replace_format_components", { formatId: caseFmt.id, components: [{ childFormatId: four.id, qty: 5 }] }, ctx)).rejects.toThrow(/volume/i);
    const composed = await runCommand("replace_format_components", { formatId: caseFmt.id, components: [{ childFormatId: four.id, qty: 6 }] }, ctx) as { bbl_per_unit: string; composed: boolean };
    expect(Number(composed.bbl_per_unit)).toBe(0.09677419);
    expect(composed.composed).toBe(true);
    // A typed volume keeps its typed count.
    expect((await admin.from("formats").select("units_per_case").eq("id", caseFmt.id).single()).data).toEqual({ units_per_case: 24 });
    expect(await runCommand("replace_format_components", { formatId: caseFmt.id, components: [] }, ctx))
      .toMatchObject({ composed: false, bbl_per_unit: 0.09677419 });
  });
});

it.each(["sku", "contents"] as const)("serializes %s first against concurrent contents clearing or SKU creation", async first => {
  const child = await runCommand("upsert_format", { name: `Concurrent contents child ${first}`, basis: "packaged", packageType: "can", bblPerUnit: 0.002 }, ctx) as { id: string };
  const parent = await runCommand("create_composed_format", { name: `Concurrent contents parent ${first}`, packageType: "can", components: [{ childFormatId: child.id, qty: 6 }] }, ctx) as { id: string };
  const { data: brand } = await admin.from("brands").insert({ brewery_id: ctx.breweryId, name: `Concurrent contents beer ${first}` }).select("id").single().throwOnError();
  const skuQuery = "select create_sku($1,$2,$3,null,null,$4) as result";
  const contentsQuery = "select replace_format_components($1,$2,'[]'::jsonb,$3) as result";
  const skuArgs = [ctx.breweryId, brand.id, parent.id, crypto.randomUUID()];
  const contentsArgs = [ctx.breweryId, parent.id, crypto.randomUUID()];
  try {
    const winner = await staffSession(ctx.userId);
    const waiter = await staffSession(ctx.userId);
    const observer = await pgSession();
    await winner.query(first === "sku" ? skuQuery : contentsQuery, first === "sku" ? skuArgs : contentsArgs);
    const pid = (await waiter.query("select pg_backend_pid() as pid")).rows[0].pid;
    const pending = waiter.query(first === "sku" ? contentsQuery : skuQuery, first === "sku" ? contentsArgs : skuArgs)
      .then(() => null, (error: Error) => error);
    await expect.poll(async () => (await observer.query(
      "select cardinality(pg_blocking_pids($1)) > 0 as blocked", [pid],
    )).rows[0].blocked).toBe(true);
    await winner.query("commit");
    const error = await pending;
    expect(error?.message).toMatch(first === "sku" ? /in use.*cannot change/ : /no volume/);
    await waiter.query("rollback");
    expect((await ctx.db.from("format_volumes").select("bbl_per_unit").eq("id", parent.id).single()).data)
      .toEqual({ bbl_per_unit: first === "sku" ? 0.012 : null });
    expect((await ctx.db.from("skus").select("brand_id").eq("format_id", parent.id)).data)
      .toEqual(first === "sku" ? [{ brand_id: brand.id }] : []);
  } finally {
    await closePgSessions();
  }
});

describe("format_bom", () => {
  it("replace_format_bom writes the format's bill with on_break; sku_bom is gone", async () => {
    const fmt = await runCommand("upsert_format", { name: "BOM case", basis: "packaged", packageType: "can", bblPerUnit: 0.012 }, ctx) as { id: string };
    const mat = async (name: string) => (await admin.from("materials").insert({ brewery_id: ctx.breweryId, name, category: "packaging" as const, base_uom: "each" as const, purchase_uom: "each" as const, lot_tracked: false }).select("id").single()).data!.id as string;
    const tray = await mat("case tray"); const paktech = await mat("PakTech");
    const out = await runCommand("replace_format_bom", { formatId: fmt.id, lines: [{ materialId: tray, qtyPerUnit: 1, onBreak: "return_to_stock" }, { materialId: paktech, qtyPerUnit: 6 }] }, ctx) as { lines: { material_id: string; on_break: string }[] };
    expect(out.lines.map((l) => [l.material_id, l.on_break]).sort()).toEqual([[paktech, "consumed"], [tray, "return_to_stock"]].sort());
    const { error } = await rawDatabase(admin).from("sku_bom").select("*").limit(1);
    expect(error?.code).toBe("PGRST205");
  });
});

describe("format editing detail", () => {
  it("distinguishes an unused package from a brand actively selling it", async () => {
    const sales = await makeStaffCtx(ctx.breweryId, "sales");
    const format = await runCommand("upsert_format", { name: "Active check", basis: "packaged", packageType: "can", bblPerUnit: 0.05 }, sales) as { id: string };
    const usage = () => runCommand("get_format_composition", { formatId: format.id }, sales);
    expect(await usage()).toMatchObject({ hasActiveSku: false });
    const brand = await runCommand("upsert_brand", { name: "Active check lager" }, sales) as { id: string };
    const sku = await runCommand("create_sku", { brandId: brand.id, formatId: format.id }, sales) as { id: string };
    expect(await usage()).toMatchObject({ hasActiveSku: true });
    await runCommand("update_sku", { skuId: sku.id, active: false }, sales);
    expect(await usage()).toMatchObject({ hasActiveSku: false });
  });

  it("loads complete replacement sets and minimal material options for Sales, with tenant and role boundaries", async () => {
    const child = await runCommand("upsert_format", { name: "Detail can", basis: "packaged", packageType: "can", bblPerUnit: 0.004 }, ctx) as { id: string };
    const parent = await runCommand("upsert_format", { name: "Detail case", basis: "packaged", packageType: "can" }, ctx) as { id: string };
    const { data: material, error } = await admin.from("materials").insert({ brewery_id: ctx.breweryId, name: "Detail tray", category: "packaging" as const, base_uom: "each" as const, purchase_uom: "each" as const, lot_tracked: false, active: false }).select("id").single();
    expect(error).toBeNull();
    await runCommand("replace_format_components", { formatId: parent.id, components: [{ childFormatId: child.id, qty: 24 }] }, ctx);
    await runCommand("replace_format_bom", { formatId: parent.id, lines: [{ materialId: material!.id, qtyPerUnit: 1, onBreak: "return_to_stock" }] }, ctx);
    const sales = await makeStaffCtx(ctx.breweryId, "sales");
    const detail = await runCommand("get_format_composition", { formatId: parent.id }, sales) as { format: { id: string }; components: { child_format_id: string; qty: number }[]; lines: { material_id: string; qty_per_unit: number; on_break: string }[]; materials: Record<string, unknown>[]; usedAsChild: boolean };
    expect(detail.format.id).toBe(parent.id);
    expect(detail.components).toEqual([{ child_format_id: child.id, qty: 24 }]);
    expect(detail.lines).toEqual([{ material_id: material!.id, qty_per_unit: 1, on_break: "return_to_stock" }]);
    expect(detail.materials.find((m) => m.id === material!.id)).toEqual({ id: material!.id, name: "Detail tray", base_uom: "each", active: false });
    expect(detail.usedAsChild).toBe(false);
    expect(await runCommand("get_format_composition", { formatId: child.id }, sales)).toMatchObject({ usedAsChild: true });
    await expect(runCommand("list_materials", {}, sales)).rejects.toMatchObject({ code: "permission_denied" });
    const warehouse = await makeStaffCtx(ctx.breweryId, "warehouse");
    await expect(runCommand("get_format_composition", { formatId: parent.id }, warehouse)).resolves.toMatchObject({ format: { id: parent.id } });
    const outsider = await makeStaffCtx((await makeBrewery()).id, "admin");
    await expect(runCommand("get_format_composition", { formatId: parent.id }, outsider)).rejects.toMatchObject({ code: "not_found" });
    await expect(runCommand("get_format_composition", { formatId: parent.id }, { ...sales, roles: ["brewer"] })).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("get_format_composition", { formatId: parent.id }, { ...sales, roles: ["customer"] })).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runCommand("get_format_composition", { formatId: "bad" }, sales)).rejects.toMatchObject({ code: "invalid_input" });
    await runCommand("replace_format_bom", { formatId: parent.id, lines: [] }, sales);
    await runCommand("replace_format_components", { formatId: parent.id, components: [] }, sales);
    await expect(runCommand("get_format_composition", { formatId: parent.id }, sales)).resolves.toMatchObject({ components: [], lines: [] });
  });
});

describe("large format replacement sets", () => {
  it("loads and saves every component, BOM line, and option beyond the API row cap", async () => {
    const large = await makeStaffCtx((await makeBrewery()).id, "admin");
    const parent = await runCommand("upsert_format", { name: "Large case", basis: "packaged", packageType: "can" }, large) as { id: string };
    const children = Array.from({ length: 1001 }, (_, n) => ({ id: crypto.randomUUID(), brewery_id: large.breweryId, name: `Child ${n.toString().padStart(4, "0")}`, basis: "packaged" as const, package_type: "can" as const, bbl_per_unit: 0.001 }));
    const materials = children.map((_, n) => ({ id: crypto.randomUUID(), brewery_id: large.breweryId, name: `Material ${n.toString().padStart(4, "0")}`, category: "packaging" as const, base_uom: "each" as const, purchase_uom: "each" as const, lot_tracked: false }));
    expect((await admin.from("formats").insert(children)).error).toBeNull();
    expect((await admin.from("materials").insert(materials)).error).toBeNull();
    expect((await admin.from("format_components").insert(children.map((c) => ({ brewery_id: large.breweryId, parent_format_id: parent.id, child_format_id: c.id, qty: 1 })))).error).toBeNull();
    expect((await admin.from("format_bom").insert(materials.map((m) => ({ brewery_id: large.breweryId, format_id: parent.id, material_id: m.id, qty_per_unit: 1, on_break: "return_to_stock" })))).error).toBeNull();
    type LargeDetail = { components: { child_format_id: string; qty: number }[]; lines: { material_id: string; qty_per_unit: number; on_break: string }[]; formats: { id: string }[]; materials: { id: string }[] };
    const detail = await runCommand("get_format_composition", { formatId: parent.id }, large) as LargeDetail;
    expect(detail.components).toHaveLength(1001);
    expect(detail.lines).toHaveLength(1001);
    expect(detail.formats).toHaveLength(1002);
    expect(detail.materials).toHaveLength(1001);
    expect(new Set(detail.formats.map((f) => f.id))).toEqual(new Set([parent.id, ...children.map((c) => c.id)]));
    expect(new Set(detail.materials.map((m) => m.id))).toEqual(new Set(materials.map((m) => m.id)));
    await runCommand("replace_format_components", { formatId: parent.id, components: detail.components.map((c) => ({ childFormatId: c.child_format_id, qty: c.qty })) }, large);
    await runCommand("replace_format_bom", { formatId: parent.id, lines: detail.lines.map((l) => ({ materialId: l.material_id, qtyPerUnit: l.qty_per_unit, onBreak: l.on_break })) }, large);
    const reloaded = await runCommand("get_format_composition", { formatId: parent.id }, large) as LargeDetail;
    expect(reloaded.components).toEqual(detail.components);
    expect(reloaded.lines).toEqual(detail.lines);
  });
});

it("serializes complete BOM replacements, preserves replay, and rolls back invalid replacement", async () => {
  const fmt = await runCommand("upsert_format", { name: "Concurrent BOM", basis: "packaged", packageType: "can", bblPerUnit: 0.01 }, ctx) as { id: string };
  const materials = await Promise.all(["A", "B"].map(name => seedMaterial(ctx.breweryId, { name: `Concurrent ${name}`, category: "packaging", uom: "each" })));
  const clients = [new pg.Client({ connectionString: DB }), new pg.Client({ connectionString: DB }), new pg.Client({ connectionString: DB })];
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const args = materials.map((id, i) => [ctx.breweryId, fmt.id, JSON.stringify([{ material_id: id, qty_per_unit: 1 }]), ids[i]]);
  const query = "select replace_format_bom($1,$2,$3,$4) as result";
  try {
    await Promise.all(clients.map(c => c.connect()));
    for (const c of clients.slice(0, 2)) {
      await c.query("begin; set local role authenticated");
      await c.query("select set_config('request.jwt.claim.sub', $1, true)", [ctx.userId]);
    }
    const first = await clients[0].query(query, args[0]);
    const pid = (await clients[1].query("select pg_backend_pid() as pid")).rows[0].pid;
    const second = clients[1].query(query, args[1]);
    // Hold A uncommitted until B either blocks on it or finishes the old buggy RPC.
    await expect.poll(async () => (await clients[2].query("select query like 'select replace_format_bom%' and (state = 'idle in transaction' or wait_event_type = 'Lock') as reached from pg_stat_activity where pid=$1", [pid])).rows[0].reached).toBe(true);
    await clients[0].query("commit");
    await second;
    await clients[1].query("commit");
    expect((await ctx.db.from("format_bom").select("material_id").eq("format_id", fmt.id)).data).toEqual([{ material_id: materials[1] }]);
    await clients[0].query("begin; set local role authenticated");
    await clients[0].query("select set_config('request.jwt.claim.sub', $1, true)", [ctx.userId]);
    expect((await clients[0].query(query, args[0])).rows).toEqual(first.rows);
    await clients[0].query("commit");
    await expect(runCommand("replace_format_bom", { formatId: fmt.id, lines: [{ materialId: crypto.randomUUID(), qtyPerUnit: 1 }] }, ctx)).rejects.toBeTruthy();
    expect((await ctx.db.from("format_bom").select("material_id").eq("format_id", fmt.id)).data).toEqual([{ material_id: materials[1] }]);
  } finally {
    await Promise.all(clients.map(async c => { await c.query("rollback").catch(() => {}); await c.end(); }));
  }
});

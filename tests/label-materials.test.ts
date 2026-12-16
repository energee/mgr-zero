// Label items (docs/plans/label-orders.md, Task 6): a brewery names one label
// vendor and one price per 1,000 labels, and each brand gets its own "Label ·
// <brand>" packaging material the first time it has a can on an open
// packaging run. Runs are scheduled through the app's command; the label
// settings go straight to the RPC because its TypeScript caller gains the
// label arguments in a later task.
import { describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function fixture() {
  const brewery = await makeBrewery();
  const owner = await makeStaffCtx(brewery.id, "admin");
  const vendor = await admin.from("vendors").insert({ brewery_id: brewery.id, name: "Harbor Print" }).select("id").single();
  if (vendor.error) throw vendor.error;
  return { brewery, owner, vendorId: vendor.data.id as string };
}

function setLabel(f: Fixture, vendor: string | null, price: number | null, setLabel = true) {
  return f.owner.db.rpc("set_brewery_operating_defaults", {
    p_brewery: f.brewery.id, p_reading_due_hours: 36, p_request_id: crypto.randomUUID(),
    p_label_vendor: vendor, p_label_price_per_1000_cents: price, p_set_label: setLabel,
  });
}

async function saveLabel(f: Fixture, vendor: string | null, price: number | null) {
  const saved = await setLabel(f, vendor, price);
  expect(saved.error).toBeNull();
}

async function labelSettings(f: Fixture) {
  const row = await admin.from("breweries").select("label_vendor_id, label_price_per_1000_cents").eq("id", f.brewery.id).single();
  expect(row.error).toBeNull();
  return row.data;
}

async function scheduleRun(f: Fixture, catalog: { brandId: string; skuId: string }) {
  const plannedOn = sql("select current_date", true)[0];
  return await runCommand("schedule_packaging_run", {
    brandId: catalog.brandId, plannedOn, outputs: [{ skuId: catalog.skuId, qtyPlanned: 10 }],
  }, f.owner) as { id: string };
}

async function labelOf(brandId: string) {
  const brand = await admin.from("brands").select("label_material_id").eq("id", brandId).single();
  expect(brand.error).toBeNull();
  return brand.data?.label_material_id ?? null;
}

async function materials(f: Fixture) {
  const rows = await admin.from("materials").select("*").eq("brewery_id", f.brewery.id);
  expect(rows.error).toBeNull();
  return rows.data ?? [];
}

describe("label items on can runs", () => {
  it("makes no label item while the brewery has no label vendor", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBeNull();
    expect(await materials(f)).toEqual([]);
  });

  it("makes one label item per brand, priced per label from the price per 1,000", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    const labelId = await labelOf(lantern.brandId);
    const made = await materials(f);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      id: labelId, name: "Label · Lantern", category: "packaging", base_uom: "each", purchase_uom: "each",
      purchase_uom_factor: 1, default_vendor_id: f.vendorId, purchase_unit_cost_cents: 8.25,
    });

    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBe(labelId);
    expect(await materials(f)).toHaveLength(1);
  });

  it("still schedules when the label name is taken, giving the brand its own label item", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const first = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, first);
    const firstLabel = await labelOf(first.brandId);
    await runCommand("upsert_brand", { id: first.brandId, name: "Lantern Old" }, f.owner);
    const second = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case 2" });

    await scheduleRun(f, second);
    const secondLabel = await labelOf(second.brandId);
    expect(secondLabel).not.toBeNull();
    expect(secondLabel).not.toBe(firstLabel);
    const label = (await materials(f)).find((m) => m.id === secondLabel);
    expect(label?.name).toBe(`Label · Lantern · ${second.brandId.slice(0, 8)}`);
  });

  it("keeps a brand's label item after the label vendor is cleared", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    const labelId = await labelOf(lantern.brandId);
    await saveLabel(f, null, null);

    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBe(labelId);
    expect(await materials(f)).toHaveLength(1);
    // No entry point reads the return value yet; the label order (Task 7) will.
    expect(sql(`select private.ensure_brand_label('${f.brewery.id}', '${lantern.brandId}')`, true)).toEqual([labelId]);
  });

  it("makes no label item for a keg-only run", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const harbor = await seedCatalog(f.brewery.id, { product: "Harbor IV", sku: "Harbor IV keg", packageType: "keg", bblPerUnit: 0.5 });
    await scheduleRun(f, harbor);
    expect(await labelOf(harbor.brandId)).toBeNull();
    expect(await materials(f)).toEqual([]);
  });
});

describe("label settings", () => {
  it("backfills brands on open can runs when the label vendor is first set", async () => {
    const f = await fixture();
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    const harbor = await seedCatalog(f.brewery.id, { product: "Harbor IV", sku: "Harbor IV keg", packageType: "keg", bblPerUnit: 0.5 });
    const cancelled = await seedCatalog(f.brewery.id, { product: "Bird #3", sku: "Bird #3 case" });
    await scheduleRun(f, lantern);
    await scheduleRun(f, harbor);
    const run = await scheduleRun(f, cancelled);
    await runCommand("cancel_packaging_run", { runId: run.id }, f.owner);

    await saveLabel(f, f.vendorId, 8250);
    const labelId = await labelOf(lantern.brandId);
    expect(labelId).not.toBeNull();
    expect(await labelOf(harbor.brandId)).toBeNull();
    expect(await labelOf(cancelled.brandId)).toBeNull();
    expect((await materials(f)).map((m) => [m.id, m.name])).toEqual([[labelId, "Label · Lantern"]]);
  });

  it("refuses a label vendor with no label price", async () => {
    const f = await fixture();
    const refused = await setLabel(f, f.vendorId, null);
    expect(refused.error?.message).toBe("type the label price per 1,000 to set a label vendor");
    expect(await labelSettings(f)).toEqual({ label_vendor_id: null, label_price_per_1000_cents: null });
  });

  it("keeps both stored label values when a call does not set them", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const kept = await setLabel(f, null, 9000, false);
    expect(kept.error).toBeNull();
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48 }, f.owner);
    expect(await labelSettings(f)).toEqual({ label_vendor_id: f.vendorId, label_price_per_1000_cents: 8250 });
  });

  it("clears the label vendor, after which a can run makes no label item", async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    await saveLabel(f, null, null);
    expect(await labelSettings(f)).toEqual({ label_vendor_id: null, label_price_per_1000_cents: null });
    const lantern = await seedCatalog(f.brewery.id, { product: "Lantern", sku: "Lantern case" });
    await scheduleRun(f, lantern);
    expect(await labelOf(lantern.brandId)).toBeNull();
    expect(await materials(f)).toEqual([]);
  });
});

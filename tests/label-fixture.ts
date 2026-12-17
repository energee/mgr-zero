// Shared fixture for the label tests (tests/label-materials.test.ts,
// tests/label-orders.test.ts): a brewery with a label vendor, its label
// settings saved through set_brewery_operating_defaults, and Lantern's can
// formats, so a scheduled run of Cases makes and needs the brand's label.
import { expect } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

export type Fixture = Awaited<ReturnType<typeof withLabelVendor>>;

export async function fixture() {
  const brewery = await makeBrewery();
  return withLabelVendor(brewery, await makeStaffCtx(brewery.id, "admin"));
}

export async function withLabelVendor(brewery: { id: string }, owner: Ctx) {
  const vendor = await admin.from("vendors").insert({ brewery_id: brewery.id, name: "Harbor Print" }).select("id").single();
  if (vendor.error) throw vendor.error;
  return { brewery, owner, vendorId: vendor.data.id as string };
}

/** A quantity break: an order of `qty` labels or more costs `pricePer1000Cents` per 1,000. */
export type LabelBreak = { qty: number; pricePer1000Cents: number };

/** The label settings go straight to the RPC, so a test can send what the command would refuse (a vendor with no price) or set p_set_label false. Saving without a break removes any break. */
export function setLabel(f: Fixture, vendor: string | null, price: number | null, setLabel = true, labelBreak?: LabelBreak) {
  return f.owner.db.rpc("set_brewery_operating_defaults", {
    p_brewery: f.brewery.id, p_reading_due_hours: 36, p_request_id: crypto.randomUUID(),
    p_label_vendor: vendor, p_label_price_per_1000_cents: price, p_set_label: setLabel,
    ...(labelBreak && { p_label_break_qty: labelBreak.qty, p_label_break_price_per_1000_cents: labelBreak.pricePer1000Cents }),
  });
}

export async function saveLabel(f: Fixture, vendor: string | null, price: number | null, labelBreak?: LabelBreak) {
  const saved = await setLabel(f, vendor, price, true, labelBreak);
  expect(saved.error).toBeNull();
}

export async function labelOf(brandId: string) {
  const brand = await admin.from("brands").select("label_material_id").eq("id", brandId).single();
  expect(brand.error).toBeNull();
  return brand.data?.label_material_id ?? null;
}

/** A Four Pack of 4 cans and a Case of six Four Packs (24 cans) for the brand. */
export async function cans(f: Fixture, brandId: string) {
  const fourPack = await ins("formats", { brewery_id: f.brewery.id, name: "Four Pack", basis: "packaged", package_type: "can", units_per_case: 4, bbl_per_unit: 0.016 });
  const casePack = await ins("formats", { brewery_id: f.brewery.id, name: "Case", basis: "packaged", package_type: "can", units_per_case: 24 });
  const component = await admin.from("format_components").insert({ brewery_id: f.brewery.id, parent_format_id: casePack.id, child_format_id: fourPack.id, qty: 6 });
  if (component.error) throw component.error;
  const caseSku = await ins("skus", { brewery_id: f.brewery.id, brand_id: brandId, format_id: casePack.id, name: "Lantern Case" });
  const fourPackSku = await ins("skus", { brewery_id: f.brewery.id, brand_id: brandId, format_id: fourPack.id, name: "Lantern Four Pack" });
  return { caseFormatId: casePack.id, caseSkuId: caseSku.id, fourPackSkuId: fourPackSku.id };
}

/** Saves the label vendor, then schedules a run of `cases` Cases, which makes the brand's label. */
export async function labelledCases(f: Fixture, brandId: string, cases: number, plannedOn = sql("select current_date", true)[0]) {
  await saveLabel(f, f.vendorId, 8250);
  const sku = await cans(f, brandId);
  const run = await runCommand("schedule_packaging_run", { brandId, plannedOn, outputs: [{ skuId: sku.caseSkuId, qtyPlanned: cases }] }, f.owner) as { id: string };
  const labelId = await labelOf(brandId);
  expect(labelId).not.toBeNull();
  return { ...sku, run, labelId: labelId as string };
}

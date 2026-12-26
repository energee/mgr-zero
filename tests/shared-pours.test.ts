// tests/shared-pours.test.ts — a pour belongs to a price group and every beer on
// the group pours it, while what one beer does with it (sales, menu lines,
// Square variations) stays keyed by beer + pour. Covers sale reconciliation.
import { describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedPour, sql } from "./helpers";

describe("reconcile_pos_sale on a shared pour", () => {
  // A Square variation mapped by hand (not an MGR-published item) to a pour
  // two beers share: the sale is charged to the beer on tap, never guessed.
  async function sharedPourSale() {
    const brewery = await makeBrewery();
    const ctx = await makeStaffCtx(brewery.id, "admin");
    const location = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
    const hazy = await seedCatalog(brewery.id, { product: "Hazy", sku: "Hazy half", packageType: "keg", bblPerUnit: 0.5 });
    const pintId = await seedPour(brewery.id, { brandId: hazy.brandId, name: "Pint", ounces: 16 });
    const group = (await admin.from("brands").select("price_group_id").eq("id", hazy.brandId).single()).data!.price_group_id as string;
    const pils = await seedCatalog(brewery.id, { product: "Pils", sku: "Pils half", packageType: "keg", bblPerUnit: 0.5, priceGroupId: group });
    const connection = crypto.randomUUID();
    sql(`insert into public.pos_connections(id, brewery_id, merchant_id, state, credential_version)
        values ('${connection}', '${brewery.id}', 'merchant-${connection}', 'connected', 1);
      insert into public.pos_locations(brewery_id, connection_id, external_location_id, location_id)
        values ('${brewery.id}', '${connection}', 'L1', '${location.id}');
      insert into public.pos_item_mappings(brewery_id, connection_id, external_item_id, external_variation_id, format_id)
        values ('${brewery.id}', '${connection}', 'GUEST', 'GUEST-PINT', '${pintId}');`);
    const reconcile = () => {
      const sale = crypto.randomUUID();
      const reconciled = sql(`insert into public.pos_sales(id, brewery_id, connection_id, external_order_id, external_line_id,
          external_item_id, external_variation_id, external_location_id, sold_at, qty)
        values ('${sale}', '${brewery.id}', '${connection}', 'O-${sale}', 'L', 'GUEST', 'GUEST-PINT', 'L1', now(), 1);
        select private.reconcile_pos_sale('${brewery.id}', '${sale}');`, true);
      const brand = sql(`select brand_id from public.pos_sale_expectations where sale_id = '${sale}'`, true);
      return { reconciled: reconciled[0], brand: brand[0] ?? null };
    };
    const tap = (skuId: string) => sql(`insert into public.tap_intervals(brewery_id, location_id, tap_number, sku_id, nominal_bbl,
        opening_fill, not_in_inventory, opened_at, opened_by)
      values ('${brewery.id}', '${location.id}', '1', '${skuId}', 0.5, 1, false, now() - interval '1 hour', '${ctx.userId}')`);
    return { hazy, pils, reconcile, tap };
  }

  it("charges the beer on tap", async () => {
    const f = await sharedPourSale();
    f.tap(f.pils.skuId);
    expect(f.reconcile()).toEqual({ reconciled: "t", brand: f.pils.brandId });
  });

  it("leaves the sale unreconciled when no beer on the group is on tap", async () => {
    const f = await sharedPourSale();
    expect(f.reconcile()).toEqual({ reconciled: "f", brand: null });
  });
});

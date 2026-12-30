// app/(app)/catalog/brands/[id]/brand-detail.tsx — Brand's live body, shared by
// the page (page.tsx) and the brand sheet over Catalog (../../brand-sheet.tsx).
// Admin and Sales only (whoever may upsert_brand); Catalog shows the links to
// nobody else. Reads list_brands, list_price_groups, the brand's approvals and
// registrations from get_compliance_registry, and its recipe cost
// (get_brand_recipe_cost) for the price-group suggestion. A saved brand also
// reads its Sells as: packaged list_formats (with contents), list_channel_prices,
// list_sale_channels and list_keg_pools (for the SKU sheet). brand-page.tsx
// binds the shared BrandView to upsert_brand, the Sells as switches to
// create_sku / update_sku (only for a role that may run create_sku), and
// slots the compliance and SKU sheets. A role that may release (Admin, Sales)
// also reads open releases and unwithdrawn expired releases of unpackaged batches.
// A saved brand read by a role that may run get_brand_label also reads its
// label (the Labels row); Track labels shows for a role that may run
// track_brand_labels.
import { cache } from "react";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { canRun } from "@/lib/commands/registry";
import type { RegistryBrand } from "@/lib/commands/compliance";
import { optionalPageQuery, requirePagePermission, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { notFound } from "next/navigation";
import "@/lib/commands/all";
import type { BrandSnapshot } from "@/lib/mgr/brand-view";
import type { BrandLabel } from "@/lib/commands/purchasing";
import type { KegPoolOption } from "@/lib/mgr/sku-view";
import { BrandPage, type BrandRow, type SellsReads } from "./brand-page";
import { releaseDefaultsOf, type ReleaseBatchRow, type ReleaseRow } from "@/lib/mgr/release-view";
import { breweryDate } from "@/lib/date-format";

/** The reads app/(app)/pricing/page.tsx runs; a role must pass them all or it
 *  lands on No access. Keep in step with that page; tests/main214-page-assembly.test.ts
 *  fails when the two differ for any staff role. */
export const PRICING_READS = ["list_sale_channels", "list_price_groups", "list_formats", "list_channel_prices", "list_price_group_barcodes"];

/** The brand's reads for the page, its metadata and the brand sheet within one request.
 *  Sends a role that may not save a brand to No access; null when a saved id matches no brand
 *  (the page then renders not-found.tsx, the brand sheet stays closed). */
export const findBrandPageData = cache(async function findBrandPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  // The page edits; whoever may not save a brand is sent to No access, not shown a read-only form.
  requirePagePermission(ctx, "upsert_brand", "this brand");
  const [brands, groups, registry, cost, categories, sells, label] = await Promise.all([
    runCommand("list_brands", {}, ctx) as Promise<BrandRow[]>,
    runCommand("list_price_groups", {}, ctx) as Promise<BrandSnapshot["priceGroups"]>,
    runCommand("get_compliance_registry", {}, ctx) as Promise<{ brands: RegistryBrand[] }>,
    // Enrichment: an unknown id fails validation and simply has no suggestion; the brand lookup below still finds no brand.
    id === "new" ? undefined : optionalPageQuery<BrandSnapshot["cost"]>("get_brand_recipe_cost", { brandId: id }, ctx),
    runCommand("list_catalog_categories", {}, ctx) as Promise<{ name: string }[]>,
    // A new brand sells nothing until its first save.
    id === "new" ? undefined : Promise.all([
      runCommand("list_formats", { basis: "packaged" }, ctx) as Promise<SellsReads["formats"]>,
      runCommand("list_channel_prices", {}, ctx) as Promise<SellsReads["prices"]>,
      runCommand("list_sale_channels", {}, ctx) as Promise<SellsReads["channels"]>,
      runCommand("list_keg_pools", {}, ctx) as Promise<KegPoolOption[]>,
    ]),
    // Enrichment, like the recipe cost: Sales may open the page but not read stock, and sees no Labels row.
    // A failed read hides only this row: nothing is written and Track labels is idempotent, so a reload recovers.
    id === "new" || !canRun(ctx, "get_brand_label") ? undefined : optionalPageQuery<BrandLabel>("get_brand_label", { brandId: id }, ctx),
  ]);
  const brand = id === "new" ? null : brands.find((b) => b.id === id);
  if (brand === undefined) return null;
  const own = brand ? registry.brands.find((b) => b.id === brand.id) : undefined;
  const skuIds = brand?.skus.map((s) => s.id) ?? [];
  const [openReleases, { releaseBatches, closedReleases }, releaseDefaults] = skuIds.length && canRun(ctx, "release_sku") ? await Promise.all([
    runCommand("list_releases", { skuIds, open: true }, ctx) as Promise<ReleaseRow[]>,
    (runCommand("list_release_batches", { skuIds }, ctx) as Promise<ReleaseBatchRow[]>).then(async (releaseBatches) => {
      const batchIds = [...new Set(releaseBatches.map((row) => row.batch_id))];
      const closedReleases = batchIds.length ? await runCommand("list_releases", { skuIds, batchIds, open: false }, ctx) as ReleaseRow[] : [];
      return { releaseBatches, closedReleases };
    }),
    (runCommand("get_brewery", {}, ctx) as Promise<Parameters<typeof releaseDefaultsOf>[0]>).then(releaseDefaultsOf),
  ]) : [[], { releaseBatches: [], closedReleases: [] }, undefined];
  return { ctx, brands, groups, cost, categories, sells, label, brand, own, releases: [...openReleases, ...closedReleases], releaseBatches, releaseDefaults, today: breweryDate(brewery.timeZone) };
});

/** findBrandPageData for the page: a saved id with no brand renders not-found.tsx. */
export const getBrandPageData = cache(async function getBrandPageData(id: string) {
  return (await findBrandPageData(id)) ?? notFound();
});

export async function BrandDetail({ id }: { id: string }) {
  const { ctx, brands, groups, cost, categories, sells, label, brand, own, releases, releaseBatches, releaseDefaults, today } = await getBrandPageData(id);
  return (
    <BrandPage
      key={`${ctx.userId}:${ctx.breweryId}:${id}`}
      brand={brand}
      categories={categories.map(category => category.name)}
      styles={[...new Set(brands.map((b) => b.styles?.name).filter((s): s is string => !!s))]}
      priceGroups={groups}
      cost={cost}
      compliance={own}
      sells={sells && { formats: sells[0], prices: sells[1], channels: sells[2], releases }}
      releaseBatches={releaseBatches}
      releaseDefaults={releaseDefaults}
      today={today}
      pools={sells?.[3] ?? []}
      canSell={canRun(ctx, "create_sku")}
      canAssignPriceGroup={canRun(ctx, "set_brand_price_group")}
      canManageFormats={canRun(ctx, "upsert_format")}
      label={label}
      mayTrackLabels={canRun(ctx, "track_brand_labels")}
      canPrice={PRICING_READS.every(name => canRun(ctx, name))}
    />
  );
}

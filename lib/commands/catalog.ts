import { PG_INT_MAX } from "@/lib/mgr/quantity-input";
import { z } from "zod";
import { BRAND_ABV } from "@/lib/mgr/brand-abv";
import { cents, completeRows, defineCommand, defineQuery, expectedColumns, latestOf, PAGE_SIZE, unwrap, CommandError, STAFF_ROLES, type Ctx } from "./registry";
import { quotedSearchPattern } from "@/lib/escape-regex";
import { beerCost, type RecipeVersionCost } from "./recipe-cost";
import { BRAND_SORTS, KEG_SIZES, LOCATION_USES, PACKAGE_TYPES } from "@/lib/mgr/enums";
import { UPC_MESSAGE, UPC_PATTERN } from "@/lib/mgr/upc";
import { TAX_TREATMENTS } from "@/lib/mgr/tax-treatments";
import { BRAND_COLUMNS } from "@/lib/mgr/saved-columns";
import { BATCH_SHARE_MIN, ouncesRangeError } from "@/lib/mgr/sku-view";
import { FORMAT_QTY_MIN } from "@/lib/format-edit-rules";

/** A UPC/EAN/GTIN barcode: 8, 12, 13 or 14 digits. "" clears it. */
const upc = z.string().trim().regex(UPC_PATTERN, UPC_MESSAGE);

/** How much of one child package or material a format holds. */
const formatQty = z.number().min(FORMAT_QTY_MIN, "Enter a quantity of at least 0.000001.");

/** Refuses a blank bin name but keeps its spaces. A repeated request must match the
 *  one MGR stored, and an older padded name can be saved again unchanged. */
const binName = z.string().regex(/\S/, "Enter a bin name.");

/** Trimmed on create too, as an edit already was. */
const locationName = z.string().trim().min(1, "Enter a location name.").describe("The location's name");

defineQuery({
  name: "list_catalog_categories", description: "List this brewery's catalog categories by name, to choose or filter a brand's category",
  input: z.object({}), roles: STAFF_ROLES,
  handler: ctx => unwrap(ctx.db.from("catalog_categories").select("name").eq("brewery_id", ctx.breweryId).order("name")),
});
defineCommand({
  name: "save_catalog_category", description: "Add a category or rename it across every brand in this brewery",
  compensation: "Rename it back with save_catalog_category, or remove a new category with delete_catalog_category.",
  input: z.object({ name: z.string().trim().min(1).describe("The category name to save"), previousName: z.string().min(1).optional() }), roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("save_catalog_category", { p_brewery: ctx.breweryId, p_previous_name: i.previousName ?? null, p_name: i.name, p_request_id: execution.requestId })),
});
defineCommand({
  name: "delete_catalog_category", description: "Delete an unused category; brands using it block deletion",
  compensation: "Reverse by adding the category again with save_catalog_category.",
  input: z.object({ name: z.string().min(1).describe("The name of the category to delete") }), roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_catalog_category", { p_brewery: ctx.breweryId, p_name: i.name, p_request_id: execution.requestId })),
});

// Brands (§16.1): the sellable identity. Style is found or created in the
// brewery's own styles list; description, category, price group and hops are
// the optional Brand-screen facts.
defineCommand({
  name: "upsert_brand", description: "Create or edit a brand: name, style (added to the brewery's styles when new), ABV, and optional description, category, price group, hops, and an alias (an informal name shown under the brand name on order screens and in the portal). Omit priceGroupId to keep its assignment, null to clear; only Admin or Pricing Manager may change it. Other fields are replaced, so omit the alias to clear it. A new name also renames the brand's SKUs, except one given its own name",
  compensation: "Reverse an edit with upsert_brand and the previous values; a new brand cannot be deleted.",
  input: z.object({
    id: z.string().uuid().optional().describe("The brand to edit; omit to create one"), name: z.string().trim().min(1).describe("The brand's name"), style: z.string().optional(), abv: z.number().min(BRAND_ABV.min, BRAND_ABV.message).max(BRAND_ABV.max, BRAND_ABV.message).optional(),
    description: z.string().optional(), category: z.string().optional().describe("The brand's catalog category"), priceGroupId: z.string().uuid().nullable().optional().describe("Admin or Pricing Manager only: omit to keep the price group, null to clear it"), hops: z.string().optional(),
    alias: z.string().trim().min(1).optional(),
    expected: expectedColumns(BRAND_COLUMNS).optional().describe("For an edit, the brand's saved columns as list_brands last returned them; the save is refused if one has changed since; omit to save without the check"),
  }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_brand", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_name: i.name, p_style: i.style ?? null, p_abv: i.abv ?? null,
    p_description: i.description ?? null, p_category: i.category ?? null, p_price_group: i.priceGroupId ?? null, p_hops: i.hops ?? null,
    p_alias: i.alias ?? null, p_keep_price_group: i.priceGroupId === undefined, p_request_id: execution.requestId, p_expected: i.expected,
  })),
});

defineCommand({
  name: "set_brand_price_group", description: "Assign a brand to a price group, or clear its assignment without editing other catalog fields",
  compensation: "Restore the previous price group with set_brand_price_group.",
  input: z.object({
    brandId: z.string().uuid(), priceGroupId: z.string().uuid().nullable().describe("The brand's price group; null leaves it unpriced"),
    expected: z.strictObject({ price_group_id: z.string().uuid().nullable() }).optional().describe("The price_group_id last read from list_brands, including null for an unpriced brand. Omit expected to skip the outdated-save check."),
  }),
  roles: ["admin", "pricing_manager"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brand_price_group", {
    p_brewery: ctx.breweryId, p_brand: i.brandId, p_price_group: i.priceGroupId, p_request_id: execution.requestId, p_expected: i.expected,
  })),
});

defineCommand({
  name: "create_sku", description: "Create a SKU: one brand × one packaged format; the name defaults to brand · format; optional keg pool supplies the per-keg deposit",
  compensation: "Cannot be deleted; switch the SKU off with update_sku.",
  input: z.object({ brandId: z.string().uuid(), formatId: z.string().uuid(), name: z.string().optional().describe("The SKU's name; it defaults to brand · format"), upc: upc.optional(), kegPoolId: z.string().uuid().nullable().optional() }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_sku", {
    p_brewery: ctx.breweryId, p_brand: i.brandId, p_format: i.formatId, p_name: i.name ?? null, p_upc: i.upc || null, p_request_id: execution.requestId, p_keg_pool: i.kegPoolId ?? null,
  })),
});

defineCommand({
  name: "update_sku", description: "Edit a SKU's active state, UPC (omit to keep, blank to clear), keg pool, default batch share (fraction from 0.0001 through 1; brand shares total at most 1; omit to keep, null to clear) and whether portal buyers can order it from packaged stock (omit to keep); brand, format, provider mappings and history stay unchanged",
  compensation: "Reverse with update_sku and the previous values.",
  input: z.object({
    skuId: z.string().uuid(), active: z.boolean(), upc: upc.optional(), kegPoolId: z.string().uuid().nullable().optional(),
    batchShare: z.number().min(BATCH_SHARE_MIN, "Enter a batch share of at least 0.0001 (0.01%).").max(1).nullable().optional().describe("Fraction of a planned batch's volume for this SKU; omit to keep, null to clear"),
    portalFromStock: z.boolean().optional().describe("Whether portal buyers can order this SKU from packaged stock; staff ordering is unchanged. Omit to keep"),
  }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_sku", {
    p_brewery: ctx.breweryId, p_id: i.skuId, p_active: i.active, p_request_id: execution.requestId,
    p_upc: i.upc || null, p_keep_upc: i.upc === undefined,
    p_keg_pool: i.kegPoolId ?? null, p_clear_keg_pool: i.kegPoolId === null,
    p_batch_share: i.batchShare ?? null, p_clear_batch_share: i.batchShare === null, p_portal_from_stock: i.portalFromStock ?? null,
  })),
});

// Formats (§16.2): the physical shape, and the only place bbl_per_unit is
// typed. A poured format holds no stock and carries no package facts.
defineCommand({
  name: "create_composed_format", description: "Create a packaged format and its atomic child quantities together; volume and units_per_case always come from the children",
  compensation: "Reverse with delete_format while the format is unused.",
  input: z.object({ name: z.string().trim().min(1).describe("The format's name"), packageType: z.enum(PACKAGE_TYPES), components: z.array(z.object({ childFormatId: z.string().uuid(), qty: formatQty.describe("How many of this child format make one unit of the parent") })).min(1) }).strict(),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_composed_format", {
    p_brewery: ctx.breweryId, p_name: i.name, p_package_type: i.packageType,
    p_components: i.components.map(c => ({ child_format_id: c.childFormatId, qty: c.qty })), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "delete_format", description: "Delete an unused format and its own contents and materials; refuse formats referenced by SKUs, other packages, prices or history. Deleting a pour requires Admin or both Sales and Pricing Manager. Only Admin can delete packaged formats.",
  compensation: "Reverse by creating it again with upsert_format or create_composed_format, then replace_format_bom; it gets a new ID.",
  input: z.object({ formatId: z.string().uuid() }), roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_format", { p_brewery: ctx.breweryId, p_id: i.formatId, p_request_id: execution.requestId })),
});

defineCommand({
  name: "upsert_format", description: "Create or edit a format: packaged (holds stock; atomic ones carry bbl_per_unit) or poured (priceGroupId and ounces from 0.0001 to 999.9999 required; no package facts, never stock). Creating, editing or converting a pour requires Admin or both Sales and Pricing Manager. A format in use keeps its basis: one used by a SKU, component or BOM stays packaged; one used by a POS mapping, menu or sale stays poured. The same use also fixes its bblPerUnit, unitsPerCase and ounces; a rename still saves, and also renames the SKUs sold in the format, except one given its own name. palletFit and palletFitMixed (advisory, packaged only) are Admin only: omit to keep, null to clear",
  compensation: "Reverse an edit with upsert_format and the previous values, or remove an unused new format with delete_format.",
  input: z.object({
    id: z.string().uuid().optional().describe("The format to edit; omit to create one"), name: z.string().trim().min(1).describe("The format's name"), basis: z.enum(["packaged", "poured"]).describe("Whether the format is packaged stock or a poured serving"),
    packageType: z.enum(PACKAGE_TYPES).optional(), kegSize: z.enum(KEG_SIZES).optional(),
    unitsPerCase: z.number().int().positive().optional().describe("How many containers make one unit of this format. A composed format's count comes from its contents: send the saved units_per_case"), bblPerUnit: z.number().min(0.00000001, "Enter a volume of at least 0.00000001 bbl.").optional(),
    priceGroupId: z.string().uuid().optional(), ounces: z.number().superRefine((ounces, issue) => {
      const message = ouncesRangeError(ounces);
      if (message) issue.addIssue({ code: "custom", message });
    }).optional(),
    palletFit: z.number().int().positive().nullable().optional().describe("How many of this package fill one layer or pallet the way the brewery loads; advisory only. Admin only; omit to keep, null to clear"),
    palletFitMixed: z.number().int().positive().nullable().optional().describe("How many of this keg fill a layer that another keg size shares (8 half kegs fill a layer alone, about 6 beside sixtels); blank reads as palletFit. Advisory only. Admin only; omit to keep, null to clear"),
    packagingLb: z.number().min(0).max(2000).optional().describe("Pounds the empty package adds to the beer: a keg shell, or the cans and cardboard. The portal adds the beer's weight from the format's barrels. Admin only; omit to keep"),
    heightIn: z.number().min(0).max(100).optional().describe("How tall one keg stands, or one case sits in a layer, in inches; the portal stacks layers up to the brewery's pallet height. Admin only; omit to keep, 0 to clear"),
  }).refine((i) => i.basis === "poured"
    ? i.priceGroupId !== undefined && i.ounces !== undefined && [i.packageType, i.kegSize, i.unitsPerCase, i.bblPerUnit, i.palletFit, i.palletFitMixed, i.packagingLb, i.heightIn].every((v) => v === undefined)
    : i.priceGroupId === undefined && i.ounces === undefined,
  { message: "Pours require a price group and positive ounces, with no package facts; packaged formats cannot have a price group or ounces" }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_format", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_name: i.name, p_basis: i.basis, p_package_type: i.packageType ?? null,
    p_keg_size: i.kegSize ?? null, p_units_per_case: i.unitsPerCase ?? null, p_bbl_per_unit: i.bblPerUnit ?? null, p_request_id: execution.requestId,
    ...(i.basis === "poured" ? { p_price_group: i.priceGroupId, p_ounces: i.ounces } : {}),
    // Only Admin may set or clear it; the RPC checks, so Sales sends neither.
    ...(i.palletFit === null ? { p_clear_pallet_fit: true } : i.palletFit !== undefined ? { p_pallet_fit: i.palletFit } : {}),
    // The RPC reads 0 as "clear".
    ...(i.palletFitMixed !== undefined ? { p_pallet_fit_mixed: i.palletFitMixed ?? 0 } : {}),
    ...(i.packagingLb !== undefined ? { p_packaging_lb: i.packagingLb } : {}),
    ...(i.heightIn !== undefined ? { p_height_in: i.heightIn } : {}),
  })),
});

defineCommand({
  name: "replace_format_components", description: "Replace a composed format's atomic packaged children. Once the format is in use, preserve its volume and units_per_case; do not clear a derived volume. units_per_case is recalculated from the children, and is null while any child has none.",
  compensation: "Reverse with replace_format_components and the previous children.",
  input: z.object({ formatId: z.string().uuid(), components: z.array(z.object({ childFormatId: z.string().uuid(), qty: formatQty.describe("How many of this child format make one unit of the parent") })) }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("replace_format_components", {
    p_brewery: ctx.breweryId, p_format: i.formatId, p_components: i.components.map((c) => ({ child_format_id: c.childFormatId, qty: c.qty })), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "replace_format_bom", description: "Replace a format's packaging bill of materials: material, qty per unit, and what happens to it on break (consumed or return_to_stock)",
  compensation: "Reverse with replace_format_bom and the previous lines.",
  input: z.object({ formatId: z.string().uuid(), lines: z.array(z.object({ materialId: z.string().uuid(), qtyPerUnit: formatQty, onBreak: z.enum(["consumed", "return_to_stock"]).default("consumed") })) }),
  roles: ["admin", "sales"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("replace_format_bom", {
    p_brewery: ctx.breweryId, p_format: i.formatId, p_lines: i.lines.map((l) => ({ material_id: l.materialId, qty_per_unit: l.qtyPerUnit, on_break: l.onBreak })), p_request_id: execution.requestId,
  })),
});

async function brandPriceGroupId(ctx: Ctx, brandId: string): Promise<string | null> {
  const brand = await unwrap(ctx.db.from("brands").select("price_group_id").eq("id", brandId).maybeSingle());
  return brand?.price_group_id ?? null;
}

defineQuery({
  name: "list_formats", description: "Formats alphabetical; brandId filters pours on that brand's price group",
  input: z.object({ basis: z.enum(["packaged", "poured"]).optional().describe("Only formats for packaged stock or only poured servings"), brandId: z.string().uuid().optional() }), roles: ["admin", "sales", "warehouse", "taproom", "pricing_manager"],
  handler: async (ctx, i) => {
    const groupId = i.brandId ? await brandPriceGroupId(ctx, i.brandId) : undefined;
    if (groupId === null) return [];
    const [formats, volumes] = await Promise.all([completeRows("Format list", start => {
      let q = ctx.db.from("formats").select("*, price_groups(name), components:format_components!format_components_parent_format_id_brewery_id_fkey(parent_format_id, child_format_id, qty)", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("name").order("id");
      if (i.basis) q = q.eq("basis", i.basis);
      if (groupId) q = q.eq("price_group_id", groupId);
      return q.range(start, start + PAGE_SIZE - 1);
    }), completeRows("Format list", start => {
      let q = ctx.db.from("format_volumes").select("id, bbl_per_unit", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("id");
      if (i.basis) q = q.eq("basis", i.basis);
      return q.range(start, start + PAGE_SIZE - 1);
    })]);
    const byId = new Map(volumes.map(volume => [volume.id, volume.bbl_per_unit]));
    return formats.map(format => ({ ...format, effective_bbl_per_unit: byId.get(format.id) ?? null }));
  },
});

defineCommand({
  name: "create_location", description: "Create a location and say what it is used for — one place may be warehouse, taproom and storage at once; it starts with the Walk-in, Cold and Dry bins",
  compensation: "Cannot be deleted; rename it or change its uses with update_location.",
  input: z.object({ name: locationName, uses: z.array(z.enum(LOCATION_USES)).min(1) }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_location", {
    p_brewery: ctx.breweryId, p_name: i.name, p_uses: i.uses, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "update_location", description: "Rename a location or change what it is used for (any of warehouse, taproom, storage); movement history is untouched. Refused if it would stop being a taproom while a keg is on tap there",
  compensation: "Reverse with update_location and the previous name and uses.",
  input: z.object({ locationId: z.string().uuid(), name: locationName, uses: z.array(z.enum(LOCATION_USES)).min(1) }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_location", {
    p_brewery: ctx.breweryId, p_id: i.locationId, p_name: i.name, p_uses: i.uses, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_taproom_bin", description: "Name the bin that holds a taproom's beer, for a place that is also a warehouse. Weekly count then lists only that bin, a tapped keg moves into it, and a kick takes its keg from there first; null clears it, so all stock at the location is the taproom's",
  compensation: "Reverse with set_taproom_bin and the previous bin, or null.",
  input: z.object({ locationId: z.string().uuid(), binId: z.string().uuid().nullable().describe("The taproom's bin at this location; null when every bin there holds taproom beer") }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_taproom_bin", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_bin: i.binId, p_request_id: execution.requestId,
  })),
});

// Bins subdivide a location (spec 2026-09-06 Decision 1). Reads go through
// RLS; the three writes are the idempotent RPCs. A location never drops below
// one bin. A bin that ever recorded stock, that a POS menu uses (#421), or that holds
// a taproom's beer is not deleted — delete_bin raises each of these.
defineQuery({
  // Brewers read bins too: packaging output lands in one.
  name: "list_bins", description: "Bins of one location (or all), alphabetical; `for_taproom` marks the one that holds a taproom's beer (set_taproom_bin)",
  input: z.object({ locationId: z.string().uuid().optional() }), roles: STAFF_ROLES,
  // Paged past PostgREST's 1000-row cap (#475); id breaks name ties.
  handler: (ctx, i) => completeRows("Bin list", start => {
    let q = ctx.db.from("bins").select("id, location_id, name, for_taproom", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("name").order("id");
    if (i.locationId) q = q.eq("location_id", i.locationId);
    return q.range(start, start + PAGE_SIZE - 1);
  }),
});

defineCommand({
  name: "create_bin", description: "Add a bin to a location when stock needs another storage spot there",
  compensation: "Reverse with delete_bin while the bin has no recorded stock.",
  input: z.object({ locationId: z.string().uuid(), name: binName.describe("The bin's name") }),
  roles: ["admin", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_bin", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_name: i.name, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "update_bin", description: "Rename a bin; its stock and movement history are unchanged",
  compensation: "Rename it back with update_bin.",
  input: z.object({ binId: z.string().uuid(), name: binName.describe("The bin's new name") }),
  roles: ["admin", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_bin", {
    p_brewery: ctx.breweryId, p_bin: i.binId, p_name: i.name, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "delete_bin", description: "Remove an empty bin; a location keeps at least one",
  compensation: "Reverse by adding the bin again with create_bin; it gets a new ID.",
  input: z.object({ binId: z.string().uuid() }),
  roles: ["admin", "warehouse"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_bin", {
    p_brewery: ctx.breweryId, p_bin: i.binId, p_request_id: execution.requestId,
  })),
});

// Sale channels (§16.3): the brewery's own list of what a removal is sold
// through, each with the tax treatment frozen onto the movements it classifies.
// Editing the list is admin work; anyone who records or reads a movement needs
// to see it. No channel name is load-bearing: an order carries its own channel,
// so shipping never looks one up by name and every row renames alike. A
// channel anything references is held by a foreign key, and the system
// Taproom channel is never deleted (#1207).
defineQuery({
  name: "list_sale_channels", description: "Sale channels with their tax treatment, one-way keg fee in cents and pallets (whether their orders ship on pallets), alphabetical; in_use says a record references the channel, and system_code 'taproom' marks the system Taproom channel",
  input: z.object({}), roles: ["admin", "sales", "warehouse", "pricing_manager"],
  handler: (ctx) => unwrap(ctx.db.rpc("list_sale_channels", { p_brewery: ctx.breweryId })),
});

defineCommand({
  name: "upsert_sale_channel", description: "Create or edit a sale channel: its name, the tax treatment its removals are recorded under, and the one-way keg fee its wholesale orders charge. A one-way keg line takes the fee when it is saved and keeps it; a fee change reaches only lines saved later, so a draft keeps its old fee until it is saved again or submitted with portal_submit_quote",
  compensation: "Reverse an edit with upsert_sale_channel and the previous values, or remove an unused new channel with delete_sale_channel.",
  input: z.object({ id: z.string().uuid().optional().describe("The sale channel to edit; omit to create one"), name: z.string().trim().min(1).describe("The sale channel's name"), taxTreatment: z.enum(TAX_TREATMENTS),
    oneWayKegFeeCents: cents.optional(),
    pallets: z.boolean().optional().describe("Whether this channel's orders ship on pallets; false turns pallet advice off for its portal buyers. Omit to keep (a new channel ships on pallets)") }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_sale_channel", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_name: i.name, p_tax_treatment: i.taxTreatment, p_request_id: execution.requestId,
    p_one_way_keg_fee_cents: i.oneWayKegFeeCents, p_pallets: i.pallets,
  })),
});

defineCommand({
  name: "delete_sale_channel", description: "Remove a sale channel nothing references; the system Taproom channel is never removed",
  compensation: "Reverse by creating the channel again with upsert_sale_channel; it gets a new ID.",
  input: z.object({ channelId: z.string().uuid() }),
  roles: ["admin"],
  handler: async (ctx, i, execution) => {
    const result = await ctx.db.rpc("delete_sale_channel", {
      p_brewery: ctx.breweryId, p_id: i.channelId, p_request_id: execution.requestId,
    });
    // inventory_movements, customers, orders and channel_prices reference the
    // channel `on delete restrict` and pos_menus by a plain foreign key, so a
    // channel in use comes back as a raw foreign-key violation; name the
    // channel here, because rpcError can only say "This is still in use". The
    // RPC refuses the system Taproom channel itself, in its own words.
    if (result.error?.code === "23503") throw new CommandError("channel is in use");
    return unwrap(Promise.resolve(result));
  },
});

// Price groups (spec 2026-09-07-mgr-pricing-grid-naming): the rows of the
// price grid. A brand sits on one; a cell prices that row on a channel for a
// format. Warehouse reads them (they name a brand's price group) but never prices.
defineQuery({
  name: "list_price_groups", description: "Rows of the price grid in position order",
  roles: ["admin", "sales", "warehouse", "pricing_manager"],
  input: z.object({}),
  handler: (ctx) => unwrap(ctx.db.from("price_groups").select("*").eq("brewery_id", ctx.breweryId).order("position").order("id")),
});

// The cost a brand's recipe implies, for the price-group suggestion on Brand.
// beerCost reads it (lib/commands/recipe-cost.ts): each ingredient at
// its last receipt cost, else the material's typed price; no cost while any
// ingredient has neither, and a recipe that starts from a base includes the
// base. The brand's most recently brewed version speaks for it; a never-brewed
// brand falls back to its newest.
export type BrandRecipeCost = RecipeVersionCost & { recipeVersionId: string | null };

defineQuery({
  name: "get_brand_recipe_cost", description: "A brand's recipe cost per barrel from its last brewed (else newest) recipe version, including the newest version of the base recipe it starts from, naming any ingredient with no price yet and any costed at a typed price because it has no receipt cost",
  roles: ["admin", "sales"],
  input: z.object({ brandId: z.string().uuid() }),
  handler: async (ctx, i): Promise<BrandRecipeCost> => {
    const [brewed, newest] = await Promise.all([
      latestOf<{ recipe_version_id: string }>(ctx.db.from("batches").select("recipe_version_id")
        .eq("brewery_id", ctx.breweryId).eq("intended_brand_id", i.brandId).not("brewed_on", "is", null).not("recipe_version_id", "is", null), "brewed_on"),
      latestOf<{ id: string }>(ctx.db.from("recipe_versions").select("id, recipes!inner(brand_id)")
        .eq("brewery_id", ctx.breweryId).eq("recipes.brand_id", i.brandId), "created_at"),
    ]);
    const versionId = brewed?.recipe_version_id ?? newest?.id ?? null;
    if (!versionId) return { recipeVersionId: null, costCentsPerBbl: null, uncosted: [], unreceived: [] };
    return { recipeVersionId: versionId, ...await beerCost(ctx, versionId) };
  },
});

defineCommand({
  name: "upsert_price_group", description: "Create or rename a price group (a row of the price grid), set its position and optional cost ceiling",
  compensation: "Reverse an edit with upsert_price_group and the previous values, or remove an unused new group with delete_price_group.",
  roles: ["admin", "pricing_manager"],
  input: z.object({ id: z.string().uuid().optional().describe("The price group to edit; omit to create one"), name: z.string().trim().min(1).describe("The price group's name"), position: z.number().int().positive().max(PG_INT_MAX), costCeilingCents: cents.optional() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_price_group", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_name: i.name, p_position: i.position, p_cost_ceiling_cents: i.costCeilingCents ?? null, p_request_id: execution.requestId,
  })),
});

// The one barcode read, gated like its RLS (#770): the pricing page and a
// brand's SKU list both call it.
defineQuery({
  name: "list_price_group_barcodes", description: "Every price group × packaged format UPC; brandId keeps that brand's group's: each SKU on the group scans as its format's code unless it has its own",
  roles: ["admin", "sales", "pricing_manager"],
  input: z.object({ brandId: z.string().uuid().optional() }),
  handler: async (ctx, i) => {
    const groupId = i.brandId ? await brandPriceGroupId(ctx, i.brandId) : undefined;
    if (groupId === null) return [];
    return completeRows("Barcode list", start => {
      let q = ctx.db.from("price_group_barcodes").select("price_group_id, format_id, upc", { count: "exact" }).eq("brewery_id", ctx.breweryId);
      if (groupId) q = q.eq("price_group_id", groupId);
      return q.order("price_group_id").order("format_id").range(start, start + PAGE_SIZE - 1);
    });
  },
});

defineCommand({
  name: "set_price_group_barcode", description: "Set or clear a price group's UPC for one packaged format: every SKU on the group scans as it unless the SKU has its own UPC; null or blank clears it",
  compensation: "Reverse with set_price_group_barcode and the previous UPC, or null if there was none.",
  roles: ["admin", "pricing_manager"],
  input: z.object({ priceGroupId: z.string().uuid(), formatId: z.string().uuid(), upc: upc.nullable() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_price_group_barcode", {
    p_brewery: ctx.breweryId, p_price_group: i.priceGroupId, p_format: i.formatId, p_upc: i.upc || null, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "delete_price_group", description: "Remove a price group no brand sits on, no pour belongs to and no cell prices",
  compensation: "Reverse by creating the group again with upsert_price_group; it gets a new ID.",
  roles: ["admin", "pricing_manager"],
  input: z.object({ priceGroupId: z.string().uuid() }),
  handler: async (ctx, i, execution) => {
    const result = await ctx.db.rpc("delete_price_group", { p_brewery: ctx.breweryId, p_id: i.priceGroupId, p_request_id: execution.requestId });
    // brands, pours and channel_prices reference the group without a cascade, so a
    // group still in use comes back as a raw foreign-key violation; name the
    // group here, because rpcError can only say "This is still in use".
    if (result.error?.code === "23503") throw new CommandError("price group is in use");
    return unwrap(Promise.resolve(result));
  },
});

defineQuery({
  // Brewers read brands too: recipes, batches and packaging runs all name one.
  name: "list_brands", description: "Brands with their style, price group, SKUs, the pours that group owns and their recorded COLA approvals (colas: TTB ID and approval date; formulas are left out), alphabetical unless sorted by ABV (high to low, unset last) or newest; optionally only those whose name or alias contains q, in one category, or with no category",
  input: z.object({
    q: z.string().trim().max(100).optional(),
    sort: z.enum(BRAND_SORTS).optional(),
    // Empty means every category, as an empty q means no search.
    category: z.string().trim().optional().describe("Only brands in this category; empty means every category"),
    uncategorized: z.boolean().optional().describe("Only brands with no category; category is not applied with it"),
  }), roles: STAFF_ROLES,
  handler: async (ctx, i) => {
    const pattern = i.q && quotedSearchPattern(i.q);
    const [rows, pours] = await Promise.all([
      completeRows("Brand list", start => {
        let brands = ctx.db.from("brands").select("*, styles(name), price_groups(name), skus(id, name, format_id, active, upc, keg_pool_id, container_source, batch_share, portal_from_stock), colas:brand_approvals(id, ttb_id, approved_on, image_url)", { count: "exact" })
          .eq("brewery_id", ctx.breweryId).eq("colas.kind", "cola");
        if (pattern) brands = brands.or(`name.imatch.${pattern},alias.imatch.${pattern}`);
        if (i.uncategorized) brands = brands.is("category", null);
        else if (i.category) brands = brands.eq("category", i.category);
        if (i.sort === "abv") brands = brands.order("abv", { ascending: false, nullsFirst: false });
        if (i.sort === "newest") brands = brands.order("created_at", { ascending: false });
        return brands.order("name").order("id").range(start, start + PAGE_SIZE - 1);
      }),
      completeRows("Pour list", start => ctx.db.from("formats").select("id, name, ounces, price_group_id", { count: "exact" }).eq("brewery_id", ctx.breweryId).eq("basis", "poured").order("name").order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const byGroup = Map.groupBy(pours, pour => pour.price_group_id);
    return rows.map(b => ({ ...b, pours: b.price_group_id ? byGroup.get(b.price_group_id) ?? [] : [] }));
  },
});

// Replacement inputs must include the entire set, even beyond PostgREST's row cap.
// Format editing needs only material identity/unit, not purchasing details.
defineQuery({
  name: "get_format_composition", description: "One format with its components, packaging BOM, atomic child options, material names and base units, and whether any active SKU uses it (hasActiveSku)",
  input: z.object({ formatId: z.string().uuid() }), roles: ["admin", "sales", "warehouse"],
  handler: async (ctx, i) => {
    const format = await unwrap(ctx.db.from("formats").select("*, price_groups(name)").eq("brewery_id", ctx.breweryId).eq("id", i.formatId).maybeSingle());
    if (!format) throw new CommandError("Format not found", 404, "not_found");
    const [components, lines, formats, materials, parents, activeSku] = await Promise.all([
      completeRows("Format", start => ctx.db.from("format_components").select("child_format_id, qty", { count: "exact" }).eq("brewery_id", ctx.breweryId).eq("parent_format_id", i.formatId).order("child_format_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Format", start => ctx.db.from("format_bom").select("material_id, qty_per_unit, on_break", { count: "exact" }).eq("brewery_id", ctx.breweryId).eq("format_id", i.formatId).order("material_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Format", start => ctx.db.from("format_volumes").select("id, name, basis, bbl_per_unit, composed", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("name").order("id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Format", start => ctx.db.from("materials").select("id, name, base_uom, active", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("name").order("id").range(start, start + PAGE_SIZE - 1)),
      unwrap(ctx.db.from("format_components").select("parent_format_id").eq("brewery_id", ctx.breweryId).eq("child_format_id", i.formatId).limit(1)),
      format.basis === "packaged" && unwrap(ctx.db.from("skus").select("id").eq("brewery_id", ctx.breweryId)
        .eq("format_id", i.formatId).eq("active", true).limit(1).maybeSingle()),
    ]);
    return { format, components, lines, formats, materials, usedAsChild: (parents ?? []).length > 0, hasActiveSku: Boolean(activeSku) };
  },
});

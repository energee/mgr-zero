import { PG_INT_MAX } from "@/lib/mgr/quantity-input";
// lib/commands/search.ts — registered `search_entities`: one search across the
// record kinds staff may read (SEARCH_KINDS). A document number (ORD-0231,
// INV-1042, CM-0042, PO-0142, B-0012, RUN-0007, TRF-0003, L-240831-HZ) matches exactly
// and sorts first; a bare number ("0199") matches every numbered kind; names
// match on prefix, then when every typed word starts some word of the name or alias.
// Supplier lot codes and material names also match contains text after prefix
// matches; an exact supplier code is read separately so the result cap cannot hide it.
// A kind with no detail page links to its list page.
// Reads go through the RLS-bound ctx.db, so RLS decides the rows either way
// and `kinds` only narrows. A kind whose page the caller's role cannot open is
// not searched at all (openableKinds), so no hit links to No access (#478).
// Each kind's select and label come from lib/mgr/record-labels.ts.
// Prefix reads run in parallel; only spare result slots need a second,
// word-start pass. Both passes filter in Postgres, through the same RLS client.
import { z } from "zod";
import { canRun, defineQuery, unwrap, type Ctx } from "./registry";
import { formatDate } from "@/lib/date-format";
import { escapeRegex, everyWordRegex, quotedRegex } from "@/lib/escape-regex";
import { sentenceCase } from "@/lib/mgr/labels";
import { shownState, type DeliveryOutcome, type OrderStatus } from "@/lib/mgr/order-status";
import { RECORD_LABELS as L, type Row } from "@/lib/mgr/record-labels";
import { SEARCH_QUERY_MAX_LENGTH } from "@/lib/mgr/search-view";
import { stateOrCountry } from "@/lib/mgr/ship-to-view";
import { recipesMatching } from "./production";

export const SEARCH_KINDS = [
  "sku", "order", "invoice", "lot", "customer", "po", "batch", "material_lot", "packaging_run", "transfer", "route",
  "recipe", "vessel", "vendor", "ship_to", "material", "keg_pool", "bin", "license", "water_profile",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
export type SearchHit = { kind: SearchKind; id: string; label: string; detail: string; href: string; exact: boolean; wordMatch?: boolean };

const LIMIT = 25;
const PREFIX_ONLY_KINDS: Partial<Record<SearchKind, true>> = {
  order: true, invoice: true, po: true, packaging_run: true,
  transfer: true, lot: true, license: true,
};
/** A document number, with or without its prefix, and the kind it names. */
const DOC: [RegExp, SearchKind][] = [
  [/^(?:ORD-?)?(\d+)$/i, "order"], [/^(?:(?:INV|CM)-?)?(\d+)$/i, "invoice"], [/^(?:PO-?)?(\d+)$/i, "po"],
  [/^(?:B-?)?(\d+)$/i, "batch"], [/^(?:RUN-?)?(\d+)$/i, "packaging_run"], [/^(?:TRF-?)?(\d+)$/i, "transfer"],
];

/** The registry reads each kind's href page makes; the role must pass them all
 * or the page redirects to No access. Keep in step with those pages. */
const PAGE_READS: Record<SearchKind, readonly string[]> = {
  sku: ["get_inventory_sku", "get_on_hand", "get_atp", "list_movements", "get_bin_on_hand", "list_bins"], // /inventory/[id]
  customer: ["get_customer", "list_sale_channels"], // /customers/[id]
  material_lot: ["trace_material_lot"], // /compliance/material-lots/[id]
  lot: ["trace_lot"], // /compliance/lots/[id]
  order: ["get_order", "list_locations", "list_skus"], // /orders/[id]
  invoice: ["get_invoice"], // /invoices/[id]; its other reads are role-conditional
  po: ["get_purchase_order", "list_locations", "list_bins"], // /purchase-orders/[id]
  batch: ["get_brew_day", "list_vessels"], // /batches/[id]
  packaging_run: ["get_packaging_run", "list_occupancies", "list_locations", "list_bins", "get_packaging_close_plan", "list_skus", "get_packaging_material_record", "get_packaging_output_corrections"], // /packaging/[id]; reads by run state
  transfer: ["get_stock_transfer"], // /transfers/[id]; its stock read is role-conditional
  route: ["list_routes"], // /routes/[id]
  recipe: ["get_recipe", "list_materials", "get_gravity_unit", "list_water_profiles", "list_brands"], // /recipes/[id]
  vessel: ["list_vessels", "list_occupancies", "get_gravity_unit", "list_fermentation_readings", "list_batch_additions"], // /cellar/vessels/[id]
  vendor: ["list_vendors_and_contracts", "list_materials"], // /vendors/[id]; its purchase order read is role-conditional
  ship_to: ["get_customer", "list_sale_channels"], // /customers/[id], which lists its ship-tos
  material: ["list_materials", "get_material_on_hand", "list_material_lots", "list_vendors", "list_locations", "list_bins"], // /materials
  keg_pool: ["get_keg_fleet", "list_locations", "list_bins", "list_customers", "list_vendors"], // /kegs
  bin: ["list_locations", "list_bins"], // /locations/[id]; its stock read is role-conditional
  license: ["get_compliance_registry"], // /compliance/licenses
  water_profile: ["list_water_profiles"], // /catalog/water-profiles
};

/** The kinds whose result page `ctx`'s role may open. */
export const openableKinds = (ctx: Ctx, kinds: readonly SearchKind[]) =>
  kinds.filter((k) => PAGE_READS[k].every((name) => canRun(ctx, name)));

async function byKind(ctx: Ctx, kind: SearchKind, q: string, wordMatch = false): Promise<SearchHit[]> {
  // Document identifiers keep their existing exact/prefix rules.
  if (wordMatch && PREFIX_ONLY_KINDS[kind]) return [];
  const b = ctx.breweryId;
  const prefix = wordMatch ? everyWordRegex(q) : `^${escapeRegex(q)}`;
  const doc = DOC.find(([re, k]) => k === kind && re.test(q));
  // The prefixes accept unbounded digits; a value past int4 would make Postgres
  // raise rather than simply not match, so it is no match here.
  const parsed = doc ? Number(q.match(doc[0])![1]) : null;
  const n = parsed !== null && Number.isInteger(parsed) && parsed > 0 && parsed <= PG_INT_MAX ? parsed : null;
  const hit = (id: string, label: string, detail: string, href: string, exact = false): SearchHit =>
    ({ kind, id, label, detail, href, exact, ...(wordMatch ? { wordMatch: true } : {}) });
  const name = (embed: unknown) => (embed as { name: string } | null)?.name ?? "";
  switch (kind) {
    case "sku": {
      // A SKU matches on its own name or its brand's alias ("Field Notes #14").
      // PostgREST cannot `or` a column with an embedded one, so two reads merge.
      const [byName, byAlias] = await Promise.all([
        unwrap(ctx.db.from(L.sku.table).select(L.sku.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)),
        unwrap(ctx.db.from(L.sku.table).select("id, name, brands!inner(name)").eq("brewery_id", b).regexIMatch("brands.alias", prefix).limit(LIMIT)),
      ]) as [Row[], Row[]];
      const rows = [...new Map([...byName, ...byAlias].map((r) => [r.id as string, r])).values()].slice(0, LIMIT);
      return rows.map((r) => hit(r.id as string, L.sku.label(r), (r.brands as { name: string } | null)?.name ?? "SKU", `/inventory/${r.id}`));
    }
    case "customer": {
      // A customer matches on its name or its staff-only alias, as list_customers does.
      const pattern = quotedRegex(prefix);
      const rows = await unwrap(ctx.db.from(L.customer.table).select(L.customer.select).eq("brewery_id", b).or(`name.imatch.${pattern},alias.imatch.${pattern}`).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.customer.label(r), `customer · ${stateOrCountry(r as { country: string; state: string | null })}`, `/customers/${r.id}`));
    }
    case "material_lot": {
      const pattern = wordMatch ? escapeRegex(q) : prefix;
      const [exact, byCode, byMaterial] = await Promise.all([
        wordMatch ? [] : unwrap(ctx.db.from(L.material_lot.table).select(L.material_lot.select).eq("brewery_id", b).regexIMatch("lot_code", `^${escapeRegex(q)}$`).order("id").limit(LIMIT)),
        unwrap(ctx.db.from(L.material_lot.table).select(L.material_lot.select).eq("brewery_id", b).regexIMatch("lot_code", pattern).order("received_on", { ascending: false, nullsFirst: false }).order("id").limit(LIMIT)),
        unwrap(ctx.db.from(L.material_lot.table).select("id, lot_code, materials!inner(name)").eq("brewery_id", b).regexIMatch("materials.name", pattern).order("received_on", { ascending: false, nullsFirst: false }).order("id").limit(LIMIT)),
      ]) as [Row[], Row[], Row[]];
      const rows = [...new Map([...exact, ...byCode, ...byMaterial].map(row => [row.id, row])).values()].slice(0, LIMIT);
      return rows.map(row => hit(row.id as string, L.material_lot.label(row), `${(row.materials as { name: string } | null)?.name ?? "Material"} · ingredient lot`, `/compliance/material-lots/${row.id}`, (row.lot_code as string).toLowerCase() === q.toLowerCase()));
    }
    case "lot": {
      const lots = (pattern: string) => unwrap(ctx.db.from(L.lot.table).select(L.lot.select).eq("brewery_id", b).regexIMatch("code", pattern).order("packaged_on", { ascending: false }).order("id").limit(LIMIT));
      const [exact, byCode] = await Promise.all([lots(`${prefix}$`), lots(prefix)]) as [Row[], Row[]];
      return withExact(exact, byCode).map((r) => hit(r.id as string, L.lot.label(r), `${(r.brands as { name: string } | null)?.name ?? "lot"} · packaged ${formatDate(r.packaged_on as string)}`, `/compliance/lots/${r.id}`, (r.code as string).toLowerCase() === q.toLowerCase()));
    }
    case "order": {
      // A numeric customer PO is text even when it also names an MGR order.
      const orders = () => ctx.db.from(L.order.table).select(`${L.order.select}, po_number, shipments(deliveries(outcome))`).eq("brewery_id", b);
      const [exact, byPo] = await Promise.all([
        n === null ? [] : unwrap(orders().eq("order_no", n)),
        unwrap(orders().regexIMatch("po_number", prefix).order("order_no", { ascending: false }).limit(LIMIT)),
      ]) as [Row[], Row[]];
      return withExact(exact, byPo).map(r => hit(r.id as string, L.order.label(r),
        orderState(r) + (r.po_number ? ` · PO ${r.po_number}` : ""), `/orders/${r.id}`, r.order_no === n));
    }
    case "invoice": {
      if (n === null) return [];
      const rows = await unwrap(ctx.db.from(L.invoice.table).select(L.invoice.select).eq("brewery_id", b).eq("invoice_no", n)) as Row[];
      return rows.map((r) => hit(r.id as string, L.invoice.label(r), sentenceCase(r.kind as string), `/invoices/${r.id}`, true));
    }
    case "po": {
      if (n === null) return [];
      const rows = await unwrap(ctx.db.from(L.po.table).select(L.po.select).eq("brewery_id", b).eq("po_no", n)) as Row[];
      return rows.map((r) => hit(r.id as string, L.po.label(r), sentenceCase(r.status as string), `/purchase-orders/${r.id}`, true));
    }
    case "batch": {
      type Batch = Row & { recipe_versions: { recipes: { name: string } } | null };
      const batches = () => ctx.db.from(L.batch.table).select(`${L.batch.select}, recipe_versions(recipes!inner(name))`).eq("brewery_id", b);
      const pattern = quotedRegex(prefix);
      const [exact, byBeer] = await Promise.all([
        n === null || wordMatch ? [] : unwrap(batches().eq("batch_no", n)),
        // Only a batch without an intended brand may match its recipe instead.
        unwrap(batches().or(`name.imatch.${pattern},alias.imatch.${pattern}`, { referencedTable: "brands" })
          .regexIMatch("recipe_versions.recipes.name", prefix)
          .or("brands.not.is.null,and(intended_brand_id.is.null,recipe_versions.not.is.null)")
          .order("batch_no", { ascending: false }).limit(LIMIT)),
      ]) as [Batch[], Batch[]];
      return withExact(exact, byBeer).map(r => hit(r.id as string, L.batch.label(r.brands ? r : { ...r, brands: r.recipe_versions?.recipes }),
        `planned ${formatDate(r.planned_on as string)}`, `/batches/${r.id}`, r.batch_no === n));
    }
    case "packaging_run": {
      if (n === null) return [];
      const rows = await unwrap(ctx.db.from(L.packaging_run.table).select(L.packaging_run.select).eq("brewery_id", b).eq("run_no", n).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.packaging_run.label(r), `planned ${formatDate(r.planned_on as string)}`, `/packaging/${r.id}`, true));
    }
    case "transfer": {
      if (n === null) return [];
      const rows = await unwrap(ctx.db.from(L.transfer.table).select(L.transfer.select).eq("brewery_id", b).eq("transfer_no", n).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.transfer.label(r), sentenceCase(r.status as string), `/transfers/${r.id}`, true));
    }
    case "route": {
      const rows = await unwrap(ctx.db.from(L.route.table).select(L.route.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.route.label(r), `Route · ${formatDate(r.delivery_date as string)}`, `/routes/${r.id}`));
    }
    case "recipe": {
      // By its own name or its brand's name or alias: what its title shows.
      const rows = await recipesMatching(ctx, prefix, LIMIT);
      return rows.map((r) => hit(r.id, L.recipe.label(r), "Recipe", `/recipes/${r.id}`));
    }
    case "vessel": {
      const rows = await unwrap(ctx.db.from(L.vessel.table).select(L.vessel.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.vessel.label(r), `${sentenceCase(r.kind as string)} · ${r.capacity_bbl} bbl`, `/cellar/vessels/${r.id}`));
    }
    case "vendor": {
      const rows = await unwrap(ctx.db.from(L.vendor.table).select(L.vendor.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.vendor.label(r), "Vendor", `/vendors/${r.id}`));
    }
    case "ship_to": {
      const rows = await unwrap(ctx.db.from(L.ship_to.table).select(L.ship_to.select).eq("brewery_id", b).regexIMatch("label", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.ship_to.label(r), `Ship-to · ${name(r.customers)}`, `/customers/${r.customer_id}`));
    }
    case "material": {
      const rows = await unwrap(ctx.db.from(L.material.table).select(L.material.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.material.label(r), `Material · ${sentenceCase(r.category as string)}`, "/materials"));
    }
    case "keg_pool": {
      const rows = await unwrap(ctx.db.from(L.keg_pool.table).select(L.keg_pool.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.keg_pool.label(r), "Keg pool", "/kegs"));
    }
    case "bin": {
      const rows = await unwrap(ctx.db.from(L.bin.table).select(L.bin.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.bin.label(r), `Bin · ${name(r.locations)}`, `/locations/${r.location_id}`));
    }
    case "license": {
      const rows = await unwrap(ctx.db.from(L.license.table).select(L.license.select).eq("brewery_id", b).regexIMatch("license_no", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.license.label(r), `${r.state} ${r.kind} license`, "/compliance/licenses"));
    }
    case "water_profile": {
      const rows = await unwrap(ctx.db.from(L.water_profile.table).select(L.water_profile.select).eq("brewery_id", b).regexIMatch("name", prefix).limit(LIMIT)) as Row[];
      return rows.map((r) => hit(r.id as string, L.water_profile.label(r), "Water profile", "/catalog/water-profiles"));
    }
  }
}

/** An order's state in the words the Orders list uses: a shipped order says what happened at its stop. */
function orderState(r: Row) {
  const shipments = r.shipments as { deliveries: { outcome: DeliveryOutcome | null }[] }[];
  return shownState(r.status as OrderStatus, false, shipments[0]?.deliveries[0]?.outcome ?? null, false).label;
}

// The exact read is separate so a full page of text matches cannot hide it.
function withExact<T extends Row>(exact: T[], matches: T[]) {
  return [...new Map([...exact, ...matches].map(r => [r.id, r])).values()];
}

function rankHits(a: SearchHit, b: SearchHit) {
  if (a.exact !== b.exact) return a.exact ? -1 : 1;
  // A beer can have years of batches. Keep them newest first, after other matching records.
  if (a.kind === "batch" || b.kind === "batch") return Number(a.kind === "batch") - Number(b.kind === "batch");
  return a.label.localeCompare(b.label);
}

defineQuery({
  name: "search_entities",
  description: "Search SKUs, orders, invoices, lots, material lots, customers, purchase orders, batches, packaging runs, transfers, routes, recipes, vessels, vendors, ship-tos, materials, keg pools, bins, state licenses and water profiles. Match name prefixes, then names and permitted aliases in which every typed word starts a word, in any order; customer aliases, SKU brand aliases, recipe and batch brand names and aliases, and recipe names on batches without a brand are included. Document numbers (ORD-, INV-, CM-, PO-, B-, RUN-, TRF-) match exactly; invoices and credit memos share one number series, so INV- and CM- each find either; customer PO numbers on orders, finished-lot codes and license numbers match prefixes. Supplier-lot codes and material names also match text anywhere after the prefix pass. A bare number matches every numbered kind. Return at most 25 unique records: exact document numbers and lot codes first, prefix matches next, then word-start and supplier-lot contains matches marked wordMatch; alphabetical within each group except batches, newest first. Kinds without a detail page link to their list page; RLS decides the rows, kinds only narrow, and kinds whose page the caller's role cannot open are skipped",
  input: z.object({ q: z.string().trim().min(1).max(SEARCH_QUERY_MAX_LENGTH), kinds: z.array(z.enum(SEARCH_KINDS)).max(SEARCH_KINDS.length).optional() }),
  roles: ["admin", "sales", "warehouse", "brewer", "pricing_manager"],
  handler: async (ctx, i): Promise<SearchHit[]> => {
    const kinds = openableKinds(ctx, [...new Set(i.kinds?.length ? i.kinds : SEARCH_KINDS)]);
    const hits = (await Promise.all(kinds.map((k) => byKind(ctx, k, i.q)))).flat();
    hits.sort(rankHits);
    if (hits.length >= LIMIT) return hits.slice(0, LIMIT);

    const seen = new Set(hits.map(hit => `${hit.kind}:${hit.id}`));
    const words = (await Promise.all(kinds.map(k => byKind(ctx, k, i.q, true)))).flat()
      .filter(hit => !seen.has(`${hit.kind}:${hit.id}`))
      .sort(rankHits);
    return [...hits, ...words].slice(0, LIMIT);
  },
});

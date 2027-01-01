// lib/commands/portal.ts — customer-portal commands. roles: ["customer"] only;
// ctx.customerId scopes everything. Mutations call request-ledger-backed RPCs
// that derive the caller's tenant and role inside the database.
import { numberedHistorySchema, readHistory } from "./history";
import { z } from "zod";
import { invoiceCurrentTotalCents } from "@/lib/mgr/invoice-state";
import { breweryDate } from "@/lib/date-format";
import { integrationFailureCause } from "@/lib/integration-failure";
import { isoDate, completeRows, defineCommand, defineQuery, PAGE_SIZE, unwrap, CommandError, Ctx } from "./registry";
import type { QboOAuthClient } from "@/lib/qbo";
import type { Database } from "@/lib/supabase/database";

const expectedIdentity = z.object({ actorId: z.string().uuid(), customerId: z.string().uuid() }).optional();
const expectedLines = z.record(z.string().uuid(), z.number().positive()).optional().describe("The complete order-line ID to ordered quantity map from portal_order. Required when saving or placing an existing draft; omit only for a new cart or to replay a completed legacy request.");
function assertExpectedIdentity(ctx: Ctx, expected: z.infer<typeof expectedIdentity>) {
  if (expected && (expected.actorId !== ctx.userId || expected.customerId !== ctx.customerId)) {
    throw new CommandError("The signed-in account changed. Sign back in to the original account to retry this order.", 403, "permission_denied");
  }
}

const lines = z.array(z.object({
  skuId: z.string().uuid(), qty: z.number().int().positive().describe("Whole units of the SKU on this line"),
  releaseId: z.string().uuid().optional().describe("The release this line orders from (portal_catalog releases[].releaseId); omit to order from packaged stock"),
})).min(1);
/** Cart lines as the RPCs take them; a stock line carries no release_id key. */
const rpcLines = (l: z.infer<typeof lines>) => l.map(({ skuId, qty, releaseId }) => ({ sku_id: skuId, qty, ...(releaseId ? { release_id: releaseId } : {}) }));
const quoteLines = lines;
const quoteInput = z.object({
  shipToId: z.string().uuid(), poNumber: z.string().optional(), note: z.string().optional(),
  requestedShipDate: isoDate.nullable().optional(), lines: quoteLines,
});
type PortalTaxClient = Pick<QboOAuthClient, "calculateSalesTax" | "refresh">;

// Buyer invoice columns every portal invoice read needs (portal_invoices, #754).
const INVOICE_ROW = "id, invoice_no, kind, paid_at, qbo_remote_state, qbo_total_cents, qbo_balance_cents, qbo_accountant_drift, written_off_at, settled_without_payment, no_payment_due";
// Buyer order columns the portal order list and detail reads share (#788).
// The list uses only some of them; one constant keeps the two responses alike.
const ORDER_ROW = "id, customer_id, order_no, status, ship_to_id, requested_ship_date, po_number, note, created_at, shipped_at";
type PortalOrderRow = Database["public"]["Functions"]["portal_order_rows"]["Returns"][number];

function requireCustomer(ctx: Ctx): string {
  if (!ctx.customerId) throw new CommandError("not a portal customer");
  return ctx.customerId;
}

export async function quotePortalOrder(ctx: Ctx, i: z.infer<typeof quoteInput>, requestId: string, client?: PortalTaxClient) {
  const customerId = requireCustomer(ctx);
  const start = await unwrap(ctx.db.rpc("portal_quote_order", {
    p_brewery: ctx.breweryId, p_customer: customerId, p_ship_to: i.shipToId,
    p_requested: i.requestedShipDate ?? null, p_po: i.poNumber ?? null, p_note: i.note ?? null,
    p_lines: rpcLines(i.lines), p_request_id: requestId,
  })) as Record<string, unknown>;
  const { taxReady, ...pending } = start;
  if (taxReady !== true || start.taxStatus === "calculated" || typeof start.quoteId !== "string") return pending;
  // The provider-free registry/docs loader must not import the server-only credential boundary.
  const { readPortalQuoteTax, finishPortalQuoteTax } = await import("@/lib/supabase/integration-tokens");
  const claim = await readPortalQuoteTax(ctx, start.quoteId);
  if (!claim) return pending;
  const { qboConfig, QboOAuthClient, QboHttpError, refreshQboCredentials } = await import("@/lib/qbo");
  let taxCents: number;
  let stage = "quote_tax_config";
  try {
    if (!client) client = new QboOAuthClient(qboConfig());
    stage = "quote_tax_read";
    try {
      taxCents = await client.calculateSalesTax(claim.input, claim.accessToken);
    } catch (error) {
      if (!(error instanceof QboHttpError) || error.status !== 401) throw error;
      console.error("portal_quote_tax_unauthorized", integrationFailureCause(error, stage));
      // Refresh the credential that failed; if another quote already replaced it, this re-reads that one.
      stage = "quote_tax_refresh";
      const tokens = await refreshQboCredentials(ctx, client, claim, start.quoteId);
      stage = "quote_tax_read_retry";
      taxCents = await client.calculateSalesTax(claim.input, tokens.accessToken);
    }
  } catch (error) {
    console.error("portal_quote_tax_failed", integrationFailureCause(error, stage));
    // No tax or estimated total is asserted; submission revalidates the quote,
    // and the final invoice supplies tax when optional calculation is unavailable.
    return pending;
  }
  // Only the provider call falls back to "Tax pending". A failed store reaches
  // the caller: the buyer must not review a quote whose stored tax differs.
  return finishPortalQuoteTax(ctx, start.quoteId, claim.connectionId, taxCents);
}

defineCommand({
  name: "portal_quote_order", description: "Portal: freeze current prices, deposits, addresses, and optional QuickBooks tax for review",
  compensation: "Nothing to undo; a quote changes no order, and an unused one expires.",
  roles: "customer", input: quoteInput,
  handler: (ctx, i, execution) => quotePortalOrder(ctx, i, execution.requestId),
});

defineCommand({
  name: "portal_submit_quote", description: "Portal: atomically submit an unchanged reviewed quote as a new or existing draft order",
  compensation: "A buyer cannot take it back; brewery staff reverse it with cancel_order.",
  roles: "customer",
  input: z.object({ quoteId: z.string().uuid(), orderId: z.string().uuid().optional(), expectedLines, expectedIdentity }),
  handler: (ctx, i, execution) => {
    assertExpectedIdentity(ctx, i.expectedIdentity);
    return unwrap(ctx.db.rpc("portal_submit_quote", {
      p_brewery: ctx.breweryId, p_customer: requireCustomer(ctx), p_quote: i.quoteId,
      p_order: i.orderId ?? null, p_request_id: execution.requestId, p_expected_lines: i.expectedLines,
    }));
  },
});

defineCommand({
  name: "portal_create_order", description: "Portal: create a draft order for the caller's account",
  compensation: "Reverse with portal_discard_draft while the order is still a draft.",
  roles: "customer",
  input: z.object({ shipToId: z.string().uuid(), poNumber: z.string().optional(), note: z.string().optional(), requestedShipDate: isoDate.nullable().optional(), expectedIdentity, lines }),
  handler: (ctx, i, execution) => {
    const customerId = requireCustomer(ctx);
    assertExpectedIdentity(ctx, i.expectedIdentity);
    return unwrap(ctx.db.rpc("portal_create_order", {
      p_brewery: ctx.breweryId,
      p_customer: customerId,
      p_ship_to: i.shipToId,
      p_po: i.poNumber ?? null,
      p_note: i.note ?? null,
      p_requested: i.requestedShipDate ?? null,
      p_lines: rpcLines(i.lines),
      p_request_id: execution.requestId,
    }));
  },
});

defineCommand({
  name: "portal_update_draft_order", description: "Portal: replace a draft order's lines and header fields before submitting it",
  compensation: "Reverse with portal_update_draft_order and the previous values.",
  roles: "customer",
  input: z.object({ orderId: z.string().uuid(), shipToId: z.string().uuid().optional(), poNumber: z.string().optional(), note: z.string().optional(), requestedShipDate: isoDate.nullable().optional(), expectedLines, expectedIdentity, lines }),
  handler: (ctx, i, execution) => {
    assertExpectedIdentity(ctx, i.expectedIdentity);
    return unwrap(ctx.db.rpc("update_draft_order", {
      p_expected_brewery: ctx.breweryId, p_expected_customer: requireCustomer(ctx),
      p_order: i.orderId, p_ship_to: i.shipToId ?? null, p_requested: i.requestedShipDate ?? null, p_clear_requested: i.requestedShipDate === null,
      p_po: i.poNumber ?? null, p_note: i.note ?? null,
      p_lines: rpcLines(i.lines), p_request_id: execution.requestId, p_expected_lines: i.expectedLines,
    }));
  },
});

defineCommand({
  name: "portal_submit_order", description: "Portal: submit the caller's draft order to the brewery for confirmation",
  compensation: "A buyer cannot take it back; brewery staff reverse it with cancel_order.",
  roles: "customer",
  input: z.object({ orderId: z.string().uuid(), expectedIdentity }),
  handler: (ctx, i, execution) => {
    assertExpectedIdentity(ctx, i.expectedIdentity);
    return unwrap(ctx.db.rpc("submit_order", { p_order: i.orderId, p_request_id: execution.requestId, p_expected_brewery: ctx.breweryId, p_expected_customer: requireCustomer(ctx) }));
  },
});

defineCommand({
  name: "portal_discard_draft", description: "Portal: discard one of the account's saved drafts; it stays in the order history as cancelled",
  compensation: "Cannot be undone; start again with portal_create_order.",
  roles: "customer",
  input: z.object({ orderId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("portal_discard_draft", {
    p_brewery: ctx.breweryId, p_customer: requireCustomer(ctx), p_order: i.orderId, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "portal_catalog", description: "Portal: orderable SKUs with the caller's prices and their offers: badge is the packaged-stock availability (null when the SKU is not orderable from stock) and releases are the open releases, each with its ships-from and order-by dates, its own badge, fromBatch (true for a release from a planned batch, which the Pre-order page lists; false for one from packaged stock), batchId (that batch, whose releases share the ceiling; null for stock), bblPerUnit (the package's barrels), and the buyer's ceiling when one applies: limitLeftBbl (barrels of that batch still open to them, null when none or lifted) and limitLiftsOn, and lbPerBbl (pounds a barrel of that batch weighs by its latest gravity reading, null before one); bblPerUnit (the package's barrels) and packagingLb (pounds the package adds to the beer) give a unit's weight, and heightIn is how tall one keg stands or one case sits in a layer (null when not set); packageType, kegSize, unitsPerCase and palletFit (advisory: how many fill one pallet unit) describe its package; product is the brand, brandAlias its alias (null when none) and formatName the format, which name the line. A SKU with no open offer is left out",
  roles: "customer",
  input: z.object({}),
  handler: async (ctx) => {
    const customerId = requireCustomer(ctx);
    const customer = await unwrap(ctx.db.from("portal_customers").select("sale_channel_id").eq("id", customerId).eq("brewery_id", ctx.breweryId).single()) as { sale_channel_id: string };
    // portal_sku_prices is sku_prices (the grid cell where the selected
    // customer's channel meets the brand's price group and SKU format) limited
    // to active SKUs on the caller's channels; buyers cannot read skus (#788).
    // portal_availability returns only SKUs orderable from stock (the stock
    // offer); portal_releases the open releases (the release offers).
    const [prices, avail, releases] = await Promise.all([
      completeRows("Portal prices", start => ctx.db.from("portal_sku_prices").select("sku_id, sku_name, brand_name, brand_alias, format_name, unit_price_cents, package_type, keg_size, units_per_case, pallet_fit, pallet_fit_mixed, bbl_per_unit, packaging_lb, height_in", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("sale_channel_id", customer.sale_channel_id)
        .order("sku_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Portal availability", start => ctx.db.rpc("portal_availability", { p_customer: customerId }, { count: "exact" })
        .order("sku_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Portal releases", start => ctx.db.rpc("portal_releases", { p_customer: customerId }, { count: "exact" })
        .order("release_id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const badges = new Map((avail as { sku_id: string; badge: string }[]).map(a => [a.sku_id, a.badge]));
    // Names and ship dates can change between pages. Page by ID, then sort for display.
    releases.sort((a, b) => a.ships_from.localeCompare(b.ships_from));
    const offers = Map.groupBy(releases, r => r.sku_id);
    const priceRows = prices as { sku_id: string; sku_name: string; brand_name: string; brand_alias: string | null; format_name: string; unit_price_cents: number; package_type: string | null; keg_size: string | null; units_per_case: number | null; pallet_fit: number | null; pallet_fit_mixed: number | null; bbl_per_unit: number | null; packaging_lb: number; height_in: number | null }[];
    priceRows.sort((a, b) => a.brand_name.localeCompare(b.brand_name) || a.sku_name.localeCompare(b.sku_name));
    return priceRows.filter(p => badges.has(p.sku_id) || offers.has(p.sku_id)).map(p => ({
      skuId: p.sku_id, name: p.sku_name, product: p.brand_name, brandAlias: p.brand_alias, formatName: p.format_name,
      unitPriceCents: p.unit_price_cents, badge: badges.get(p.sku_id) ?? null,
      packageType: p.package_type, kegSize: p.keg_size, unitsPerCase: p.units_per_case, palletFit: p.pallet_fit, palletFitMixed: p.pallet_fit_mixed,
      bblPerUnit: p.bbl_per_unit == null ? null : Number(p.bbl_per_unit), packagingLb: Number(p.packaging_lb), heightIn: p.height_in == null ? null : Number(p.height_in),
      releases: (offers.get(p.sku_id) ?? []).map(r => ({ releaseId: r.release_id, shipsFrom: r.ships_from, ordersCloseOn: r.orders_close_on, badge: r.badge, fromBatch: r.from_batch, batchId: r.batch_id,
        bblPerUnit: r.bbl_per_unit == null ? null : Number(r.bbl_per_unit), limitLeftBbl: r.limit_left_bbl == null ? null : Number(r.limit_left_bbl), limitLiftsOn: r.limit_lifts_on,
        lbPerBbl: r.lb_per_bbl == null ? null : Number(r.lb_per_bbl) })),
    }));
  },
});

// Ceilings and suggestions (20261119160000_release_pool_ceilings.sql).
defineQuery({
  name: "portal_release_share", description: "Portal: the buyer's ceiling on a batch pool, or null when they have none: pct (percent of each pool), basePct (what it would be with every purchase counted once; null for a typed ceiling), manual (typed by the brewery) and liftDays (days before ship that it lifts)",
  roles: "customer",
  input: z.object({}),
  handler: async (ctx) => {
    const rows = await unwrap(ctx.db.rpc("portal_release_share", { p_customer: requireCustomer(ctx) })) as { pct: number; base_pct: number | null; manual: boolean; lift_days: number }[];
    const row = rows[0];
    return row ? { pct: Number(row.pct), basePct: row.manual || row.base_pct == null ? null : Number(row.base_pct), manual: row.manual, liftDays: row.lift_days } : null;
  },
});

defineQuery({
  name: "portal_suggested_order", description: "Portal: usual quantities from the buyer's last six order lines within 180 days, newest weighted most, matching style and package or otherwise package alone, less purchases on the release. Ship dates are alternatives: packages on each date jointly fit the shared batch availability after subtracting cart selections. Selected SKUs and zero suggestions are omitted. lastOn is the latest historical order date; canRoundUp permits layer rounding within that date's remaining availability. Exact pool availability is never returned. Combined carts and submissions still require validation",
  roles: "customer",
  input: z.object({ cart: z.array(lines.element).default([]).describe("Current positive cart selections across all ship dates, including stock lines; omit for an empty cart. Refresh suggestions whenever quantities or selected releases change") }),
  handler: async (ctx, input) => {
    const rows = await unwrap(ctx.db.rpc("portal_suggested_order", { p_customer: requireCustomer(ctx), p_cart: rpcLines(input.cart) })) as { release_id: string; sku_id: string; qty: number; last_on: string; can_round_up: boolean }[];
    return rows.map(r => ({ releaseId: r.release_id, skuId: r.sku_id, qty: Number(r.qty), lastOn: r.last_on, canRoundUp: r.can_round_up }));
  },
});

// Brand reference (20261119150400_portal_brand_reference.sql): each brand the
// buyer can order, with its sell-sheet fields and COLA TTB id, for the brand
// headings and reference sheet on Shop and orders. Labels are only MGR's stored
// copies, never a TTB fetch; each image loads on its own when its heading
// scrolls into view (portal_cola_label_image).
defineQuery({
  name: "portal_brands", description: "Portal: the brands on the buyer's list, each with its alias, style, ABV, description and hops, the TTB id of its COLA (null without one), and whether the brewery has the label image on file (load it with portal_cola_label_image)",
  roles: "customer",
  input: z.object({}),
  handler: async (ctx) => {
    const rows = await unwrap(ctx.db.rpc("portal_brand_rows", { p_customer: requireCustomer(ctx) })) as { brand_id: string; name: string; alias: string | null; style: string | null; abv: number | null; description: string | null; hops: string | null; ttb_id: string | null; has_label: boolean }[];
    return rows.map(r => ({ brandId: r.brand_id, name: r.name, alias: r.alias, style: r.style, abv: r.abv === null ? null : Number(r.abv), description: r.description, hops: r.hops, ttbId: r.ttb_id, hasLabel: r.has_label }));
  },
});

defineQuery({
  name: "portal_cola_label_image", description: "Portal: one brand's COLA label image on file as a data URL; dataUrl is null when the brand is not on the buyer's list or has no label on file",
  roles: "customer",
  input: z.object({ brandId: z.string().uuid() }),
  handler: async (ctx, i) => ({ dataUrl: await unwrap(ctx.db.rpc("portal_cola_label_image", { p_customer: requireCustomer(ctx), p_brand: i.brandId })) as string | null }),
});

// Pre-order lists only weeks with a batch still unreleased to this buyer.
// The view exposes no batch details beyond brand, week and listing status.
defineQuery({
  name: "portal_schedule", description: "Portal: planned batches not yet open for pre-order to this buyer, grouped by brand and expected week, and whether that brand is on the buyer's list",
  roles: "customer", input: z.object({}),
  handler: (ctx) => { requireCustomer(ctx); return unwrap(ctx.db.from("portal_schedule").select("brand_id, brand_name, planned_week, listed").eq("brewery_id", ctx.breweryId).order("planned_week").order("brand_name")); },
});

defineQuery({
  name: "portal_orders", description: "Portal: the caller's orders, newest first, one page at a time. Each row includes invoice_timing from its shipment (null before shipping). Subtract qty_refused from qty_shipped only for on_delivery. Use portal_order for one order's events and shipment.",
  roles: "customer",
  input: numberedHistorySchema({}),
  handler: async (ctx, i) => {
    const page = await readHistory(ctx.db.from("portal_orders").select(`${ORDER_ROW}, order_lines`, { count: i.page === undefined ? undefined : "exact" })
      .eq("brewery_id", ctx.breweryId).eq("customer_id", requireCustomer(ctx)).limit(i.limit + 1), i);
    if (!page.rows.length) return page;
    // shipments.order_id is unique: each order on this page contributes at most one row.
    const shipments = await unwrap(ctx.db.from("portal_shipments").select("order_id, invoice_timing")
      .in("order_id", page.rows.map(row => row.id)).limit(page.rows.length));
    const timing = new Map(shipments!.map(s => [s.order_id, s.invoice_timing]));
    return { ...page, rows: page.rows.map(row => ({ ...row, invoice_timing: timing.get(row.id) ?? null })) };
  },
});

defineQuery({
  name: "portal_order", description: "Portal: one order with lines, its event history, its changes after confirm (reason code and each line's change), and its shipment with that shipment's invoice once billed",
  roles: "customer",
  input: z.object({ orderId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const customerId = requireCustomer(ctx);
    // portal_order_rows(p_order) builds only this order; the portal_orders view
    // would build every order before filtering. .single() makes unwrap throw
    // not_found on another customer's id, so the row is never null.
    const row = await unwrap(ctx.db.rpc("portal_order_rows", { p_order: i.orderId }).select(`${ORDER_ROW}, ship_tos, order_lines`).eq("customer_id", customerId).single()) as Omit<PortalOrderRow, "brewery_id">;
    const { order_lines: ln, ...order } = row;
    const [events, changes, shipment] = await Promise.all([
      unwrap(ctx.db.from("portal_order_events").select("id, event, created_at").eq("order_id", i.orderId).order("created_at")),
      // Changes after confirm, with their reason code; never the actor or staff note.
      unwrap(ctx.db.rpc("portal_order_change_rows", { p_order: i.orderId }).order("created_at")),
      unwrap(ctx.db.from("portal_shipments").select("id, invoice_timing, shipped_at").eq("order_id", i.orderId).maybeSingle()),
    ]);
    // A view has no foreign key to embed through, so the shipment's invoice
    // (at most one: invoices.shipment_id is unique) is a second read.
    const invoices = shipment ? await unwrap(ctx.db.from("portal_invoices").select(`${INVOICE_ROW}, invoice_lines`).eq("shipment_id", shipment.id!)) : [];
    return { order, lines: ln, events, changes, shipment: shipment && { ...shipment, invoices } };
  },
});

defineQuery({
  name: "portal_invoices", description: "Portal: the caller's invoices and credit memos",
  roles: "customer",
  input: numberedHistorySchema({}),
  handler: (ctx, i) => readHistory(ctx.db.from("portal_invoices").select(`${INVOICE_ROW}, customer_id, shipment_id, issued_on, due_on, qbo_tax_cents, created_at, invoice_lines`, { count: i.page === undefined ? undefined : "exact" }).eq("brewery_id", ctx.breweryId).eq("customer_id", requireCustomer(ctx)).limit(i.limit + 1), i),
});

defineQuery({
  name: "get_portal_account", description: "Portal: the caller's customer, ship-tos with full addresses including address2, this login's membership, keg deposits held, palletRules (how the brewery stacks a pallet: maxLb, maxHeightIn, palletHeightIn and kegLayers, each a count per keg size), and today (the brewery's date, YYYY-MM-DD); peer portal users are never listed",
  roles: "customer",
  input: z.object({}),
  handler: async (ctx) => {
    const customerId = requireCustomer(ctx);
    const [palletRules, customer, shipTos, deposits, brewery] = await Promise.all([
      unwrap(ctx.db.rpc("portal_pallet_rules", { p_customer: customerId })),
      unwrap(ctx.db.from("portal_customers").select("id, name").eq("id", customerId).single()),
      unwrap(ctx.db.from("ship_tos").select("id, label, country, address1, address2, city, state, zip, is_default").eq("customer_id", customerId).order("label")),
      unwrap(ctx.db.from("portal_keg_deposits").select("keg_size, kegs_on_deposit, deposit_cents").eq("customer_id", customerId)),
      // Only this brewery's explicitly configured location while it retains
      // warehouse use, matching the quote guard. Neither customer nor staff RLS
      // checks that use; staff also see locations other than the configured one.
      unwrap(ctx.db.from("portal_brewery").select("portal_fulfillment_location_id, timezone").eq("id", ctx.breweryId).single())
        .then(async (b) => { const { portal_fulfillment_location_id: id, timezone } = b as { portal_fulfillment_location_id: string | null; timezone: string };
          return { timezone, fulfillmentSource: id ? await unwrap(ctx.db.from("locations").select("id, name").eq("id", id).contains("uses", ["warehouse"]).maybeSingle()) : null }; }),
    ]);
    return {
      customer, shipTos, fulfillmentSource: brewery.fulfillmentSource, membership: { userId: ctx.userId }, palletRules,
      // The portal refuses a requested date before this day.
      today: breweryDate(brewery.timezone),
      deposits: (deposits as { keg_size: string | null; kegs_on_deposit: number; deposit_cents: number }[])
        .filter((d) => d.kegs_on_deposit !== 0)
        .map((d) => ({ kegSize: d.keg_size, kegsOnDeposit: d.kegs_on_deposit, depositCents: d.deposit_cents })),
    };
  },
});

defineCommand({
  name: "raise_invoice_question", description: "Portal: ask the brewery about one of the caller's invoices; the question lands on the sales Today list and nothing on the invoice changes",
  compensation: "A buyer cannot withdraw it; brewery staff close it with resolve_invoice_question.",
  roles: "customer",
  input: z.object({ invoiceId: z.string().uuid(), body: z.string().trim().min(1).max(2000) }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("raise_invoice_question", { p_brewery: ctx.breweryId, p_invoice: i.invoiceId, p_body: i.body, p_request_id: execution.requestId })),
});

defineQuery({
  name: "portal_invoice", description: "Portal: one of the caller's invoices or credit memos with its lines (each with its unit price), total, the order it bills (id and order_no; null when it has no shipment), the brewery's customer-facing phone and latestQuestionOn (the brewery date of the account's latest question, or null). Another customer's id is not found.",
  roles: "customer",
  input: z.object({ invoiceId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const customerId = requireCustomer(ctx);
    // RLS already scopes to the caller's customer; the customer_id filter makes a foreign id a plain not_found
    const [row, brewery, question] = await Promise.all([
      unwrap(ctx.db.from("portal_invoices").select(`${INVOICE_ROW}, shipment_id, issued_on, due_on, qbo_tax_cents, invoice_lines`).eq("id", i.invoiceId).eq("customer_id", customerId).single()),
      unwrap(ctx.db.from("portal_brewery").select("name, customer_phone, timezone").eq("id", ctx.breweryId).single()),
      unwrap(ctx.db.rpc("portal_invoice_question_rows", { p_invoice: i.invoiceId }).select("created_at")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false }).limit(1).maybeSingle()),
    ]);
    // .single() makes unwrap throw on zero rows; the view type is just nullable.
    const { invoice_lines: lines, shipment_id: shipmentId, ...invoice } = row!;
    // The order it bills, through the buyer's own shipment and order projections (customer-scoped like the invoice).
    const shipment = shipmentId ? await unwrap(ctx.db.from("portal_shipments").select("order_id").eq("id", shipmentId).maybeSingle()) : null;
    const order = shipment?.order_id ? await unwrap(ctx.db.rpc("portal_order_rows", { p_order: shipment.order_id }).select("id, order_no").maybeSingle()) : null;
    const localTotal = (lines as { amount_cents: number }[]).reduce((n, l) => n + l.amount_cents, 0);
    const total_cents = invoiceCurrentTotalCents(invoice as { kind: "invoice" | "credit_memo"; qbo_total_cents: number | null }, localTotal);
    const { name, customer_phone, timezone } = brewery!;
    const latestQuestionOn = question ? breweryDate(timezone!, new Date(question.created_at)) : null;
    return { invoice: { ...invoice, total_cents }, lines, brewery: { name, customer_phone }, order, latestQuestionOn };
  },
});

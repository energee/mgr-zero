// lib/commands/customers.ts — customer / ship-to CRUD and the price grid's
// cells (channel × price group × format). Single-row writes call one explicit
// security-definer RPC; pass `id` to update, omit to create.
import { z } from "zod";
import { cents, CommandError, completeRows, countryCode, defineCommand, defineQuery, expectedColumns, PAGE_SIZE, stateCode, unwrap } from "./registry";
import { CUSTOMER_TYPES, PAYMENT_TERMS } from "@/lib/mgr/enums";
import { quotedSearchPattern } from "@/lib/escape-regex";
import { hasAnyRole } from "@/lib/mgr/roles";
import { shipToLabelTaken, US_ZIP } from "@/lib/mgr/ship-to-view";
import { TAX_TREATMENTS } from "@/lib/mgr/tax-treatments";
import { CUSTOMER_COLUMNS } from "@/lib/mgr/saved-columns";
import { qboUnmappedFilter, unmappedInput } from "./qbo";

const roles = ["admin", "sales"] as const;

/** An ISO alpha-2 country, US when omitted. Only a US customer or ship-to has a state. */
const country = countryCode.default("US");
/** customers_state_by_country and ship_tos_state_by_country, stated at the command boundary. */
const stateByCountry = { path: ["state"], message: "a US address needs a state; other countries have none" };
const hasStateIffUs = (i: { country: string; state?: string }) => (i.country === "US") === (i.state !== undefined);

defineCommand({
  name: "delete_customer", description: "Delete an unused customer and its ship-to addresses; preserve linked history, portal access, invitations and QuickBooks customers",
  compensation: "Reverse by creating it again with upsert_customer and upsert_ship_to; both get new IDs.",
  roles: ["admin"],
  input: z.object({ customerId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_customer", {
    p_brewery: ctx.breweryId, p_id: i.customerId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "upsert_customer", description: "Create a customer (Admin/Pricing Manager), or edit account details (Admin/Sales). Changing its sale channel requires Admin/Pricing Manager; Sales must preserve it.",
  compensation: "Reverse an edit with upsert_customer and the previous values, or remove an unused new customer with delete_customer.",
  roles: ["admin", "sales", "pricing_manager"],
  input: z.object({
    // Keep the historical raw name through request lookup; SQL trims and
    // rejects blank names only after returning any completed replay.
    id: z.string().uuid().optional().describe("The customer to edit; omit to create one"), name: z.string().min(1, "a customer name is required").describe("The customer's name"),
    // Staff only, like a brand alias; an edit without it clears it.
    alias: z.string().trim().min(1).optional(),
    type: z.enum(CUSTOMER_TYPES).describe("What kind of business the customer is"),
    country,
    state: stateCode.optional(), // home state, required for a US customer only
    // The channel is the customer's row into the price grid (§16.3) and is required.
    saleChannelId: z.string().uuid(),
    licenseNumber: z.string().optional(),
    // The vendor list (#491); omit it to keep the current term (net30 on create).
    paymentTerms: z.enum(PAYMENT_TERMS).optional(),
    // Overrides the sale channel's tax treatment for this customer's removals
    // (§16.3); omit it to inherit the channel default.
    taxTreatment: z.enum(TAX_TREATMENTS).optional(),
    releaseDelayDays: z.number().int().min(0).max(60).optional().describe("Days after a portal release opens before this customer sees it (0 to 60; 0 is right away); omit to keep it"),
    releaseSharePct: z.number().positive().max(100).multipleOf(0.01).nullable().optional().describe("Ceiling: the percent of a batch pool this customer may order until ceilings lift; null removes it, omit to keep it"),
    expected: expectedColumns(CUSTOMER_COLUMNS).optional().describe("For an edit, the customer's saved columns as get_customer last returned them; the save is refused if one has changed since; omit to save without the check"),
  }).refine(hasStateIffUs, stateByCountry),
  handler: async (ctx, i, execution) => {
    const canPrice = hasAnyRole(ctx.roles, ["admin", "pricing_manager"]);
    if ((!i.id && !canPrice) || (i.id && !hasAnyRole(ctx.roles, roles))) {
      throw new CommandError("permission denied", 403, "permission_denied");
    }
    // The RPC compares the locked channel after request replay. A pre-read
    // would reject a retry if a manager changed the channel after the save.
    return unwrap(ctx.db.rpc("upsert_customer", {
      p_brewery: ctx.breweryId, p_id: i.id ?? null, p_name: i.name, p_type: i.type, p_state: i.state ?? null,
      p_sale_channel: i.saleChannelId, p_license_no: i.licenseNumber ?? null,
      p_payment_terms: i.paymentTerms ?? null, p_tax_treatment: i.taxTreatment ?? null, p_request_id: execution.requestId,
      p_alias: i.alias ?? null, p_country: i.country, p_release_delay_days: i.releaseDelayDays ?? null,
      ...(i.releaseSharePct === null ? { p_clear_release_share: true } : i.releaseSharePct !== undefined ? { p_release_share_pct: i.releaseSharePct } : {}),
      p_expected: i.expected,
    })).catch(async (error: unknown) => {
      if (!(error instanceof CommandError) || error.code !== "permission_denied" || !i.id || canPrice) throw error;
      // Diagnose only after the locked RPC refuses the write, so completed
      // requests still replay even after a manager changes the channel.
      const current = await unwrap(ctx.db.from("customers").select("sale_channel_id").eq("brewery_id", ctx.breweryId).eq("id", i.id).maybeSingle());
      if (!current || current.sale_channel_id === i.saleChannelId) throw error;
      throw new CommandError("The sale channel differs from the customer's current channel. Sales cannot change it. Reload the customer, then reapply your account changes and save.", 409, "conflict");
    });
  },
});

defineCommand({
  name: "set_customer_sale_channel", description: "Reassign a customer's sale channel without changing account details; the channel decides its prices and default tax treatment",
  compensation: "Reverse with set_customer_sale_channel and the previous sale channel.",
  roles: ["admin", "pricing_manager"],
  input: z.object({
    customerId: z.string().uuid(), saleChannelId: z.string().uuid(),
    expected: z.strictObject({ sale_channel_id: z.string().uuid() }).optional().describe("The sale_channel_id last read from get_customer. Omit to skip the outdated-save check."),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_customer_sale_channel", {
    p_brewery: ctx.breweryId, p_customer: i.customerId, p_sale_channel: i.saleChannelId, p_request_id: execution.requestId, p_expected: i.expected,
  })),
});

defineCommand({
  name: "upsert_ship_to", description: "Create or update a ship-to address; isDefault switches the customer default, omission preserves it on edit; addresses cannot change customer",
  compensation: "Reverse an edit with upsert_ship_to and the previous values, or remove an unused, non-default address with delete_ship_to.",
  roles: [...roles],
  // A ship-to needs its label and country, and a US one its state: enough for the
  // TTB destination (user, 2026-10-15). Street, city and ZIP stay optional until
  // known; a US ZIP, when given, must be valid.
  input: z.object({
    id: z.string().uuid().optional().describe("The ship-to to edit; omit to create one"), customerId: z.string().uuid(), label: z.string().trim().min(1, "Enter a ship-to label.").describe("A short name for this address, unique per customer"),
    country,
    address1: z.string().min(1).optional(), address2: z.string().optional(),
    city: z.string().min(1).optional(), state: stateCode.optional(), zip: z.string().trim().min(1).optional(),
    isDefault: z.boolean().optional(),
  }).refine(hasStateIffUs, stateByCountry)
    // `when` runs the ZIP shape check even while another field is missing.
    .refine(i => i.country !== "US" || !i.zip || US_ZIP.test(i.zip), {
      path: ["zip"], message: "a 5-digit ZIP code or ZIP+4", when: p => typeof (p.value as { zip?: unknown } | undefined)?.zip === "string",
    }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_ship_to", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_customer: i.customerId, p_label: i.label,
    p_address1: i.address1 ?? null, p_address2: i.address2 ?? null, p_city: i.city ?? null, p_state: i.state ?? null,
    p_zip: i.zip ?? null, p_request_id: execution.requestId, p_is_default: i.isDefault ?? null, p_country: i.country,
  })).catch((error: unknown) => {
    // ship_tos_customer_label_key refused the label (#1487): say so in the
    // form's own words, under Label.
    if (!(error instanceof CommandError) || error.issues?.[0]?.path[0] !== "label") throw error;
    const message = shipToLabelTaken(i.label);
    throw new CommandError(message, 409, "conflict", [{ path: ["label"], code: "duplicate", message }]);
  }),
});

defineCommand({
  name: "delete_ship_to", description: "Delete a ship-to address no order names; the customer's default ship-to is refused until another ship-to is the default",
  compensation: "Reverse by adding the address again with upsert_ship_to; it gets a new ID.",
  roles: [...roles],
  input: z.object({ shipToId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_ship_to", {
    p_brewery: ctx.breweryId, p_id: i.shipToId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_portal_fulfillment_source", description: "Set the warehouse used for customer portal orders",
  compensation: "Reverse with set_portal_fulfillment_source and the previous location.",
  roles: ["admin"],
  input: z.object({ locationId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_portal_fulfillment_source", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_request_id: execution.requestId,
  })),
});

// The near-duplicate warning under a name field (docs/plans/near-duplicate-names.md). The database
// function checks the caller's roles for the kind being created or edited.
defineQuery({
  name: "find_similar_names",
  description: "Up to three existing customer, vendor, material or brand names close to a typed name (spelling, case, punctuation, accents; a customer's or brand's alias counts), closest first; only for roles that may create or edit that kind",
  roles: ["admin", "sales", "warehouse", "brewer", "pricing_manager"],
  input: z.object({
    kind: z.enum(["customer", "vendor", "material", "brand"]).describe("Which records to compare against"),
    name: z.string().trim().min(1).max(120).describe("The typed name"),
    excludeId: z.string().uuid().optional().describe("The record being edited, left out of the answer"),
  }),
  handler: (ctx, i) => unwrap(ctx.db.rpc("similar_names", {
    p_brewery: ctx.breweryId, p_kind: i.kind, p_name: i.name, p_exclude: i.excludeId,
  })),
});

defineQuery({
  name: "list_customers", description: "Customers alphabetical with sale channel name; optionally only those whose name or alias contains q; unmapped keeps only those with no QuickBooks id in the connected company",
  roles: ["admin", "sales", "warehouse", "pricing_manager"],
  input: z.object({
    includeShipTos: z.boolean().optional().describe("Include ship-to picker options for each customer"),
    missingPortalEmail: z.boolean().optional().describe("Admin/Sales only: customers without a current portal login email"),
    q: z.string().trim().max(100).optional().describe("Only customers whose name or alias contains this text"),
    unmapped: unmappedInput,
  }),
  // Paged past PostgREST's 1000-row cap (#475); id breaks name ties so pages never overlap.
  handler: async (ctx, i) => {
    if (i.missingPortalEmail && !hasAnyRole(ctx.roles, ["admin", "sales"])) throw new CommandError("permission denied", 403, "permission_denied");
    const pattern = i.q && quotedSearchPattern(i.q);
    const unmapped = i.unmapped ? await qboUnmappedFilter(ctx, "qbo_customer_id") : null;
    return completeRows("Customer list", start => {
    const columns = i.includeShipTos ? "*, sale_channels(name), shipTos:ship_tos(id, label, is_default)" : "*, sale_channels(name)";
    const base = i.missingPortalEmail
      ? ctx.db.rpc("customers_missing_portal_email", { p_brewery: ctx.breweryId }, { count: "exact" }).select(columns)
      : ctx.db.from("customers").select(columns, { count: "exact" }).eq("brewery_id", ctx.breweryId);
    const searched = pattern ? base.or(`name.imatch.${pattern},alias.imatch.${pattern}`) : base;
    const query = (unmapped ? searched.or(unmapped) : searched).order("name").order("id");
    return (i.includeShipTos ? query.order("label", { referencedTable: "shipTos" }) : query).range(start, start + PAGE_SIZE - 1);
    });
  },
});

defineQuery({
  name: "count_customers_missing_portal_email", description: "Count customers without a current portal login email; presence does not imply deliverability or sending",
  roles: [...roles], input: z.object({}),
  handler: async ctx => {
    const result = await ctx.db.rpc("customers_missing_portal_email", { p_brewery: ctx.breweryId }, { count: "exact", head: true });
    await unwrap(Promise.resolve(result));
    if (result.count === null) throw new CommandError("Email readiness count unavailable", 500, "db_error");
    return result.count;
  },
});

defineQuery({
  name: "get_customer", description: "One customer with its sale channel name and ship-tos; inUse says the customer is linked to QuickBooks or has an order, invoice or keg event, any of which makes delete_customer refuse it; omitted when the caller cannot check history",
  roles: ["admin", "sales", "warehouse", "pricing_manager"],
  input: z.object({ customerId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const customer = await unwrap(ctx.db.from("customers").select("*, sale_channels(name)").eq("brewery_id", ctx.breweryId).eq("id", i.customerId).single());
    // Its own statement: tests/unpaged-reads.test.ts counts this unpaged read up to the semicolon.
    const shipTos = await unwrap(ctx.db.from("ship_tos").select().eq("brewery_id", ctx.breweryId).eq("customer_id", i.customerId).order("label"));
    // Pricing-only callers cannot check history; omit inUse rather than
    // claiming the customer is unused or exposing whether it has orders.
    if (!hasAnyRole(ctx.roles, ["admin", "sales", "warehouse"])) return { customer, shipTos };
    const references = await Promise.all((["orders", "invoices", "keg_events"] as const).map(table =>
      unwrap(ctx.db.from(table).select("id").eq("brewery_id", ctx.breweryId).eq("customer_id", i.customerId).limit(1))));
    return { customer, shipTos, inUse: customer?.qbo_customer_id != null || references.some(rows => Boolean(rows?.length)) };
  },
});

// The price grid (spec 2026-09-07-mgr-pricing-grid-naming): one cell per
// sale channel × price group × format. A SKU's price is its brand's group and
// its format read off its customer's channel — there is no per-SKU exception.
defineQuery({
  name: "list_channel_prices", description: "The price grid: one cell per sale channel × price group × format (integer cents); saleChannelId narrows it to one channel",
  roles: ["admin", "sales", "pricing_manager"],
  input: z.object({ saleChannelId: z.string().uuid().optional() }),
  // Paged past PostgREST's 1000-row cap (#424): channels × groups × formats
  // outgrows it. Ordered by the primary key so pages never overlap.
  handler: (ctx, i) => completeRows("Price grid", start => {
    const q = ctx.db.from("channel_prices").select("*, price_groups(name, position), formats(name)", { count: "exact" }).eq("brewery_id", ctx.breweryId);
    return (i.saleChannelId ? q.eq("sale_channel_id", i.saleChannelId) : q)
      .order("sale_channel_id").order("price_group_id").order("format_id").range(start, start + PAGE_SIZE - 1);
  }),
});

defineCommand({
  name: "set_channel_price", description: "Fill one cell of the price grid: every SKU on that group and format sells at it on that channel",
  compensation: "Reverse with set_channel_price and the previous price, or clear_channel_price if the cell was empty.",
  roles: ["admin", "pricing_manager"],
  input: z.object({ saleChannelId: z.string().uuid(), priceGroupId: z.string().uuid(), formatId: z.string().uuid(), unitPriceCents: cents }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_channel_price", {
    p_brewery: ctx.breweryId, p_sale_channel: i.saleChannelId, p_price_group: i.priceGroupId, p_format: i.formatId,
    p_unit_price_cents: i.unitPriceCents, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "clear_channel_price", description: "Empty one cell of the price grid; SKUs on that group and format become unpriced on that channel",
  compensation: "Reverse with set_channel_price and the previous price.",
  roles: ["admin", "pricing_manager"],
  input: z.object({ saleChannelId: z.string().uuid(), priceGroupId: z.string().uuid(), formatId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("clear_channel_price", {
    p_brewery: ctx.breweryId, p_sale_channel: i.saleChannelId, p_price_group: i.priceGroupId, p_format: i.formatId, p_request_id: execution.requestId,
  })),
});

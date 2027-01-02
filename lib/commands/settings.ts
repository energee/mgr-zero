// lib/commands/settings.ts — brewery-wide and per-person display preferences.
// The gravity unit a brewer reads and types in, and (Program 10) the
// brewery basics Settings edits: get_brewery / update_brewery.
// Gravity is STORED in degrees Plato everywhere and nothing here changes that
// (Ted's ruling, 2026-09-07); these commands only decide what the screens
// print and how a typed value is read back (lib/mgr/gravity-unit.ts does that
// half). The brewery default lives on breweries.gravity_unit, a member's
// override on their own brewery_users row, and null there means "follow the
// brewery".
import { z } from "zod";
import { CommandError, cents, completeRows, isoDate, defineCommand, definePreTenantQuery, defineQuery, PAGE_SIZE, phone, unwrap, STAFF_ROLES } from "./registry";
import { GRAVITY_UNITS, type GravityUnit } from "@/lib/mgr/gravity-unit";
import { KEG_SIZES } from "@/lib/mgr/enums";
import { chatModelFromSettings, DEFAULT_CHAT_MODEL, MODEL_ID } from "@/lib/chat/models";
import { PG_INT_MAX } from "@/lib/mgr/quantity-input";
import { INVOICE_ADDRESS_MAX } from "@/lib/mgr/settings-view";

defineQuery({
  name: "get_gravity_unit",
  description: "The gravity display unit in force for the caller: the brewery default, their own override (null = none), and the effective one",
  input: z.object({}),
  roles: STAFF_ROLES,
  handler: async (ctx) => {
    const [brewery, membership] = await Promise.all([
      unwrap(ctx.db.from("staff_brewery").select("gravity_unit").eq("id", ctx.breweryId).single()),
      unwrap(ctx.db.from("brewery_users").select("gravity_unit")
        .eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId).single()),
    ]);
    const breweryUnit = (brewery?.gravity_unit ?? "plato") as GravityUnit;
    const mine = (membership?.gravity_unit ?? null) as GravityUnit | null;
    return { brewery: breweryUnit, mine, effective: mine ?? breweryUnit };
  },
});

defineCommand({
  name: "set_brewery_agents_enabled", agentHidden: true,
  description: "Allow or stop outside agents, such as Claude or ChatGPT, for this brewery. Off stops every connected agent at once",
  compensation: "Reverse with set_brewery_agents_enabled and the opposite value.",
  input: z.object({ enabled: z.boolean() }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brewery_agents_enabled", {
    p_brewery: ctx.breweryId, p_enabled: i.enabled, p_request_id: execution.requestId,
  })),
});

// Jev kind suggestions use the brewery's own TypeSafe key (docs/plans/jev-suggestions.md).
// The key is write-only: no operation returns it, only whether one is saved and its last four
// characters. The key operations reach a credential, so agents never see them; the token
// boundary is imported dynamically to keep the registry provider-free (tests/agent-hidden.test.ts).
defineQuery({
  name: "get_brewery_suggestion_settings", agentHidden: true,
  description: "Whether this brewery has a TypeSafe key saved (and its last four characters only), whether kind suggestions for new materials are on, and the last 30 days of suggestion outcomes (asked, suggested, kept, changed)",
  input: z.object({}), roles: ["admin"],
  handler: async (ctx) => {
    const tokens = await import("@/lib/supabase/integration-tokens");
    const [status, outcomes] = await Promise.all([tokens.readBreweryTypeSafeKeyStatus(ctx), tokens.readMaterialKindSuggestionOutcomes(ctx)]);
    return { ...status, outcomes };
  },
});

defineCommand({
  name: "set_brewery_typesafe_key", agentHidden: true,
  description: "Save or replace this brewery's TypeSafe API key, or remove it with null; a new key is checked with TypeSafe first and refused if TypeSafe does not accept it; answers with the saved status and last four characters, never the key",
  compensation: "Cannot be undone: a replaced or removed key is never readable. Paste the previous key again with set_brewery_typesafe_key.",
  input: z.object({ apiKey: z.string().trim().min(8).max(500).nullable().describe("The TypeSafe API key, or null to remove it") }),
  roles: ["admin"],
  handler: async (ctx, i, execution) => {
    // Only an Admin may spend a model call on a pasted key; the database function rechecks before saving.
    if (i.apiKey !== null) {
      const check = await (await import("@/lib/suggest-material-category")).checkTypeSafeKey(i.apiKey);
      if (check === "refused") throw new CommandError("TypeSafe did not accept this key. Check it and paste it again.");
      if (check === "unreachable") throw new CommandError("TypeSafe could not be reached to check this key. Try again.", 502, "upstream_unavailable");
    }
    return (await import("@/lib/supabase/integration-tokens")).setBreweryTypeSafeKey(ctx, i.apiKey, execution.requestId);
  },
});

defineCommand({
  name: "set_brewery_suggestions_enabled", agentHidden: true,
  description: "Turn kind suggestions for new materials on or off for this brewery. On sends new material names to TypeSafe with the brewery's saved key",
  compensation: "Reverse with set_brewery_suggestions_enabled and the opposite value.",
  input: z.object({ enabled: z.boolean() }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brewery_suggestions_enabled", {
    p_brewery: ctx.breweryId, p_enabled: i.enabled, p_request_id: execution.requestId,
  })),
});

definePreTenantQuery({
  name: "list_my_agent_breweries",
  description: "The breweries this person works at, each with whether outside agents are allowed there",
  input: z.object({}),
  handler: async (ctx) => {
    const rows = await completeRows("Brewery list", start => ctx.db.rpc("list_my_agent_breweries", {}, { count: "exact" })
      .order("name").order("id").range(start, start + PAGE_SIZE - 1));
    return rows.map(row => ({ id: row.id, name: row.name, timezone: row.timezone, agentsEnabled: row.agents_enabled }));
  },
});

defineCommand({
  name: "set_brewery_gravity_unit",
  description: "Set the brewery-wide default unit gravity is shown and entered in (storage stays degrees Plato)",
  compensation: "Reverse with set_brewery_gravity_unit and the previous unit.",
  input: z.object({ unit: z.enum(GRAVITY_UNITS).describe("The unit gravity is shown and entered in") }),
  roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brewery_gravity_unit", {
    p_brewery: ctx.breweryId, p_unit: i.unit, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_my_gravity_unit",
  description: "Set your own gravity display unit, or null to follow the brewery default",
  compensation: "Reverse with set_my_gravity_unit and the previous unit, or null to follow the brewery.",
  input: z.object({ unit: z.enum(GRAVITY_UNITS).nullable().describe("Your gravity unit; null follows the brewery default") }),
  roles: STAFF_ROLES,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_my_gravity_unit", {
    p_brewery: ctx.breweryId, p_unit: i.unit, p_request_id: execution.requestId,
  })),
});

const readingDueHours = z.number().int().min(1).max(168);
const gatewayModel = z.string().trim().min(3).max(200).regex(MODEL_ID);
const BREWERY_COLUMNS = "id, name, timezone, ttb_registry_no, customer_phone, invoice_address, fermentation_reading_due_hours, days_to_package, gravity_unit, portal_fulfillment_location_id, books_opened_on, agents_enabled, fractional_order_quantities, release_open_pct, release_order_by_days, release_cap_lift_days, release_digest_dow, release_share_window_days, release_stock_multiplier, release_max_share_pct, pallet_rules, label_price_per_1000_cents, label_break_qty, label_break_price_per_1000_cents, label_vendor:vendors!breweries_label_vendor_id_id_fkey(id, name)";

defineQuery({
  name: "get_brewery",
  description: "The current brewery's basics: name, timezone, TTB registry number, customer-facing phone, the address printed on invoices, reading-overdue hours, days to package, gravity unit, portal fulfillment warehouse, the books-opened date, whether orders take fractional quantities, the release defaults, the pallet rules, and the label settings: the label vendor (id and name, even when inactive), its price per 1,000 labels and the optional quantity break, in whole cents",
  input: z.object({}), roles: ["admin", "sales", "warehouse", "brewer"],
  handler: (ctx) => unwrap(ctx.db.from("breweries").select(BREWERY_COLUMNS).eq("id", ctx.breweryId).single()),
});

defineCommand({
  name: "update_brewery",
  description: "Edit the brewery's name and timezone from Settings (admin). Omit the TTB registry number, customer-facing phone or invoice address to keep it, or send a blank to clear it. Buyers see this phone in the portal and order confirmation emails. The invoice address prints under the brewery's name on invoices and credit memos. Omit the hours until a fermentation reading is overdue to keep the current value.",
  compensation: "Reverse with update_brewery and the previous values; after the first filing the timezone cannot change.",
  roles: ["admin"],
  input: z.object({
    name: z.string().trim().min(1).describe("The brewery's name"), timezone: z.string().trim().min(1),
    ttbRegistryNo: z.string().trim().optional(), customerPhone: phone.optional(),
    invoiceAddress: z.string().trim().max(INVOICE_ADDRESS_MAX).optional(),
    readingDueHours: readingDueHours.optional(),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_brewery", {
    p_brewery: ctx.breweryId, p_name: i.name, p_timezone: i.timezone,
    // Null keeps the saved value. An empty string explicitly clears it.
    p_ttb_registry_no: i.ttbRegistryNo ?? null, p_customer_phone: i.customerPhone ?? null,
    p_reading_due_hours: (i.readingDueHours ?? null) as number,
    p_request_id: execution.requestId, p_invoice_address: i.invoiceAddress,
  })),
});

defineQuery({
  name: "get_brewery_ai_model", description: "Read the brewery-wide AI Gateway model used by Ask MGR",
  input: z.object({}), roles: STAFF_ROLES,
  handler: async (ctx) => {
    const row = await unwrap(ctx.db.from("staff_brewery").select("ai_model").eq("id", ctx.breweryId).single()) as { ai_model: string | null };
    return { model: chatModelFromSettings({ ai_model: row.ai_model }, process.env.AI_GATEWAY_MODEL ?? DEFAULT_CHAT_MODEL) };
  },
});

defineCommand({
  name: "set_brewery_ai_model", description: "Set the brewery-wide AI Gateway model used by Ask MGR",
  compensation: "Reverse with set_brewery_ai_model and the previous model.",
  input: z.object({ model: gatewayModel }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brewery_ai_model", {
    p_brewery: ctx.breweryId, p_model: i.model, p_request_id: execution.requestId,
  })),
});

// Cadence has one stored value and one database constraint (1–168 hours).
defineQuery({
  name: "get_brewery_operating_defaults", description: "Read the brewery timezone and fermentation reading cadence",
  input: z.object({}), roles: ["admin"],
  handler: (ctx) => unwrap(ctx.db.from("breweries").select("timezone, fermentation_reading_due_hours").eq("id", ctx.breweryId).single()),
});
// The day compliance reports start counting. Earlier ledger rows (imported
// history) stay visible everywhere else; null counts everything. The RPC
// freezes the value after any filed snapshot; an unchanged value remains a no-op.
defineCommand({
  name: "set_books_opened_on", description: "Set or clear the day compliance reports start counting the ledger before any report is filed (admin); after filing, only the unchanged value is allowed",
  compensation: "Reverse with set_books_opened_on before the first filing, or correct_reporting_basis after it.",
  input: z.object({ booksOpenedOn: isoDate.nullable() }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brewery_books_opened_on", {
    p_brewery: ctx.breweryId, p_books_opened_on: i.booksOpenedOn, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_release_defaults", description: "Set the brewery's release defaults: the percent of a planned batch the release form opens to wholesale, the days before ship that ordering closes by default and that customer ceilings lift, the history window, stock multiplier and maximum for calculated ceilings (a null window calculates none), and the weekday the release digest is sent (null sends none)",
  compensation: "Reverse with set_release_defaults and the previous values.",
  input: z.object({
    openPct: z.number().int().min(1).max(100).describe("Percent of a planned batch opened to wholesale by default"),
    orderByDays: z.number().int().min(0).max(60).describe("Days before ship that ordering closes by default"),
    capLiftDays: z.number().int().min(0).max(90).describe("Days before ship that customer ceilings stop applying"),
    shareWindowDays: z.number().int().min(7).max(730).nullable().describe("Days of purchases a calculated ceiling looks back over; null calculates none"),
    stockMultiplier: z.number().min(1).max(10).multipleOf(0.01).describe("How many times a barrel bought from stock counts toward a calculated ceiling"),
    maxSharePct: z.number().int().min(1).max(100).describe("The most a calculated ceiling can be, in percent of a pool"),
    digestDay: z.number().int().min(0).max(6).nullable().describe("Weekday the release digest is sent, 0 Sunday to 6 Saturday; null sends none"),
  }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_release_defaults", {
    p_brewery: ctx.breweryId, p_open_pct: i.openPct, p_order_by_days: i.orderByDays, p_cap_lift_days: i.capLiftDays,
    p_share_window_days: i.shareWindowDays as number, p_stock_multiplier: i.stockMultiplier, p_max_share_pct: i.maxSharePct,
    p_digest_dow: i.digestDay as number, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_fractional_order_quantities",
  description: "Allow or stop fractional quantities, such as 2.5 cases, on staff orders, picks and shipments. Kegs are always whole, and an order that already has a fraction keeps it",
  compensation: "Reverse with set_fractional_order_quantities and the opposite value.",
  input: z.object({ enabled: z.boolean() }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_fractional_order_quantities", {
    p_brewery: ctx.breweryId, p_enabled: i.enabled, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_pallet_rules", description: "Set how the brewery stacks a pallet, which the portal uses for the buyer's pallet line and Fill the pallet: the most a pallet carries in pounds, the tallest a loaded pallet stands and the empty pallet's own height in inches (layers stack in the room between, each as tall as its format's height), and the ways one keg layer loads (each a count per keg size; a pallet carries at most two keg layers). Advisory: nothing is enforced",
  compensation: "Reverse with set_pallet_rules and the previous values.",
  input: z.object({
    maxLb: z.number().int().min(1).max(10000).describe("The most one pallet carries, in pounds"),
    maxHeightIn: z.number().int().min(12).max(120).describe("The tallest a loaded pallet stands from the floor, in inches"),
    palletHeightIn: z.number().min(0).max(24).multipleOf(0.1).describe("The empty pallet's own height in inches, taken off maxHeightIn to get the room for layers"),
    kegLayers: z.array(z.object(Object.fromEntries(KEG_SIZES.map((size) => [size, z.number().int().min(1).max(500).optional().describe("Kegs of this size in the layer; omit for none")])))
      .refine((layer) => Object.values(layer).some(Boolean), { message: "Give each keg layer at least one keg" }))
      .max(50).describe("The ways one keg layer loads, each a count per keg size with at least one keg, such as { half_bbl: 6, sixth_bbl: 6 }; empty uses each format's pallet fit"),
  }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_pallet_rules", { p_brewery: ctx.breweryId, p_rules: i, p_request_id: execution.requestId })),
});

defineCommand({
  name: "set_brewery_operating_defaults", description: "Change the brewery fermentation reading cadence in hours, optionally its days-to-package estimate for projected batch packaging demand, and optionally the label settings: the label vendor, its price per 1,000 labels and a quantity break. The four label fields are sent together or not at all; omitted, the stored ones are kept",
  compensation: "Reverse with set_brewery_operating_defaults and the previous values.",
  input: z.object({
    readingDueHours, daysToPackage: z.number().int().min(1).max(120).optional().describe("Days from brewing (or the planned brew date) to projected packaging; omit to keep the current value"),
    labelVendorId: z.string().uuid().nullable().optional().describe("The vendor that prints the labels; null is None. Changing it is refused while any draft PO contains a label item, naming the draft to resolve first. A different vendor moves label items still at the old vendor; None clears those defaults but keeps their typed costs. Setting a vendor again restores empty defaults; an item at another vendor keeps it"),
    labelPricePer1000Cents: cents.nullable().optional().describe("What 1,000 labels cost, in whole cents; required with a vendor. A new price moves every label item still at the old one; an item at any other price, such as one typed by hand, keeps it"),
    labelBreakQty: z.number().int().min(1).max(PG_INT_MAX).nullable().optional().describe("An order of this many labels or more uses the break price; null with a null break price means no break"),
    labelBreakPricePer1000Cents: cents.nullable().optional().describe("The break price per 1,000 labels, in whole cents, below the label price"),
  }).refine((i) => {
    const sent = [i.labelVendorId, i.labelPricePer1000Cents, i.labelBreakQty, i.labelBreakPricePer1000Cents].filter((value) => value !== undefined).length;
    return sent === 0 || sent === 4;
  }, { message: "Send the label vendor, label price and both break fields together, or none of them" }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_brewery_operating_defaults", {
    p_brewery: ctx.breweryId, p_reading_due_hours: i.readingDueHours, p_request_id: execution.requestId,
    p_days_to_package: i.daysToPackage,
    // null is None; the generated Args omit null, hence the casts.
    ...(i.labelVendorId !== undefined && {
      p_set_label: true, p_label_vendor: i.labelVendorId as string, p_label_price_per_1000_cents: i.labelPricePer1000Cents as number,
      p_label_break_qty: i.labelBreakQty as number, p_label_break_price_per_1000_cents: i.labelBreakPricePer1000Cents as number,
    }),
  })),
});

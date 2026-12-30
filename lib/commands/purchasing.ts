import { MATERIAL_QTY_MAX, MATERIAL_QTY_MIN, PG_INT_MAX } from "@/lib/mgr/quantity-input";
// lib/commands/purchasing.ts — vendors, materials, contracts, purchase orders
// (draft → edit → mark sent → receive), drafting POs from planning gaps, and material
// cycle counts. Lead time is the vendor's (spec 2026-09-07 §3); open balance,
// observed lead time and contract drawdown are views, never stored (§2–§4);
// marking a PO sent is an attestation, so no email leaves here (§1).
import { z } from "zod";
import { email } from "@/lib/mgr/email";
import { isoDate, completeRows, defineCommand, defineQuery, cents, inChunks, priceCents, PAGE_SIZE, phone, unwrap, CommandError, type Ctx } from "./registry";
import { MATERIAL_CATEGORIES, PACK_NAMES, PAYMENT_TERMS, UOMS, type PackName } from "@/lib/mgr/enums";
import type { LabelBrand } from "@/lib/mgr/labels";
import type { MaterialDraft } from "@/lib/mgr/planning-view";
import { OPEN_PO_STATUSES } from "@/lib/mgr/receive-po-view";
import { escapeRegex } from "@/lib/escape-regex";
import { poNo } from "@/lib/mgr/doc-no";
import { qboUnmappedFilter, unmappedInput } from "./qbo";
import type { Database } from "@/lib/supabase/database";

const PURCHASING = ["admin", "warehouse", "brewer"] as const;
// Purchase orders are the warehouse's: a brewer reads materials and vendors but
// does not place or receive orders (Purchase orders / Receive PO screens).
const PO_ROLES = ["admin", "warehouse"] as const;
// 'direct' (MGR sends the email) is not offered until a provider is approved (spec §1).
const SENT_VIA = ["mailto", "external"] as const;
/** A purchase-order line's or contract's quantity in purchase units, stored as numeric(14,4) above zero. */
const purchaseQty = z.number().min(MATERIAL_QTY_MIN, "Enter a quantity of at least 0.0001.").max(MATERIAL_QTY_MAX);

defineCommand({
  name: "upsert_vendor", description: "Create or edit a supplier: contact, payment terms, and the typed lead time, in business days, that Planning dates a buy-by from",
  compensation: "Reverse an edit with upsert_vendor and the previous values; a new vendor cannot be deleted, only set inactive.",
  input: z.object({
    id: z.string().uuid().optional().describe("The vendor to edit; omit to create one"),
    name: z.string().trim().min(1).describe("The vendor's name"),
    email: email.optional(),
    phone: phone.optional(),
    leadTimeDays: z.number().int().nonnegative().max(PG_INT_MAX).optional(),
    paymentTerms: z.enum(PAYMENT_TERMS).optional(),
    active: z.boolean().optional(),
  }),
  roles: [...PURCHASING],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_vendor", {
    p_brewery: ctx.breweryId, p_vendor: i.id ?? null, p_name: i.name, p_email: i.email ?? null, p_phone: i.phone ?? null,
    p_lead_time_days: i.leadTimeDays ?? null, p_payment_terms: i.paymentTerms ?? null, p_active: i.active ?? null,
    p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "upsert_material",
  description: "Create or edit a material definition: kind, base and purchase units with the factor between them, the word one purchase unit is sold by, lot tracking, default vendor, extract potential, alpha acid, and the typed price of one purchase unit. A base unit change is refused for a brand's label or once movements, recipe ingredients, format BOM lines, PO lines, contracts, transfer lines or brew pulls use the material; a purchase unit or factor change is refused only once PO lines or contracts do",
  compensation: "Reverse an edit with upsert_material and the previous values; a new material cannot be deleted, only set inactive.",
  input: z.object({
    id: z.string().uuid().optional().describe("The material to edit; omit to create one"),
    name: z.string().trim().min(1).describe("The material's name"),
    category: z.enum(MATERIAL_CATEGORIES).describe("What kind of material this is"),
    baseUom: z.enum(UOMS),
    purchaseUom: z.enum(UOMS),
    // Omitted on an edit keeps the factor the material had (#589); a new material defaults to 1.
    // Four decimals, like a receipt count: receive_purchase_order refuses a count × factor
    // past four base-unit decimals, so 453.59237 g per lb would refuse every whole-lb receipt.
    purchaseUomFactor: z.number().positive().multipleOf(0.0001, "Base units per purchase unit takes at most four decimal places.").optional(),
    lotTracked: z.boolean().optional(),
    defaultVendorId: z.string().uuid().optional(),
    reorderPoint: z.number().nonnegative().optional(),
    active: z.boolean().optional(),
    // SG-style, per pound per gallon: 1.037 means 37 PPG (lib/recipe-gravity.ts).
    // The bounds catch the usual typo of points (37) for a gravity; 1.000 is
    // allowed for a mash ingredient that carries no extract (rice hulls).
    // Omitted on an edit keeps the potential the material had.
    extractPotential: z.number().min(1).max(1.05).optional(),
    // Percent, as printed on the hop bag; recipe IBU reads it (lib/recipe-ibu.ts).
    // Omitted on an edit keeps the alpha acid the material had.
    alphaAcid: z.number().gt(0).max(30).optional(),
    // Omitted on an edit keeps the word the material had, so an edit cannot clear one.
    packName: z.enum(PACK_NAMES).optional().describe("The word one purchase unit is sold by, so a recipe line of whole packs reads in them (23 bags)"),
    // Omitted on an edit keeps the price the material had. Recipe cost reads it only until the material is received.
    purchaseUnitCostCents: priceCents.optional().describe("The price of one purchase unit in cents, to at most four decimal places (8.25); a recipe costs the material at it until a purchase order receipt gives a cost"),
  }),
  roles: [...PURCHASING],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_material", {
    p_brewery: ctx.breweryId, p_material: i.id ?? null, p_name: i.name, p_category: i.category, p_base_uom: i.baseUom,
    p_purchase_uom: i.purchaseUom, p_purchase_uom_factor: i.purchaseUomFactor ?? null, p_lot_tracked: i.lotTracked ?? null,
    p_default_vendor: i.defaultVendorId ?? null, p_reorder_point: i.reorderPoint ?? null, p_active: i.active ?? null,
    p_extract_potential: i.extractPotential ?? null, p_alpha_acid: i.alphaAcid ?? null, p_pack_name: i.packName ?? null,
    p_purchase_unit_cost_cents: i.purchaseUnitCostCents ?? null,
    p_request_id: execution.requestId,
  })),
});

// A suggested kind for Add material (docs/plans/jev-suggestions.md). The model and the brewery's
// key load dynamically, so the registry stays provider-free (tests/agent-hidden.test.ts);
// agents never call it, because it sends brewery text to an outside model. The key read returns
// null unless an Admin saved a TypeSafe key and turned "Suggest kinds for new materials" on.
defineQuery({
  name: "suggest_material_category", agentHidden: true,
  description: "Suggest a kind for a new material from its name, or none; never saves a material, only counts the answer for the Settings outcome line; off unless an Admin saved the brewery's TypeSafe key and turned suggestions on",
  input: z.object({ name: z.string().trim().min(1).max(120).describe("The new material's name") }),
  roles: [...PURCHASING],
  handler: async (ctx, i) => {
    const tokens = await import("@/lib/supabase/integration-tokens");
    const apiKey = await tokens.readBreweryTypeSafeKey(ctx);
    if (!apiKey) return { category: null, probability: null };
    const [{ resolveDecisionModel, SUGGESTION_MODEL }, { suggestMaterialCategory }] = await Promise.all([
      import("@/lib/mgr/material-category-suggestion"), import("@/lib/suggest-material-category"),
    ]);
    let hit: Awaited<ReturnType<typeof suggestMaterialCategory>>;
    try {
      hit = await suggestMaterialCategory(i.name, resolveDecisionModel(SUGGESTION_MODEL, apiKey));
    } catch (error) {
      // runCommand does not log a CommandError, so the cause is logged here; the form shows no suggestion.
      // Only the message: the provider's error object carries the request body, which holds the material name.
      console.error("suggest_material_category_failed", error instanceof Error ? error.message : error);
      throw new CommandError("Kind suggestion is unavailable.", 502, "upstream_unavailable");
    }
    // Not caught: a failed record fails the read, so a broken count is seen instead of drifting silently.
    await tokens.recordMaterialKindSuggestion(ctx, i.name, hit);
    return { category: hit?.choice ?? null, probability: hit?.probability ?? null };
  },
});

defineCommand({
  name: "upsert_material_contract",
  description: "Create or edit a purchasing commitment. Once linked to a purchase order, changing vendor or material returns a conflict (409). A contract never gates ordering. endsOn cannot precede startsOn.",
  compensation: "Restore previous values with upsert_material_contract. If a purchase order now locks the vendor or material, end the contract and create a new one instead. Delete unused contracts with delete_material_contract.",
  input: z.object({
    id: z.string().uuid().optional().describe("The contract to edit; omit to create one"),
    vendorId: z.string().uuid(),
    materialId: z.string().uuid(),
    qtyCommitted: purchaseQty,
    unitCostCents: cents.optional(),
    startsOn: isoDate.optional(),
    endsOn: isoDate.optional(),
    contractNo: z.string().trim().optional(),
  }).refine(i => !i.startsOn || !i.endsOn || i.endsOn >= i.startsOn, { path: ["endsOn"], message: "end date must be on or after the start date" }),
  roles: [...PURCHASING],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("upsert_material_contract", {
    p_brewery: ctx.breweryId, p_contract: i.id ?? null, p_vendor: i.vendorId, p_material: i.materialId,
    p_qty_committed: i.qtyCommitted, p_unit_cost_cents: i.unitCostCents ?? null, p_starts_on: i.startsOn ?? null,
    p_ends_on: i.endsOn ?? null, p_contract_no: i.contractNo ?? null, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "delete_material_contract", description: "Delete an unused material contract; contracts on purchase orders must be ended instead",
  compensation: "Reverse by creating the contract again with upsert_material_contract; it gets a new ID.",
  input: z.object({ contractId: z.string().uuid() }),
  roles: [...PURCHASING],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("delete_material_contract", {
    p_brewery: ctx.breweryId, p_id: i.contractId, p_request_id: execution.requestId,
  })),
});

// The picker's list: PO and material forms need a name, not the contract report.
defineQuery({
  name: "list_vendors", description: "Vendors, alphabetical, with active flag and typed lead time in business days; unmapped keeps only those with no QuickBooks id in the connected company; active keeps only active (true) or inactive (false) vendors",
  input: z.object({ unmapped: unmappedInput, active: z.boolean().optional().describe("true keeps only active vendors, false only inactive ones; omit for all") }), roles: [...PURCHASING],
  handler: async (ctx, i) => {
    const unmapped = i.unmapped ? await qboUnmappedFilter(ctx, "qbo_vendor_id") : null;
    return completeRows("Vendors", start => {
      let query = ctx.db.from("vendors").select("id, name, active, lead_time_days, qbo_vendor_id, qbo_realm_id", { count: "exact" }).eq("brewery_id", ctx.breweryId);
      if (i.active !== undefined) query = query.eq("active", i.active);
      return (unmapped ? query.or(unmapped) : query).order("name").order("id").range(start, start + PAGE_SIZE - 1);
    });
  },
});

// Vendors with their contracts nested, each contract carrying the four
// drawdown numbers from contract_balances (committed, received, on order,
// available) so Contracts and Contract read the same figures. vendorId narrows
// all reads to one vendor for its page (#1586).
defineQuery({
  name: "list_vendors_and_contracts", description: "Vendors, alphabetical, with typed lead time in business days, observed lead time, and each one's contracts and their drawdown (committed, received, on order, available); optionally only one vendor, or vendors whose name contains q",
  input: z.object({
    q: z.string().trim().max(100).optional().describe("Only vendors whose name contains this text"),
    vendorId: z.string().uuid().optional().describe("Only this vendor"),
  }), roles: [...PURCHASING],
  handler: async (ctx, i) => {
    let vendorQuery = ctx.db.from("vendors").select("id, name, email, phone, payment_terms, lead_time_days, active", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("name").order("id");
    let contractQuery = ctx.db.from("material_contracts").select("id, vendor_id, material_id, contract_no, unit_cost_cents, starts_on, ends_on, materials(name, purchase_uom, pack_name)", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("created_at").order("id");
    let balanceQuery = ctx.db.from("contract_balances").select("contract_id, qty_committed, qty_received, qty_on_order, qty_available", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("contract_id");
    let observedQuery = ctx.db.from("vendor_lead_times").select("vendor_id, sent_via, n, avg_lead_days, avg_first_lead_days, avg_late_days", { count: "exact" }).eq("brewery_id", ctx.breweryId).order("vendor_id").order("sent_via");
    if (i.q) vendorQuery = vendorQuery.regexIMatch("name", escapeRegex(i.q));
    if (i.vendorId) {
      vendorQuery = vendorQuery.eq("id", i.vendorId);
      contractQuery = contractQuery.eq("vendor_id", i.vendorId);
      balanceQuery = balanceQuery.eq("vendor_id", i.vendorId);
      observedQuery = observedQuery.eq("vendor_id", i.vendorId);
    }
    // Keep recent source history, including date discrepancies excluded from
    // the observed average. Partial receipts remain separate evidence too.
    const vendorId = i.vendorId;
    const evidenceQuery = vendorId ? Promise.all((["received", "partially_received"] as const).map(status =>
      unwrap(ctx.db.from("purchase_orders")
        .select("id, po_no, status, ordered_on, sent_via, receipts!inner(id, received_on)")
        .eq("brewery_id", ctx.breweryId).eq("vendor_id", vendorId).eq("status", status)
        .not("ordered_on", "is", null).order("ordered_on", { ascending: false }).order("id")
        .order("received_on", { referencedTable: "receipts" }).limit(10)),
    )).then(rows => rows.flat()) : Promise.resolve([]);
    const [vendors, contracts, balances, observed, evidence, discrepancies] = await Promise.all([
      completeRows("Vendors", start => vendorQuery.range(start, start + PAGE_SIZE - 1)),
      completeRows("Vendor contracts", start => contractQuery.range(start, start + PAGE_SIZE - 1)),
      completeRows("Contract balances", start => balanceQuery.range(start, start + PAGE_SIZE - 1)),
      completeRows("Observed vendor lead times", start => observedQuery.range(start, start + PAGE_SIZE - 1)),
      evidenceQuery,
      completeRows("Vendor receipt date discrepancies", start => {
        let query = ctx.db.from("vendor_receipt_date_discrepancies").select("vendor_id", { count: "exact" })
          .eq("brewery_id", ctx.breweryId);
        if (vendorId) query = query.eq("vendor_id", vendorId);
        return query.order("vendor_id").range(start, start + PAGE_SIZE - 1);
      }),
    ]);
    const balance = new Map((balances ?? []).map((b) => [b.contract_id as string, b]));
    const observedBy = Map.groupBy(observed ?? [], (o) => o.vendor_id as string);
    const discrepancyVendors = new Set(discrepancies.map(row => row.vendor_id));
    const contractsBy = Map.groupBy(contracts ?? [], (c) => c.vendor_id as string);
    return (vendors ?? []).map((v) => ({
      ...v,
      receipt_date_discrepancy: discrepancyVendors.has(v.id),
      ...(i.vendorId ? { lead_time_evidence: evidence } : {}),
      // Observed, never stored: n says how weak the evidence is ("14 days (n=3)").
      observed: (observedBy.get(v.id as string) ?? []).map((o) => ({
        sent_via: o.sent_via as string, n: o.n as number, avg_lead_days: Number(o.avg_lead_days),
        avg_first_lead_days: Number(o.avg_first_lead_days),
        avg_late_days: o.avg_late_days == null ? null : Number(o.avg_late_days),   // no promise on record is not "on time"
      })),
      contracts: (contractsBy.get(v.id as string) ?? []).map(({ materials, ...c }) => {
        const b = balance.get(c.id as string);
        if (!b) throw new CommandError("Contracts changed while loading. Reload and try again.", 409, "conflict");
        const material = materials as unknown as { name: string; purchase_uom: string; pack_name: string | null } | null;
        return {
          ...c, material_name: material?.name ?? null, purchase_uom: material?.purchase_uom ?? null, pack_name: material?.pack_name ?? null,
          qty_committed: Number(b.qty_committed), qty_received: Number(b.qty_received),
          qty_on_order: Number(b.qty_on_order), qty_available: Number(b.qty_available),
        };
      }),
    }));
  },
});

// Serves the Materials list, the recipe ingredient picker (extract_potential:
// a null one contributes no gravity; alpha_acid: a null one leaves a gap in the
// IBU preview; pack_name: a null one reads the pack as its size), PO/count line pickers and the vendor
// page's default materials (#1586). Inactive materials are hidden unless asked
// for. The recipe page asks, so a line on one still reads its name; its pickers offer one only while the sheet uses it.
// `label` marks a beer's label item (a brand's label_material_id), whose price
// boxes show the price per 1,000 and whose PO line starts at its typed price.
defineQuery({
  name: "list_materials", description: "Materials, alphabetical, with kind, units, the word one purchase unit is sold by, lot tracking, default vendor, extract potential, alpha acid, the typed price of one purchase unit, and whether it is a beer's label; optionally only one kind, one default vendor, or those whose name contains q",
  input: z.object({
    includeInactive: z.boolean().optional(),
    q: z.string().trim().max(100).optional().describe("Only materials whose name contains this text"),
    category: z.enum(MATERIAL_CATEGORIES).optional().describe("Only materials of this kind"),
    defaultVendorId: z.string().uuid().optional().describe("Only materials whose default vendor is this one"),
  }), roles: [...PURCHASING],
  handler: async (ctx, i) => {
    const rows = await completeRows("Materials", start => {
      let q = ctx.db.from("materials")
        .select(`id, name, category, base_uom, purchase_uom, purchase_uom_factor, lot_tracked, default_vendor_id, reorder_point, extract_potential, alpha_acid, pack_name, purchase_unit_cost_cents, active, ${LABEL_BRAND}(id)`, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("name").order("id");
      if (!i.includeInactive) q = q.eq("active", true);
      if (i.q) q = q.regexIMatch("name", escapeRegex(i.q));
      if (i.category) q = q.eq("category", i.category);
      if (i.defaultVendorId) q = q.eq("default_vendor_id", i.defaultVendorId);
      return q.range(start, start + PAGE_SIZE - 1);
    });
    return rows.map(({ brands, ...material }) => ({ ...material, label: brands.length > 0 }));
  },
});

// What each material costs per base unit, for the recipe editor's live cost
// preview. material_unit_costs owns the rule (last receipt cost, else the typed
// price over the purchase-unit factor); material_on_hand says whether any is in
// stock. Recipe roles read it: the editor is theirs.
defineQuery({
  name: "list_material_costs", description: "Every material's cost per base unit in cents (its last purchase order receipt cost, else its typed price; null when it has neither), whether that cost is a receipt's, and whether any is in stock",
  input: z.object({}), roles: ["admin", "brewer"],
  handler: async (ctx) => {
    const [costs, stock] = await Promise.all([
      completeRows("Material costs", start => ctx.db.from("material_unit_costs").select("material_id, unit_cost_cents, from_receipt", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("material_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Material stock", start => ctx.db.from("material_on_hand").select("material_id", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).gt("qty", 0).order("material_id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const stocked = new Set(stock.map((row) => row.material_id));
    // A numeric can arrive as text; the editor multiplies it.
    return costs.map((row) => ({
      material_id: row.material_id, unit_cost_cents: row.unit_cost_cents == null ? null : Number(row.unit_cost_cents),
      from_receipt: row.from_receipt, in_stock: stocked.has(row.material_id),
    }));
  },
});

defineQuery({
  name: "get_material_on_hand", description: "Material on hand by location and bin, in base units. Filters for location, one material and a set of materials apply together.",
  input: z.object({
    locationId: z.string().uuid().optional(), materialId: z.string().uuid().optional(),
    materialIds: z.array(z.string().uuid()).min(1).optional(),
  }), roles: [...PURCHASING],
  handler: (ctx, i) => {
    const read = (ids?: string[]) => completeRows("Material stock", start => {
      let q = ctx.db.from("material_bin_on_hand").select("material_id, location_id, bin_id, qty", { count: "exact" }).eq("brewery_id", ctx.breweryId);
      if (i.locationId) q = q.eq("location_id", i.locationId);
      if (i.materialId) q = q.eq("material_id", i.materialId);
      if (ids) q = q.in("material_id", ids);
      return q.order("material_id").order("location_id").order("bin_id").range(start, start + PAGE_SIZE - 1);
    });
    return i.materialIds ? inChunks([...new Set(i.materialIds)], read) : read();
  },
});

const poLine = z.object({
  materialId: z.string().uuid(),
  qtyOrdered: purchaseQty,
  unitCostCents: priceCents.optional().describe("The price of one purchase unit in cents, to at most four decimal places (8.25)"),
  contractId: z.string().uuid().optional(),
  expectedLotCode: z.string().trim().optional(),
});

/** PO lines as the create and update RPCs take them. */
const poLinesJson = (lines: z.infer<typeof poLine>[]) => lines.map((l) => ({
  material_id: l.materialId, qty_ordered: l.qtyOrdered, unit_cost_cents: l.unitCostCents ?? null,
  contract_id: l.contractId ?? null, expected_lot_code: l.expectedLotCode ?? null,
}));

defineCommand({
  name: "create_purchase_order",
  description: "Draft a purchase order with all its lines in one write; a contracted line takes the contract price unless one is typed, and the expected lot is advisory",
  compensation: "Reverse with cancel_purchase_order.",
  input: z.object({ vendorId: z.string().uuid(), expectedOn: isoDate.optional(), note: z.string().optional(), lines: z.array(poLine).min(1) }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_purchase_order", {
    p_brewery: ctx.breweryId, p_vendor: i.vendorId, p_expected_on: i.expectedOn ?? null, p_note: i.note ?? null,
    p_lines: poLinesJson(i.lines), p_request_id: execution.requestId,
  })),
});

// Edit PO (#1584): the draft's lines are replaced whole, since nothing refers
// to a draft's lines before it is sent; the note is kept.
defineCommand({
  name: "update_purchase_order",
  description: "Edit a draft purchase order before it is sent: its vendor, expected date and all its lines, replaced in one write; a contracted line takes the contract price unless one is typed; a sent order is refused",
  compensation: "Reverse with update_purchase_order and the previous values.",
  input: z.object({ poId: z.string().uuid(), vendorId: z.string().uuid(), expectedOn: isoDate.optional(), lines: z.array(poLine).min(1) }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_purchase_order", {
    p_brewery: ctx.breweryId, p_po: i.poId, p_vendor: i.vendorId, p_expected_on: i.expectedOn ?? null,
    p_lines: poLinesJson(i.lines), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "send_purchase_order",
  description: "Mark a draft purchase order sent by mail client (mailto) or outside MGR (external): an attestation, dated today; no email is sent",
  compensation: "Cannot return to draft; reverse with cancel_purchase_order before any receipt.",
  input: z.object({ poId: z.string().uuid(), sentVia: z.enum(SENT_VIA) }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("send_purchase_order", {
    p_brewery: ctx.breweryId, p_po: i.poId, p_sent_via: i.sentVia, p_request_id: execution.requestId,
  })),
});

const closureInput = z.object({ poId: z.string().uuid(), reason: z.string().trim().min(1).describe("Why the purchase order is cancelled or closed short") });

defineCommand({
  name: "cancel_purchase_order", description: "Cancel a draft or sent purchase order without receipts, recording the reason and releasing its unreceived remainder",
  compensation: "Cannot be undone; start again with create_purchase_order.",
  input: closureInput, roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("cancel_purchase_order", {
    p_brewery: ctx.breweryId, p_po: i.poId, p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "close_purchase_order_short", description: "Close a purchase order's unreceived remainder with a reason; counted receipts and stock remain unchanged",
  compensation: "Cannot be undone; order the remainder on a new purchase order with create_purchase_order.",
  input: closureInput, roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("close_purchase_order_short", {
    p_brewery: ctx.breweryId, p_po: i.poId, p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

const receiptCountLine = z.object({
  poLineId: z.string().uuid(), qtyCounted: z.number().nonnegative().multipleOf(0.0001, "A count takes at most four decimal places.").describe("How much was counted, in purchase units"),
  lotCode: z.string().trim().optional(), bestBy: isoDate.optional(),
  unitCostCents: priceCents.optional().describe("Actual cost per purchase unit in cents, to at most four decimal places (8.25); omitted keeps the PO price on receive or the frozen receipt price on correction"),
});

defineCommand({
  name: "correct_purchase_receipt",
  description: "Correct a purchase receipt with a reason and receiving bin: preserve the original facts and downstream lot provenance, compensate its movements, and append replacement counts and actual unit costs while preventing negative stock",
  compensation: "Reverse by correcting the latest revision again with correct_purchase_receipt.",
  input: z.object({ receiptId: z.string().uuid(), reason: z.string().trim().min(1).describe("Why the receipt is corrected"), locationId: z.string().uuid().optional(), binId: z.string().uuid().optional(), lines: z.array(receiptCountLine).min(1) }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("correct_purchase_receipt", {
    p_brewery: ctx.breweryId, p_receipt: i.receiptId, p_reason: i.reason,
    p_location: i.locationId ?? null, p_bin: i.binId ?? null,
    p_lines: i.lines.map(l => ({ po_line_id: l.poLineId, qty_counted: l.qtyCounted, ...(l.unitCostCents === undefined ? {} : { unit_cost_cents: l.unitCostCents }), lot_code: l.lotCode ?? null, best_by: l.bestBy ?? null })),
    p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "receive_purchase_order",
  description: "Count what arrived against a sent purchase order at one bin: receipt, lines with optional actual unit costs (over or short both allowed), lots read off the package, and receipt movements in one write; status derives from the counts",
  compensation: "Reverse with correct_purchase_receipt until its lots are used.",
  input: z.object({
    poId: z.string().uuid(), locationId: z.string().uuid(), binId: z.string().uuid(), receivedOn: isoDate.optional(),
    // Only a new receipt takes a crop year: a correction works out the new lot's year in SQL.
    lines: z.array(receiptCountLine.extend({
      cropYear: z.number().int().min(1900).max(2100).optional().describe("The lot's crop year, such as 2026; kept when the lot already has one"),
      qtyDue: z.number().nonnegative().optional().describe("What the caller saw still due on this line, in purchase units; the receipt is refused if it has changed"),
    })).min(1),
  }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("receive_purchase_order", {
    p_brewery: ctx.breweryId, p_po: i.poId, p_location: i.locationId, p_bin: i.binId, p_received_on: i.receivedOn ?? null,
    // Optional additions are sent only when given, so older saved requests keep the same canonical payload.
    p_lines: i.lines.map((l) => ({ po_line_id: l.poLineId, qty_counted: l.qtyCounted, ...(l.unitCostCents === undefined ? {} : { unit_cost_cents: l.unitCostCents }), lot_code: l.lotCode ?? null, best_by: l.bestBy ?? null, ...(l.cropYear === undefined ? {} : { crop_year: l.cropYear }), ...(l.qtyDue === undefined ? {} : { qty_due: l.qtyDue }) })),
    p_request_id: execution.requestId,
  })),
});

/** A material's embedded brand whose label it is: brands.label_material_id is unique, so the array holds at most one. */
const LABEL_BRAND = "brands!brands_label_material_id_brewery_id_fkey";

const PO_COLUMNS = "id, po_no, vendor_id, status, ordered_on, expected_on, sent_via, sent_by, note, created_at, closed_at, closed_by, close_reason";

defineQuery({
  name: "list_purchase_orders", description: "Open purchase orders (draft, sent, partially received) with vendor and what each still owes; includeClosed adds received and cancelled; optionally only one vendor's",
  input: z.object({
    includeClosed: z.boolean().optional(),
    vendorId: z.string().uuid().optional().describe("Only this vendor's orders"),
  }), roles: [...PO_ROLES],
  handler: async (ctx, i) => {
    const [pos, open] = await Promise.all([
      completeRows("Purchase orders", start => {
        let q = ctx.db.from("purchase_orders").select(`${PO_COLUMNS}, vendors(name)`, { count: "exact" }).eq("brewery_id", ctx.breweryId)
          .order("created_at", { ascending: false }).order("id", { ascending: false });
        if (!i.includeClosed) q = q.in("status", OPEN_PO_STATUSES);
        if (i.vendorId) q = q.eq("vendor_id", i.vendorId);
        return q.range(start, start + PAGE_SIZE - 1);
      }),
      completeRows("Open purchase order lines", start => ctx.db.from("po_open_balances").select("po_id, po_line_id", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).gt("qty_open", 0).order("po_line_id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const linesOpen = Map.groupBy(open ?? [], (o) => o.po_id as string);
    return (pos ?? []).map(({ vendors, ...po }) => ({
      ...po, vendor_name: (vendors as unknown as { name: string } | null)?.name ?? null,
      lines_open: linesOpen.get(po.id as string)?.length ?? 0,
    }));
  },
});

// Lines carry ordered / received / open from po_open_balances (derived, never
// stored) plus the material's name, units, pack word and lot tracking, so Receive PO
// knows which lines ask for a lot and the draft's email names its packs; receipts list what has posted so far.
// A label line's material carries `label_for`, the brand's current name and alias,
// which its title and the email print instead of the label item's stored name.
defineQuery({
  name: "get_purchase_order", description: "One purchase order with vendor, lines (ordered, received so far, still open, each material's pack word, and for a beer's label the beer's name and alias), and its receipts",
  input: z.object({ poId: z.string().uuid(), correctionReceiptId: z.string().uuid().optional() }), roles: [...PO_ROLES],
  handler: async (ctx, i) => {
    const [po, lines, balances, receipts] = await Promise.all([
      unwrap(ctx.db.from("purchase_orders").select(`${PO_COLUMNS}, vendors(name, email, qbo_vendor_id, qbo_realm_id)`).eq("brewery_id", ctx.breweryId).eq("id", i.poId).maybeSingle()),
      completeRows("Purchase order lines", start => ctx.db.from("purchase_order_lines").select(`id, material_id, qty_ordered, unit_cost_cents, contract_id, expected_lot_code, materials(name, purchase_uom, purchase_uom_factor, base_uom, lot_tracked, pack_name, ${LABEL_BRAND}(name, alias))`, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("po_id", i.poId).order("seq").range(start, start + PAGE_SIZE - 1)),
      completeRows("Purchase order balances", start => ctx.db.from("po_open_balances").select("po_line_id, qty_received, qty_open", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("po_id", i.poId).order("po_line_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Purchase receipts", start => ctx.db.from("receipts").select("id, received_on, received_by, note, corrects_receipt_id, correction_reason, location_id, bin_id, locations(name), bins(name), qbo_bill_id, qbo_bill_request_id, qbo_bill_status, qbo_bill_error", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("po_id", i.poId).order("received_on").order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    if (!po) throw new CommandError("purchase order not found", 404, "not_found");
    // Embedded arrays have their own PostgREST cap. Read every line of every revision explicitly.
    const receiptLines = await inChunks(receipts.map(receipt => receipt.id), ids => completeRows("Receipt lines", start =>
      ctx.db.from("receipt_lines").select("id, receipt_id, po_line_id, qty_expected, qty_counted, variance, lot_id, material_id, material_name, base_uom, purchase_uom, purchase_uom_factor, purchase_unit_cost_cents, lot_code, lot_received_on, lot_best_by", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("receipt_id", ids).order("seq").range(start, start + PAGE_SIZE - 1)));
    const linesByReceipt = Map.groupBy(receiptLines, line => line.receipt_id);
    const receiptSnapshots = receipts.map(receipt => ({ ...receipt, receipt_lines: linesByReceipt.get(receipt.id) ?? [] }));
    const balance = new Map((balances ?? []).map((b) => [b.po_line_id as string, b]));
    const { vendors, ...header } = po;
    type LineMaterial = { name: string; purchase_uom: string; purchase_uom_factor: number; base_uom: string; lot_tracked: boolean; pack_name: PackName | null };
    // The embedded label brand, at most one (LABEL_BRAND), becomes label_for: null for any material that is not a label.
    const withLabel = (embedded: unknown) => {
      if (!embedded) return null;
      const { brands, ...material } = embedded as LineMaterial & { brands: LabelBrand[] };
      return { ...material, label_for: brands[0] ?? null };
    };
    const lineById = new Map((lines ?? []).map(line => [line.id as string, line]));
    const correctedBy = new Map((receipts ?? []).filter(r => r.corrects_receipt_id).map(r => [r.corrects_receipt_id as string, r.id as string]));
    const receiptById = new Map(receiptSnapshots.map(receipt => [receipt.id, receipt]));
    // A replacement receipt describes the same payable, not another vendor bill.
    const billForReceipt = (receipt: typeof receiptSnapshots[number]) => {
      let owner = receipt;
      while (!owner.qbo_bill_request_id && owner.corrects_receipt_id) {
        const previous = receiptById.get(owner.corrects_receipt_id);
        if (!previous) break;
        owner = previous;
      }
      return {
        qbo_bill_id: owner.qbo_bill_id, qbo_bill_request_id: owner.qbo_bill_request_id,
        qbo_bill_status: owner.qbo_bill_status, qbo_bill_error: owner.qbo_bill_error,
        qbo_bill_receipt_id: owner.qbo_bill_request_id ? owner.id : null,
      };
    };
    const correction = i.correctionReceiptId ? receiptSnapshots.find(receipt => receipt.id === i.correctionReceiptId) : null;
    if (i.correctionReceiptId && !correction) throw new CommandError("receipt not found", 404, "not_found");
    return {
      ...header, vendor: vendors as unknown as { name: string; email: string | null; qbo_vendor_id: string | null; qbo_realm_id: string | null } | null,
      lines: lines.map(({ materials, ...l }) => {
        const amounts = balance.get(l.id);
        if (!amounts) throw new CommandError("Purchase order lines changed while loading. Reload and try again.", 409, "conflict");
        return {
          ...l, qty_ordered: Number(l.qty_ordered), material: withLabel(materials),
          qty_received: Number(amounts.qty_received), qty_open: Number(amounts.qty_open),
        };
      }),
      correction_receipt: correction ?? null,
      correction_lines: correction?.receipt_lines.map(count => {
        const line = lineById.get(count.po_line_id);
        const received = Number(balance.get(count.po_line_id)?.qty_received ?? 0);
        return { ...line, qty_counted: Number(count.qty_counted), recorded_best_by: count.lot_best_by,
          unit_cost_cents: count.purchase_unit_cost_cents,
          // Open before this receipt: its own count is added back.
          qty_received: received, qty_open: Math.max(Number(line?.qty_ordered ?? 0) - (received - Number(count.qty_counted)), 0),
          expected_lot_code: count.lot_code,
          material: { name: count.material_name ?? "Original material name not captured", purchase_uom: count.purchase_uom ?? "purchase units",
            purchase_uom_factor: count.purchase_uom_factor, base_uom: count.base_uom, lot_tracked: Boolean(line?.materials?.lot_tracked),
            label_for: withLabel(line?.materials)?.label_for ?? null },
        };
      }) ?? [],
      receipts: receiptSnapshots.map(receipt => ({ ...receipt, ...billForReceipt(receipt), corrected_by_receipt_id: correctedBy.get(receipt.id) ?? null })),
    };
  },
});

/** The draft purchase orders holding each material, with how much of it, in purchase units. */
async function draftsByMaterial(ctx: Ctx, materialIds: string[]): Promise<Map<string | null, MaterialDraft[]>> {
  const lines = await inChunks(materialIds, chunk => completeRows("Draft order lines", start =>
    ctx.db.from("purchase_order_lines").select("po_id, material_id, qty_ordered, purchase_orders!inner(po_no)", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("purchase_orders.status", "draft").in("material_id", chunk)
      .order("id").range(start, start + PAGE_SIZE - 1)));
  const drafts = new Map<string | null, MaterialDraft[]>();
  for (const line of lines) {
    const held = drafts.get(line.material_id) ?? [];
    drafts.set(line.material_id, held);
    // A contract splits one material into two lines of the same order.
    const same = held.find(draft => draft.poId === line.po_id);
    if (same) same.qty += Number(line.qty_ordered);
    else held.push({ poId: line.po_id, poNumber: poNo(line.purchase_orders.po_no), qty: Number(line.qty_ordered) });
  }
  return drafts;
}

// Planning's material gaps: the material_requirements view (demand, supply,
// gap, needed-by, buy-by and whether it is already out of reach, resolved
// vendor and contract, names, the vendor's typed lead time, and whether the
// material is a brand's label). A short material also names the draft orders
// that already hold it, from any vendor. A draft never lowers the shortage:
// only a sent order is supply.
defineQuery({
  name: "get_material_requirements",
  description: "Material gaps for Planning: required including projected order and batch packaging demand and the planned brew-day use of turns with ingredients pending, projected portion, on hand, on order, short (base units), whole purchase units short, needed-by and buy-by dates (buy-by is the vendor's lead time in business days before the need), and resolved vendor and contract, and whether the material is a brand's label; a short material lists the draft purchase orders that already hold it, with the quantity in purchase units, and a draft does not lower short; a null vendor, an out-of-reach buy-by, or a label cannot draft",
  input: z.object({ shortOnly: z.boolean().optional().describe("Keep only materials with something short (short > 0)") }), roles: [...PURCHASING],
  handler: async (ctx, i) => {
    const rows = await completeRows("Material requirements", start => {
      let q = ctx.db.from("material_requirements")
        .select("material_id, material_name, base_uom, purchase_uom, required, projected, on_hand, on_order, short, needed_by, buy_by, out_of_reach, purchase_units_short, vendor_id, vendor_name, lead_time_days, contract_id, label", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).order("needed_by").order("material_name").order("material_id");
      if (i.shortOnly) q = q.gt("short", 0);
      return q.range(start, start + PAGE_SIZE - 1);
    });
    const shortIds = rows.filter(r => Number(r.short) > 0).map(r => r.material_id).filter(id => id !== null);
    const drafts = await draftsByMaterial(ctx, shortIds);
    return rows.map((r) => ({
      ...r, drafts: drafts.get(r.material_id) ?? [], required: Number(r.required), projected: Number(r.projected), on_hand: Number(r.on_hand), on_order: Number(r.on_order), short: Number(r.short),
      purchase_units_short: Number(r.purchase_units_short),
    }));
  },
});

/** One list_label_needs row: the label_needs view's columns, the brand's name and alias, and each named order's number ("PO-0003"). */
export type LabelNeedRow = Database["public"]["Views"]["label_needs"]["Row"] & {
  brandName: string; brandAlias: string | null; draftPoNumber: string | null; openPoNumber: string | null; warningPoNumber: string | null;
};

// The Labels list: the label_needs view, one row per packaging date and
// labelled beer, with the brand's name and alias and the number of each order
// the row names. A brewer reads it; ordering stays with PO_ROLES.
defineQuery({
  name: "list_label_needs",
  description: "Labels each packaging date needs per beer: planned, running total, on hand, incoming eligible by that date, available after earlier runs, still to order, and drafted for the date. Stock and dated incoming carry forward without carrying earlier shortages. Planned is null when a can format has no cans per case; the running total, available and still to order are then null for that date and every later one. Each row names the date's draft, the first sent order contributing labels to that date, and, when short, the first later or undated delivery as a warning, with their PO numbers. Order-by uses the label vendor's business-day lead time (null without one); due and late use the brewery's local date. Drafts and later or undated deliveries never cover a shortage.",
  input: z.object({}), roles: [...PURCHASING],
  handler: async (ctx) => {
    const rows = await completeRows("Label needs", start => ctx.db.from("label_needs").select("*", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).order("planned_on").order("material_id").range(start, start + PAGE_SIZE - 1));
    const poIds = [...new Set(rows.flatMap(r => [r.draft_po_id, r.open_po_id, r.warning_po_id]).filter(id => id !== null))];
    const [brands, pos] = await Promise.all([
      inChunks([...new Set(rows.map(r => r.brand_id))], chunk => completeRows("Label brands", start =>
        ctx.db.from("brands").select("id, name, alias", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("id", chunk)
          .order("id").range(start, start + PAGE_SIZE - 1))),
      inChunks(poIds, chunk => completeRows("Label orders", start =>
        ctx.db.from("purchase_orders").select("id, po_no", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("id", chunk)
          .order("id").range(start, start + PAGE_SIZE - 1))),
    ]);
    const brandOf = new Map(brands.map(b => [b.id, b]));
    const numberOf = new Map(pos.map(po => [po.id, poNo(po.po_no)]));
    const changed = () => new CommandError("Label needs changed while loading. Reload and try again.", 409, "conflict");
    const poNumber = (id: string | null) => {
      if (id === null) return null;
      const number = numberOf.get(id);
      if (number === undefined) throw changed();
      return number;
    };
    return rows.map(r => {
      const brand = brandOf.get(r.brand_id);
      if (!brand) throw changed();
      return { ...r, brandName: brand.name, brandAlias: brand.alias, draftPoNumber: poNumber(r.draft_po_id), openPoNumber: poNumber(r.open_po_id), warningPoNumber: poNumber(r.warning_po_id) };
    });
  },
});

defineCommand({
  name: "draft_purchase_order_from_requirements",
  description: "Draft one purchase order per vendor for the chosen material gaps, rounded up to whole purchase units and expected today plus the vendor's lead time; draws the vendor's contracts in force, soonest to end first, each at its own price, and leaves the rest unpriced; labels, materials with no vendor, and those past their buy-by are skipped and named with the reason (label, no_vendor, out_of_reach)",
  compensation: "Reverse with cancel_purchase_order on each draft.",
  input: z.object({ materialIds: z.array(z.string().uuid()).min(1) }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("draft_purchase_order_from_requirements", {
    p_brewery: ctx.breweryId, p_materials: i.materialIds, p_request_id: execution.requestId,
  })),
});

// One packaging date's row of the Labels list becomes a draft order to the
// label vendor; the database prices it and refuses a second draft for the date.
defineCommand({
  name: "draft_label_order",
  description: "Draft one purchase order to the label vendor for a packaging date: one line per beer with labels still to order, expected that date, priced per label, or at the break price when the lines total the brewery's label break quantity or more; refused with no label vendor, with nothing to order, or when the date already has a draft",
  compensation: "Reverse with cancel_purchase_order.",
  input: z.object({ plannedOn: isoDate.describe("The packaging date") }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("draft_label_order", {
    p_brewery: ctx.breweryId, p_planned_on: i.plannedOn, p_request_id: execution.requestId,
  })),
});

/** get_brand_label: the beer's label item with its stock (on hand and open on order, in labels), or null; and whether Track labels applies. */
export type BrandLabel = {
  label: { materialId: string; name: string; onHand: number; onOrder: number } | null;
  canTrackLabels: boolean;
};

// The Labels row on a beer's Catalog page. Stock comes from material_on_hand
// and material_on_order, without the schedule's delivery-date allocation.
// A beer can be tracked when the brewery has a label vendor, the beer has
// an active can SKU, and it has no label item yet.
defineQuery({
  name: "get_brand_label",
  description: "A beer's label item, with its name, labels on hand and labels open on order, or null when it has none; and whether Track labels applies (a label vendor is set, the beer has an active can SKU, and it has no label item)",
  input: z.object({ brandId: z.string().uuid() }), roles: [...PURCHASING],
  handler: async (ctx, i): Promise<BrandLabel> => {
    const brand = await unwrap(ctx.db.from("brands").select("label_material_id").eq("brewery_id", ctx.breweryId).eq("id", i.brandId).maybeSingle());
    if (!brand) throw new CommandError("Brand not found", 404, "not_found");
    const materialId = brand.label_material_id;
    if (materialId) {
      const [material, onHand, onOrder] = await Promise.all([
        unwrap(ctx.db.from("materials").select("name").eq("brewery_id", ctx.breweryId).eq("id", materialId).single()),
        unwrap(ctx.db.from("material_on_hand").select("qty").eq("brewery_id", ctx.breweryId).eq("material_id", materialId).maybeSingle()),
        unwrap(ctx.db.from("material_on_order").select("qty").eq("brewery_id", ctx.breweryId).eq("material_id", materialId).maybeSingle()),
      ]);
      return { label: { materialId, name: material!.name, onHand: Number(onHand?.qty ?? 0), onOrder: Number(onOrder?.qty ?? 0) }, canTrackLabels: false };
    }
    const [brewery, cans] = await Promise.all([
      unwrap(ctx.db.from("breweries").select("label_vendor_id").eq("id", ctx.breweryId).single()),
      unwrap(ctx.db.from("skus").select("id, formats!inner(package_type)").eq("brewery_id", ctx.breweryId).eq("brand_id", i.brandId)
        .eq("active", true).eq("formats.package_type", "can").limit(1)),
    ]);
    return { label: null, canTrackLabels: brewery!.label_vendor_id !== null && cans!.length > 0 };
  },
});

// Track labels on a beer's Catalog page: the beer's label item on request, for
// a beer never on the packaging schedule; the database refuses without a label vendor.
defineCommand({
  name: "track_brand_labels",
  description: "Make a beer's label item (\"Label · \" and the beer's name, from the label vendor at the label price) so it can be ordered and counted without a packaging run; returns the existing one when the beer has it; refused with no label vendor",
  compensation: "None: a label item cannot be deleted, only set inactive with upsert_material.",
  input: z.object({ brandId: z.string().uuid() }),
  roles: [...PO_ROLES],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("track_brand_labels", {
    p_brewery: ctx.breweryId, p_brand: i.brandId, p_request_id: execution.requestId,
  })),
});

const materialCountInput = z.object({
  locationId: z.string().uuid(), binId: z.string().uuid(),
  lines: z.array(z.object({ materialId: z.string().uuid(), qty: z.number().nonnegative().describe("How much is in this bin, in the material's base units") })).min(1),
});

defineQuery({
  name: "get_material_count_preview", description: "Preview exact base-unit lot adjustments and the stock revision required to record a material count; refuses a material planned for a brew turn whose ingredients are pending or used by a started packaging run, and names the turn to reconcile or the run to close",
  input: materialCountInput, roles: [...PURCHASING],
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_material_count_preview", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_bin: i.binId,
    p_lines: i.lines.map(line => ({ material_id: line.materialId, qty: line.qty })),
  })),
});

defineCommand({
  name: "record_material_count",
  description: "Record the previewed material count at one bin; reject changed stock and post exactly the reviewed lot adjustments",
  compensation: "Reverse by recording a corrected count with record_material_count.",
  input: materialCountInput.extend({ countedOn: isoDate.optional(), revision: z.string().min(1).optional().describe("Preview revision; omitted only to replay a completed legacy request") }),
  roles: [...PURCHASING],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_material_count", {
    p_brewery: ctx.breweryId, p_location: i.locationId, p_bin: i.binId, p_counted_on: i.countedOn ?? null,
    p_lines: i.lines.map((l) => ({ material_id: l.materialId, qty: l.qty })), p_request_id: execution.requestId, p_revision: i.revision,
  })),
});

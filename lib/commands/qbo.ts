import { z } from "zod";
import { CommandError, defineCommand, defineQuery, unwrap, type Ctx } from "./registry";
import { hasAnyRole } from "@/lib/mgr/roles";

/** The `unmapped` input of list_customers and list_vendors. */
export const unmappedInput = z.boolean().optional().describe("Admin/Sales only: keep only rows with no QuickBooks id in the connected company");

/** A PostgREST or() filter keeping rows whose `idColumn` holds no id in the
 *  connected QuickBooks company: no id, or an id saved in another company. With
 *  no company connected every row is unmapped, so it returns null (no filter).
 *  Admin and Sales only, the roles that can read the connection (#1515). */
export async function qboUnmappedFilter(ctx: Ctx, idColumn: string) {
  if (!hasAnyRole(ctx.roles, ["admin", "sales"])) throw new CommandError("permission denied", 403, "permission_denied");
  const connection = await unwrap(ctx.db.from("qbo_connections").select("realm_id")
    .eq("brewery_id", ctx.breweryId).eq("state", "connected").maybeSingle());
  return connection ? `${idColumn}.is.null,qbo_realm_id.is.null,qbo_realm_id.neq."${connection.realm_id}"` : null;
}

defineCommand({
  name: "connect_qbo", agentHidden: true, description: "Begin administrator consent for a QuickBooks connection",
  compensation: "Nothing connects until consent finishes; reverse a finished connection with disconnect_qbo.",
  input: z.object({ reconnect: z.boolean().optional() }), roles: ["admin"],
  handler: async (ctx, input, execution) => {
    const { beginQboOAuth, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return beginQboOAuth(ctx, new QboOAuthClient(qboConfig()), input.reconnect ? "reconnect" : "connect", execution.requestId);
  },
});

defineCommand({
  name: "disconnect_qbo", agentHidden: true, description: "Disable QuickBooks locally, release its company ownership, purge its credential, and attempt remote revocation; the exact requestId replays the recorded outcome",
  compensation: "Reverse by reconnecting with connect_qbo, which needs admin consent again.",
  input: z.object({ connectionId: z.string().uuid().describe("The QuickBooks connection to disconnect") }), roles: ["admin"],
  handler: async (ctx, input, execution) => {
    const [{ disconnectQbo }, { qboConfig, QboOAuthClient }] = await Promise.all([
      import("@/lib/supabase/integration-tokens"), import("@/lib/qbo"),
    ]);
    const client = new QboOAuthClient(qboConfig());
    return disconnectQbo(ctx, input.connectionId, (token) => client.revoke(token), execution.requestId);
  },
});

defineQuery({
  name: "get_qbo_connection", agentHidden: true, description: "Get redacted QuickBooks connection health and the connectionId required to disconnect",
  input: z.object({}), roles: ["admin", "sales"],
  handler: async (ctx) => (await import("@/lib/supabase/integration-tokens")).getQboHealth(ctx),
});

defineQuery({
  name: "get_qbo_sync_status", description: "Read the manual QuickBooks sync operator, last successful batch, latest failure, and the current operator's saved retry request",
  input: z.object({}), roles: ["admin", "sales"],
  handler: (ctx) => unwrap(ctx.db.rpc("get_qbo_sync_status", { p_brewery: ctx.breweryId })),
});

// The mapping picker's live reads (#1515): run when the Map dialog opens, never cached.
defineQuery({
  name: "list_qbo_customers", agentHidden: true, description: "Read the connected QuickBooks company's active customers live, by name, for a person to pick a customer mapping; nothing is preselected",
  input: z.object({}), roles: ["admin", "sales"],
  handler: async (ctx) => {
    const { listQboRecords, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return listQboRecords(ctx, "customer", new QboOAuthClient(qboConfig()));
  },
});

defineQuery({
  name: "list_qbo_items", agentHidden: true, description: "Read the connected QuickBooks company's active items live; Beer Sales offers only non-inventory items",
  input: z.object({ beerSales: z.boolean().optional().describe("Offer only active non-inventory items eligible for Beer Sales") }), roles: ["admin", "sales"],
  handler: async (ctx, input) => {
    const { listQboRecords, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return listQboRecords(ctx, "item", new QboOAuthClient(qboConfig()), input);
  },
});

defineCommand({
  name: "set_qbo_customer_mapping", description: "Bind a customer to a QuickBooks customer in the current company",
  compensation: "Reverse with set_qbo_customer_mapping and the previous QuickBooks ID; a first mapping cannot be cleared.",
  input: z.object({ customerId: z.string().uuid(), qboCustomerId: z.string().trim().min(1) }), roles: ["admin", "sales"],
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("set_qbo_customer_mapping", {
    p_brewery: ctx.breweryId, p_customer: input.customerId, p_qbo_customer_id: input.qboCustomerId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_qbo_beer_sales_mapping", agentHidden: true, description: "Set the current company's Beer Sales item after verifying it is active and non-inventory in QuickBooks",
  compensation: "Reverse with set_qbo_beer_sales_mapping and the previous QuickBooks ID; a first mapping cannot be cleared.",
  input: z.object({
    connectionId: z.string().uuid().describe("The connected QuickBooks company whose Beer Sales setting is being changed"),
    qboItemId: z.string().trim().min(1),
  }), roles: ["admin"],
  handler: async (ctx, input, execution) => {
    // Keep server-only provider code out of the provider-free registry/docs loader.
    const { setQboBeerSalesMapping, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return setQboBeerSalesMapping(ctx, input.connectionId, input.qboItemId, execution.requestId, new QboOAuthClient(qboConfig()));
  },
});

defineCommand({
  name: "set_qbo_deposit_mapping", description: "Set the QuickBooks item used for returnable-keg deposit charges",
  compensation: "Reverse with set_qbo_deposit_mapping and the previous QuickBooks ID; a first mapping cannot be cleared.",
  input: z.object({ qboItemId: z.string().trim().min(1) }), roles: ["admin"],
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("set_qbo_deposit_mapping", {
    p_brewery: ctx.breweryId, p_qbo_item_id: input.qboItemId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_qbo_one_way_fee_mapping", description: "Set the QuickBooks item used for one-way keg fee charges",
  compensation: "Reverse with set_qbo_one_way_fee_mapping and the previous QuickBooks ID; a first mapping cannot be cleared.",
  input: z.object({ qboItemId: z.string().trim().min(1) }), roles: ["admin"],
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("set_qbo_one_way_fee_mapping", {
    p_brewery: ctx.breweryId, p_qbo_item_id: input.qboItemId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_qbo_push_defaults", description: "Set the ACH and card options copied onto future QuickBooks invoices",
  compensation: "Reverse with set_qbo_push_defaults and the previous options.",
  input: z.object({ allowAch: z.boolean(), allowCard: z.boolean() }), roles: ["admin"],
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("set_qbo_push_defaults", {
    p_brewery: ctx.breweryId, p_allow_ach: input.allowAch, p_allow_card: input.allowCard,
    p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_qbo_vendor_mapping", description: "Bind a vendor's exact QuickBooks ID to the connected company for receipt Bills",
  compensation: "Reverse with set_qbo_vendor_mapping and the previous QuickBooks ID; a first mapping cannot be cleared.",
  input: z.object({ vendorId: z.string().uuid(), qboVendorId: z.string().trim().min(1) }), roles: ["admin"],
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("set_qbo_vendor_mapping", {
    p_brewery: ctx.breweryId, p_vendor: input.vendorId, p_qbo_vendor_id: input.qboVendorId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_qbo_purchase_account", description: "Set the exact QuickBooks expense or inventory asset account ID used by all material receipt Bills",
  compensation: "Reverse with set_qbo_purchase_account and the previous account ID; a first account cannot be cleared.",
  input: z.object({ qboAccountId: z.string().trim().min(1) }), roles: ["admin"],
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("set_qbo_purchase_account", {
    p_brewery: ctx.breweryId, p_qbo_account_id: input.qboAccountId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "post_receipt_bill", description: "Post one frozen Bill per receipt revision chain; an uncertain retry reconciles the original Bill without creating another; corrections and payments remain in QuickBooks",
  compensation: "Reverse in QuickBooks by correcting or voiding the Bill.",
  input: z.object({ receiptId: z.string().uuid(), newAttemptReason: z.literal("corrected").optional() }), roles: ["admin"], requiresConfirmation: true,
  handler: async (ctx, input, execution) => {
    // Keep server-only transport out of the provider-free registry/docs loader.
    const { postReceiptBill, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return postReceiptBill(ctx, input.receiptId, execution.requestId, new QboOAuthClient(qboConfig()), input.newAttemptReason);
  },
});

const invoicePushInput = z.object({
  invoiceId: z.string().uuid(),
  newAttemptReason: z.enum(["corrected", "remote_deleted"]).optional(),
});

defineQuery({
  name: "get_qbo_invoice_tax", agentHidden: true, description: "Check QuickBooks tax treatment before a new push. Returns a message and, for taxable sales, the available sales tax choices. Does not start a push.",
  input: invoicePushInput, roles: ["admin", "sales"],
  handler: async (ctx, input) => {
    // The docs registry runs without the server-only QuickBooks client.
    const { getQboInvoiceTax, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return getQboInvoiceTax(ctx, input.invoiceId, new QboOAuthClient(qboConfig()), input.newAttemptReason);
  },
});

defineCommand({
  name: "push_invoice_to_qbo", description: "Push a frozen local invoice or credit memo to the current QuickBooks company with a durable request ID",
  compensation: "Reverse in QuickBooks by voiding or deleting the document, then run sync_qbo_payments. A sync reads a credit memo only for 90 days after its push.",
  input: invoicePushInput.extend({
    salesTax: z.object({
      realmId: z.string().min(1).describe("The QuickBooks company id returned by get_qbo_invoice_tax"),
      customerRef: z.string().min(1).describe("The QuickBooks customer id returned by get_qbo_invoice_tax"),
      code: z.string().trim().min(1).describe("Selected sales tax option value from get_qbo_invoice_tax, including automatic when offered"),
    }).optional().describe("Use the company and customer returned with the options. Omit for exemptions, saved credit tax and exact retries."),
  }),
  roles: ["admin", "sales"], requiresConfirmation: true,
  handler: async (ctx, input, execution) => {
    const { pushInvoiceToQbo, qboConfig, QboOAuthClient } = await import("@/lib/qbo");
    return pushInvoiceToQbo(ctx, input.invoiceId, execution.requestId, new QboOAuthClient(qboConfig()), input.newAttemptReason, input.salesTax);
  },
});

defineCommand({
  name: "start_over_invoice_push", description: "Close a waiting QuickBooks push that MGR knows it never sent, so the customer, items, sales tax and payment options can be chosen again. Retry the push first; this is for a retry that reports a conflict. Refused for a push QuickBooks may have received",
  compensation: "Cannot be undone; send the document with push_invoice_to_qbo and newAttemptReason corrected. A credit memo is refused while its sale is written off, voided or deleted, or has a payment recorded in MGR.",
  input: z.object({ invoiceId: z.string().uuid() }), roles: ["admin"], requiresConfirmation: true,
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("start_over_invoice_push", {
    p_brewery: ctx.breweryId, p_invoice: input.invoiceId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "sync_qbo_payments", description: "Read one frozen batch of current QuickBooks invoices and credit memos, including invoice cash evidence and confirmed document deletions, then apply it all-or-none; the exact requestId replays the recorded result",
  compensation: "Cannot be undone; it copies QuickBooks, so fix the record there and sync again.",
  input: z.object({}), roles: ["admin", "sales"],
  handler: async (ctx, _input, execution) => {
    const { qboConfig, QboOAuthClient, syncQboInvoices } = await import("@/lib/qbo");
    return syncQboInvoices(ctx, execution.requestId, new QboOAuthClient(qboConfig()));
  },
});

defineCommand({
  name: "write_off_invoice", description: "Mark an invoice written off in MGR without recording cash or changing QuickBooks: one voided or deleted in QuickBooks, or an unpaid one QuickBooks never received (its MGR payments stay)",
  compensation: "Cannot be undone; no command clears a write-off.",
  input: z.object({ invoiceId: z.string().uuid(), reason: z.string().trim().min(1).max(500).describe("Why the invoice is written off") }),
  roles: ["admin"], requiresConfirmation: true,
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("write_off_invoice", {
    p_brewery: ctx.breweryId, p_invoice: input.invoiceId, p_reason: input.reason,
    p_request_id: execution.requestId,
  })),
});

// A credit memo's page offers a QuickBooks push only when start_qbo_push would
// take it: not while the credited sale is paid in MGR, written off, voided or deleted.
// The real page and get_invoice run over in-memory rows; credited_sale_block and the
// refusal itself are covered against a database in tests/invoice-payments.test.ts.
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const tables = vi.hoisted(() => ({} as Record<string, Record<string, unknown>[]>));
const pushFacts = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const viewer = vi.hoisted(() => ({ roles: ["sales"] }));

/** A read-only PostgREST stand-in: it filters on a row's own columns and returns each row whole. */
function from(table: string) {
  let rows = tables[table]!;
  const query = {
    select: () => query, order: () => query, limit: () => query, range: () => query,
    eq: (column: string, value: unknown) => { if (!column.includes(".")) rows = rows.filter(row => row[column] === value); return query; },
    in: (column: string, values: unknown[]) => { rows = rows.filter(row => values.includes(row[column])); return query; },
    is: () => query,
    single: async () => ({ data: rows[0] ?? null, error: null }),
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve),
  };
  return query;
}

vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", roles: viewer.roles, timeZone: "America/New_York" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({
  // Every RPC here is invoice_push_facts, which answers no rows for a memo that was never sent.
  breweryId: "brewery", userId: "user", roles: viewer.roles, db: { from, rpc: async () => ({ data: pushFacts.rows, error: null }) },
}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }), notFound: () => { throw new Error("not found"); } }));

import InvoiceDetailPage from "@/app/(app)/invoices/[id]/page";
import { BreweryProvider } from "@/lib/brewery-provider";

const SALE = "a0000000-0000-4000-8000-000000000001";
const MEMO = "a0000000-0000-4000-8000-000000000002";

const PAID = "Payments recorded in MGR for the credited sale", CLOSED = "The credited sale was written off, voided or deleted";

it.each([
  { block: "paid", pending: false, reason: PAID, button: null },
  { block: "closed", pending: false, reason: CLOSED, button: null },
  { block: null, pending: false, reason: null, button: "Push to QuickBooks" },
  // credited_sale_block is null while a push is pending, whatever happened to the sale.
  { block: null, pending: true, reason: null, button: "Retry exact push" },
])("a credit memo with block $block and pending push $pending offers $button", async ({ block, pending, reason, button }) => {
  pushFacts.rows = pending ? [{ invoice_id: MEMO, has_pending_push: true, was_pushed: false }] : [];
  const html = await memoPage(block);
  expect(["Push to QuickBooks", "Retry exact push"].filter(name => html.includes(`>${name}</button>`))).toEqual(button ? [button] : []);
  expect([PAID, CLOSED].filter(text => html.includes(text))).toEqual(reason ? [reason] : []);
});

it.each([
  { role: "admin", buttons: ["Retry exact push", "Start over"], next: "retry first · if that reports a conflict, start over" },
  { role: "sales", buttons: ["Retry exact push"], next: "retry first · if that reports a conflict, an Admin can start over" },
  { role: "warehouse", buttons: [], next: "Admin or Sales can retry" },
])("tells $role that a waiting push sent nothing, with $buttons", async ({ role, buttons, next }) => {
  viewer.roles = [role];
  pushFacts.rows = [{ invoice_id: MEMO, has_pending_push: true, was_pushed: true, never_sent: true }];
  const html = await memoPage(null);
  expect(["Push to QuickBooks", "Retry exact push", "Start over"].filter(name => html.includes(`>${name}</button>`))).toEqual(buttons);
  expect(html).toContain(`Nothing was sent to QuickBooks · ${next}`);
});

/** The memo's page as the current viewer gets it, with credited_sale_block set to `block`. */
async function memoPage(block: string | null) {
  const brewery_id = "brewery";
  const memoLine = { id: "memo-line", brewery_id, invoice_id: MEMO, kind: "sku", sku_id: "sku", qty: -1, unit_price_cents: 5000, amount_cents: -5000, description: "Hazy", credited_invoice_line_id: "sale-line", skus: null };
  Object.assign(tables, {
    invoices: [{
      id: MEMO, brewery_id, kind: "credit_memo", invoice_no: 1042, customer_id: "customer", shipment_id: null, issued_on: "2026-12-01", due_on: null, paid_at: null, written_off_at: null,
      has_qbo_credit_push: false, qbo_invoice_id: null, qbo_sync_status: "pending", qbo_sync_error: null, qbo_remote_state: "live", qbo_total_cents: null, qbo_tax_cents: null,
      qbo_balance_cents: null, qbo_cash_collected_cents: 0, qbo_accountant_drift: false, shipments: null,
      customers: { id: "customer", name: "Al's Bar", qbo_customer_id: "12", qbo_realm_id: "realm" }, breweries: { name: "Demo", invoice_address: null }, credited_sale_block: block,
    }],
    invoice_lines: [{ id: "sale-line", brewery_id, invoice_id: SALE, invoices: { id: SALE, invoice_no: 1041, kind: "invoice" } }, memoLine],
    invoice_lines_with_returns: [memoLine],
    invoice_totals: [{ invoice_id: MEMO, brewery_id, local_paid_cents: 0, local_credit_cents: 0 }],
    invoice_payments: [], invoice_questions: [], qbo_pushes: [],
    qbo_connections: [{ id: "connection", brewery_id, realm_id: "realm", state: "connected", qbo_beer_sales_item_id: "7" }],
  });
  const page = await InvoiceDetailPage({ params: Promise.resolve({ id: MEMO }) });
  return renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "user" } as ComponentProps<typeof BreweryProvider>, page));
}

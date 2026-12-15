// tests/invoices-unpaid-filter.test.ts — list_invoices({ status: "unpaid" })
// keeps only invoices that still owe money, in the query, across pages (#1516).
import { beforeAll, expect, it } from "vitest";
import { admin, insertFixture, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Page = { rows: { id: string }[]; nextCursor: string | null; total?: number };
let staff: Ctx, warehouse: Ctx;
const id = () => crypto.randomUUID();
const owed = { ledger: id(), qboOwed: id(), qboOwedMarkedPaid: id(), qboUnknown: id(), pending: id(), previouslyPushed: id() };
const settled = { zero: id(), empty: id(), paid: id(), qboSettled: id(), qboCredit: id(), writtenOff: id(), voided: id(), creditMemo: id() };

beforeAll(async () => {
  const brewery = await makeBrewery();
  staff = await makeStaffCtx(brewery.id, "sales");
  warehouse = await makeStaffCtx(brewery.id, "warehouse");
  const { customerId } = await seedCustomer(brewery.id);
  const { skuId } = await seedCatalog(brewery.id);
  // Seconds apart, newest first in this order, so paging has a stable shape.
  const rows: Record<string, unknown>[] = [
    { id: settled.zero },
    { id: owed.ledger },
    { id: settled.empty },
    { id: owed.qboOwed, qbo_balance_cents: 5000 },
    { id: owed.qboOwedMarkedPaid, paid_at: "2026-10-01T12:00:00Z", qbo_balance_cents: 2500 },
    { id: owed.qboUnknown, qbo_invoice_id: "unknown-balance" },
    { id: owed.pending },
    { id: owed.previouslyPushed },
    { id: settled.paid, paid_at: "2026-10-01T12:00:00Z" },
    { id: settled.qboSettled, qbo_balance_cents: 0 },
    { id: settled.qboCredit, qbo_balance_cents: -500 },
    { id: settled.writtenOff, written_off_at: "2026-10-01T12:00:00Z", written_off_by: staff.userId, written_off_reason: "Uncollectable" },
    { id: settled.voided, qbo_remote_state: "voided", qbo_balance_cents: 5000 },
    { id: settled.creditMemo, kind: "credit_memo" },
  ];
  const { error } = await admin.from("invoices").insert(rows.map((row, i) => ({
    brewery_id: brewery.id, customer_id: customerId, kind: "invoice",
    created_at: new Date(Date.UTC(2026, 9, 20, 12, 0, 59 - i)).toISOString(), ...row,
  })), { defaultToNull: false }); // a column one row leaves out keeps its default
  if (error) throw error;
  await admin.from("invoice_lines").insert([
    { brewery_id: brewery.id, invoice_id: owed.ledger, sku_id: skuId, description: "Paid beer", qty: 1, unit_price_cents: 5000 },
    { brewery_id: brewery.id, invoice_id: settled.zero, sku_id: skuId, description: "Free beer", qty: 1, unit_price_cents: 0 },
  ]).throwOnError();
  const connection = (await admin.from("qbo_connections").insert({
    brewery_id: brewery.id, realm_id: `realm-${id()}`, state: "connected",
  }).select("id, realm_id").single().throwOnError()).data!;
  insertFixture("qbo_pushes", (["pending", "pushed"] as const).map(status => ({
    brewery_id: brewery.id, invoice_id: status === "pending" ? owed.pending : owed.previouslyPushed,
    connection_id: connection.id, realm_id: connection.realm_id, entity_type: "Invoice",
    provider_request_id: id(), request_body: {}, local_snapshot: {}, attempt_reason: "initial", status,
    ...(status === "pushed" ? { qbo_entity_id: "previous-company", response: {}, finished_at: "2026-10-01T12:00:00Z" } : {}),
  })));
});

for (const role of ["sales", "warehouse"] as const) {
  it(`excludes zero local balances before cursor pagination for ${role}, preserving known and unknown QuickBooks balances`, async () => {
    const ctx = role === "sales" ? staff : warehouse;
    const first = await runCommand("list_invoices", { status: "unpaid", limit: 2 }, ctx) as Page;
    expect(first.rows.map(row => row.id)).toEqual([owed.ledger, owed.qboOwed]);
    const next = await runCommand("list_invoices", { status: "unpaid", limit: 2, cursor: first.nextCursor }, ctx) as Page;
    expect(next.rows.map(row => row.id)).toEqual([owed.qboOwedMarkedPaid, owed.qboUnknown]);
    const last = await runCommand("list_invoices", { status: "unpaid", limit: 2, cursor: next.nextCursor }, ctx) as Page;
    expect(last.rows.map(row => row.id)).toEqual([owed.pending, owed.previouslyPushed]);
    expect(last.nextCursor).toBeNull();
  });
}

it("counts only owing and unknown provider balances before numbered pagination", async () => {
  const page = await runCommand("list_invoices", { status: "unpaid", page: 2, limit: 2 }, staff) as Page;
  expect(page.total).toBe(Object.keys(owed).length);
  expect(page.rows.map(row => row.id)).toEqual([owed.qboOwedMarkedPaid, owed.qboUnknown]);
});

it("lists every invoice without the filter", async () => {
  const all = await runCommand("list_invoices", {}, staff) as Page;
  expect(all.rows).toHaveLength(Object.keys(owed).length + Object.keys(settled).length);
});

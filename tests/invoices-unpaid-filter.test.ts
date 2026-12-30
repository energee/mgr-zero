// tests/invoices-unpaid-filter.test.ts — list_invoices({ status: "unpaid" })
// keeps only invoices that still owe money, in the query, across pages (#1516).
import { beforeAll, expect, it, vi } from "vitest";
import { unpaidInvoices } from "@/app/(app)/invoices/invoice-data";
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
    brewery_id: brewery.id, customer_id: customerId, kind: "invoice", issued_on: "2026-10-01", due_on: "2026-10-20",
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

  it(`keeps ledger balances but not unknown, pending or previously pushed balances in Overdue for ${role}`, async () => {
    const ctx = role === "sales" ? staff : warehouse;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-22T12:00:00Z"));
      const overdue = await runCommand("list_invoices", { status: "overdue", page: 1 }, ctx) as Page;
      expect(overdue.rows.map(row => row.id)).toEqual([owed.ledger, owed.qboOwed, owed.qboOwedMarkedPaid]);
    } finally {
      vi.useRealTimers();
    }
  });
}

it("counts only owing and unknown provider balances before numbered pagination", async () => {
  const page = await runCommand("list_invoices", { status: "unpaid", page: 2, limit: 2 }, staff) as Page;
  expect(page.total).toBe(Object.keys(owed).length);
  expect(page.rows.map(row => row.id)).toEqual([owed.qboOwedMarkedPaid, owed.qboUnknown]);
});

it("filters unknown balances before paging Overdue at brewery midnight but keeps them in Unpaid", async () => {
  const b = await makeBrewery();
  const ctx = await makeStaffCtx(b.id, "sales");
  const { customerId } = await seedCustomer(b.id);
  const other = await seedCustomer(b.id, { name: "Other buyer" });
  await admin.from("breweries").update({ timezone: "America/New_York" }).eq("id", b.id).throwOnError();
  const bill = (due_on: string, overrides = {}) => ({
    brewery_id: b.id, customer_id: customerId, kind: "invoice" as const, due_on, issued_on: "2026-10-01",
    qbo_invoice_id: id(), qbo_sync_status: "pushed" as const, qbo_balance_cents: 4500, ...overrides,
  });
  const earlier = id(), oldest = id();
  await admin.from("invoices").insert([
    bill("2026-10-18", { id: earlier, created_at: "2026-10-20T16:00:00Z" }),
    bill("2026-10-17", { qbo_balance_cents: null, created_at: "2026-10-20T15:00:00Z" }),
    bill("2026-10-16", { id: oldest, created_at: "2026-10-20T14:00:00Z" }),
    bill("2026-10-19"), bill("2026-10-20"), bill("2026-10-18", { qbo_balance_cents: 0 }),
    bill("2026-10-18", { customer_id: other.customerId }),
  ], { defaultToNull: false }).throwOnError();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-10-20T03:59:00Z"));
    const filter = { status: "overdue", customerId, limit: 1 };
    const first = await runCommand("list_invoices", { ...filter, page: 1 }, ctx) as NonNullable<Parameters<typeof unpaidInvoices>[3]>;
    expect(first).toMatchObject({ total: 2, rows: [{ id: earlier }] });
    expect(await runCommand("list_invoices", { ...filter, cursor: first.nextCursor }, ctx)).toMatchObject({ rows: [{ id: oldest }], nextCursor: null });
    expect(await unpaidInvoices(ctx, customerId, "overdue", first)).toEqual({ cents: 9000, invoices: 2 });
    expect(await unpaidInvoices(ctx, customerId, "unpaid")).toEqual({ cents: null, invoices: 5 });
    expect(await unpaidInvoices(ctx, other.customerId, "overdue")).toEqual({ cents: 4500, invoices: 1 });
    vi.setSystemTime(new Date("2026-10-20T04:00:00Z"));
    expect(await runCommand("list_invoices", { ...filter, page: 1 }, ctx)).toMatchObject({ total: 3 });
  } finally {
    vi.useRealTimers();
  }
});

it("lists every invoice without the filter", async () => {
  const all = await runCommand("list_invoices", {}, staff) as Page;
  expect(all.rows).toHaveLength(Object.keys(owed).length + Object.keys(settled).length);
});

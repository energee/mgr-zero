// tests/invoices-unsent-filter.test.ts — list_invoices({ status: "unsent" })
// keeps only the invoices and credit memos that can still go to QuickBooks.
import { beforeAll, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Page = { rows: { id: string }[]; nextCursor: string | null; total?: number };
let sales: Ctx, warehouse: Ctx;
const id = () => crypto.randomUUID();
const unsent = {
  neverPushed: id(), rejected: id(), paymentVoided: id(), creditMemo: id(),
  // Their push started while the sale was still open, so QuickBooks may hold them and staff must still retry.
  pendingCreditOfWrittenOffSale: id(), pendingCreditOfPaidSale: id(),
};
const left = {
  pushed: id(), historical: id(), writtenOff: id(), paidInMgr: id(), voided: id(), deleted: id(),
  creditOfPaidSale: id(), creditOfWrittenOffSale: id(), creditOfVoidedSale: id(), creditOfDeletedSale: id(),
};

beforeAll(async () => {
  const brewery = await makeBrewery();
  sales = await makeStaffCtx(brewery.id, "sales");
  warehouse = await makeStaffCtx(brewery.id, "warehouse");
  const { customerId } = await seedCustomer(brewery.id);
  const { skuId } = await seedCatalog(brewery.id);
  // Seconds apart, newest first in this order, so paging has a stable shape.
  const rows: Record<string, unknown>[] = [
    { id: left.pushed, qbo_sync_status: "pushed", qbo_invoice_id: "remote" },
    { id: unsent.neverPushed },
    { id: left.historical, qbo_sync_status: "not_synced" },
    { id: unsent.rejected, qbo_sync_status: "push_failed", qbo_sync_error: "QuickBooks rejected the invoice" },
    { id: left.writtenOff, written_off_at: "2026-10-01T12:00:00Z", written_off_by: sales.userId, written_off_reason: "Uncollectable" },
    { id: unsent.paymentVoided },
    { id: left.paidInMgr },
    { id: left.voided, qbo_sync_status: "pushed", qbo_invoice_id: "remote-voided", qbo_remote_state: "voided" },
    { id: left.deleted, qbo_sync_status: "pushed", qbo_invoice_id: "remote-deleted", qbo_remote_state: "deleted" },
    { id: left.creditOfPaidSale, kind: "credit_memo" },
    { id: left.creditOfWrittenOffSale, kind: "credit_memo" },
    { id: left.creditOfVoidedSale, kind: "credit_memo" },
    { id: left.creditOfDeletedSale, kind: "credit_memo" },
    { id: unsent.creditMemo, kind: "credit_memo" },
    { id: unsent.pendingCreditOfWrittenOffSale, kind: "credit_memo" },
    { id: unsent.pendingCreditOfPaidSale, kind: "credit_memo" },
  ];
  await admin.from("invoices").insert(rows.map((row, i) => ({
    brewery_id: brewery.id, customer_id: customerId, kind: "invoice",
    created_at: new Date(Date.UTC(2026, 9, 20, 12, 0, 59 - i)).toISOString(), ...row,
  })), { defaultToNull: false }).throwOnError(); // a column one row leaves out keeps its default
  const sale = async (invoiceId: string) => (await admin.from("invoice_lines").insert({
    brewery_id: brewery.id, invoice_id: invoiceId, sku_id: skuId, description: "Beer", qty: 2, unit_price_cents: 5000,
  }).select("id").single().throwOnError()).data!.id;
  await sale(unsent.paymentVoided);
  const paidLine = await sale(left.paidInMgr), writtenOffLine = await sale(left.writtenOff);
  await admin.from("invoice_lines").insert([
    [left.creditOfPaidSale, paidLine], [left.creditOfWrittenOffSale, writtenOffLine],
    [unsent.pendingCreditOfPaidSale, paidLine], [unsent.pendingCreditOfWrittenOffSale, writtenOffLine],
    [left.creditOfVoidedSale, await sale(left.voided)], [left.creditOfDeletedSale, await sale(left.deleted)],
    [unsent.creditMemo, await sale(unsent.neverPushed)],
  ].map(([invoice_id, credited_invoice_line_id]) => ({
    brewery_id: brewery.id, invoice_id, credited_invoice_line_id, sku_id: skuId, description: "Return", qty: -1, unit_price_cents: 5000,
  }))).throwOnError();
  const { data: connection } = await admin.from("qbo_connections").insert({ brewery_id: brewery.id, realm_id: id(), state: "connected" })
    .select("id, realm_id").single().throwOnError();
  sql(`insert into public.qbo_pushes(brewery_id,invoice_id,connection_id,realm_id,entity_type,provider_request_id,request_body,local_snapshot,attempt_reason)
    select '${brewery.id}',memo::uuid,'${connection!.id}','${connection!.realm_id}','CreditMemo',gen_random_uuid(),'{}','{}','initial'
    from unnest(array['${unsent.pendingCreditOfWrittenOffSale}','${unsent.pendingCreditOfPaidSale}']) memo`);
  // Payments are written only by the payment commands, so the service role cannot insert them.
  const pay = (invoiceId: string) => sql(`insert into public.invoice_payments(brewery_id,invoice_id,amount_cents,received_on,method,recorded_by)
    values('${brewery.id}','${invoiceId}',1000,'2026-10-20','check','${sales.userId}') returning id`)[0];
  pay(left.paidInMgr);
  sql(`insert into public.invoice_payment_voids(brewery_id,payment_id,reason,voided_by)
    values('${brewery.id}','${pay(unsent.paymentVoided)}','Wrong invoice','${sales.userId}')`);
});

for (const role of ["sales", "warehouse"] as const) {
  it(`lists only documents QuickBooks can still receive, before paging, for ${role}`, async () => {
    const ctx = role === "sales" ? sales : warehouse;
    const first = await runCommand("list_invoices", { status: "unsent", page: 1, limit: 3 }, ctx) as Page;
    expect(first.total).toBe(Object.keys(unsent).length);
    expect(first.rows.map(row => row.id)).toEqual([unsent.neverPushed, unsent.rejected, unsent.paymentVoided]);
    const last = await runCommand("list_invoices", { status: "unsent", page: 2, limit: 3 }, ctx) as Page;
    expect(last.rows.map(row => row.id)).toEqual([unsent.creditMemo, unsent.pendingCreditOfWrittenOffSale, unsent.pendingCreditOfPaidSale]);
  });
}

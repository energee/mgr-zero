// tests/register-cell-keys.test.ts — server-built register cells carry keys
// (#1137). Batches, Orders, Invoices, Finished goods and Catalog build their headers,
// cells and thumbnails in server components and hand them to the client RecordTable as
// array props, so React warns "Each child in a list should have a unique key"
// for any element without one. RecordTable's own index keys do not reach them.
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { BatchesView } from "../components/mgr/views/batches";
import { OrdersView } from "../components/mgr/views/orders-list";
import { InvoicesView } from "../components/mgr/views/invoices";
import { FinishedGoodsView } from "../components/mgr/views/finished-goods";
import { CatalogView } from "../components/mgr/views/catalog";
import { batchesBrewer } from "./fixtures/production";
import { ordersWorkList } from "./fixtures/orders";
import { DEMO_TIME_ZONE } from "./fixtures/settings";
import { toInvoiceListRow, type InvoiceListRecord } from "@/lib/mgr/invoices-view";
import { finishedGoodsList, finishedGoodsMovements } from "./fixtures/inventory";
import { catalogBrands } from "./fixtures/catalog";
import { toBatchesViewProps } from "../lib/mgr/batches-view";
import { toOrdersListViewProps } from "../lib/mgr/orders-list-view";
import { toFinishedGoodsViewProps } from "../lib/mgr/finished-goods-view";
import { toCatalogViewProps } from "../lib/mgr/catalog-view";
import type { RecordTableRow } from "../components/mgr/views/record-table";

const invoice: InvoiceListRecord = { id: "invoice", invoice_no: 1042, kind: "invoice", due_on: "2026-09-12", paid_at: null, qbo_sync_status: "pushed", qbo_sync_error: null, qbo_remote_state: "live", qbo_balance_cents: 98000, qbo_cash_collected_cents: 0, qbo_accountant_drift: false, written_off_at: null, subtotal_cents: 98000, total_cents: 98000, has_pending_qbo_push: false, has_qbo_credit_push: false, qbo_invoice_id: "qbo-1042", local_paid_cents: 0, local_credit_cents: 0, was_pushed_to_qbo: true, customers: { name: "Ridgeline" } };

const invoiceList = [
  { ...invoice, due_on: "2026-10-03", total_cents: 94800, subtotal_cents: 94800, qbo_balance_cents: 94800 },
  { ...invoice, id: "edited", invoice_no: 1041, customers: { name: "Al’s Bar" }, qbo_accountant_drift: true, quickbooks_link: { href: "#", reason: null }, total_cents: 104000, qbo_balance_cents: 104000 },
  { ...invoice, id: "voided", invoice_no: 1040, customers: { name: "Teresa’s" }, qbo_remote_state: "voided" as const, total_cents: 0, qbo_balance_cents: 0 },
  // A rejected push created no QuickBooks invoice, so MGR's payment ledger owns its balance (#1045).
  { ...invoice, id: "failed", invoice_no: 1039, customers: { name: "Al’s Bar and Kitchen with an intentionally long customer name" }, qbo_invoice_id: null, was_pushed_to_qbo: false, qbo_sync_status: "push_failed" as const, qbo_sync_error: "QuickBooks rejected this invoice because the required deposit item mapping is missing", total_cents: 54000, qbo_balance_cents: null },
  { ...invoice, id: "pushed", invoice_no: 1038, customers: { name: "Al’s Bar" }, due_on: "2026-10-20" },
  { ...invoice, id: "due-today", invoice_no: 1037, due_on: "2026-10-04", qbo_balance_cents: 98000 },
  { ...invoice, id: "paid", invoice_no: 1036, paid_at: "2026-08-29T12:00:00Z", qbo_balance_cents: 0, qbo_cash_collected_cents: 98000 },
  { ...invoice, id: "deleted", invoice_no: 1035, customers: { name: "Teresa’s" }, qbo_remote_state: "deleted" as const },
  { ...invoice, id: "settled", invoice_no: 1034, qbo_balance_cents: 0 },
  { ...invoice, id: "settled-with-cash", invoice_no: 1031, paid_at: "2026-09-30T12:00:00Z", qbo_balance_cents: 0, qbo_cash_collected_cents: 48000 },
  // A first push whose result is unknown: no QuickBooks identity yet, and the pending push keeps the balance unknown.
  { ...invoice, id: "unknown-push", invoice_no: 1030, qbo_invoice_id: null, was_pushed_to_qbo: false, qbo_sync_status: "pending" as const, has_pending_qbo_push: true, qbo_balance_cents: null },
  { ...invoice, id: "partial", invoice_no: 1033, customers: null, due_on: "2026-10-20", qbo_balance_cents: 50000, qbo_cash_collected_cents: 48000 },
  { ...invoice, id: "written-off", invoice_no: 1032, customers: { name: "Teresa’s" }, qbo_remote_state: "deleted" as const, written_off_at: "2026-09-30T15:00:00Z" },
  // Never sent to QuickBooks: payments recorded in MGR set the balance and paid state (#1045).
  { ...invoice, id: "local-partial", invoice_no: 1029, customers: { name: "Teresa’s" }, qbo_invoice_id: null, was_pushed_to_qbo: false, qbo_sync_status: "pending" as const, qbo_balance_cents: null, local_paid_cents: 40000 },
  { ...invoice, id: "local-paid", invoice_no: 1028, qbo_invoice_id: null, was_pushed_to_qbo: false, qbo_sync_status: "pending" as const, qbo_balance_cents: null, local_paid_cents: 98000, paid_at: "2026-09-25T04:00:00Z" },
  { ...invoice, id: "local-credit", invoice_no: 1027, qbo_invoice_id: null, was_pushed_to_qbo: false, qbo_sync_status: "pending" as const, qbo_balance_cents: null, local_paid_cents: 98000, local_credit_cents: 20000, paid_at: "2026-09-25T04:00:00Z" },
  { ...invoice, id: "historical", invoice_no: 1001, qbo_sync_status: "not_synced" as const, paid_at: "2025-08-14T16:00:00Z", due_on: "2025-08-14", qbo_balance_cents: null },
  { ...invoice, id: "number-unavailable", invoice_no: null, qbo_invoice_id: null, was_pushed_to_qbo: false, qbo_sync_status: "pending" as const, has_pending_qbo_push: true, due_on: null, qbo_balance_cents: null },
  { ...invoice, id: "credit", invoice_no: 12, kind: "credit_memo" as const, total_cents: -18000, subtotal_cents: -18000, due_on: null, qbo_balance_cents: null },
].map(row => toInvoiceListRow(row, ["admin"], true, DEMO_TIME_ZONE, new Date("2026-10-04T12:00:00Z")));

/** The headers and rows each view passes to RecordTable. */
const captured = vi.hoisted((): { headers: ReactNode[]; rows: RecordTableRow[] }[] => []);
vi.mock("../components/mgr/views/record-table", () => ({
  RECORD_LINK: "",
  RecordTable: ({ headers, rows }: { headers: ReactNode[]; rows: RecordTableRow[] }) => {
    captured.push({ headers, rows });
    return null;
  },
}));

it.each([
  ["Batches", createElement(BatchesView, { model: toBatchesViewProps(batchesBrewer) })],
  ["Orders", createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) })],
  ["Invoices", createElement(InvoicesView, { rows: invoiceList })],
  ["Finished goods", createElement(FinishedGoodsView, { model: toFinishedGoodsViewProps(finishedGoodsList), movements: finishedGoodsMovements })],
  ["Catalog", createElement(CatalogView, { model: toCatalogViewProps(catalogBrands) })],
] as const)("every element header, cell and thumbnail in the %s register has a key", (_name, view) => {
  captured.length = 0;
  renderToStaticMarkup(view);
  const parts = captured
    .flatMap(({ headers, rows }) => [...headers, ...rows.flatMap((row) => [...row.cells, row.note, row.media])])
    .filter(isValidElement);
  expect(parts.length).toBeGreaterThan(0);
  const unkeyed = parts.filter((part) => part.key == null);
  expect(unkeyed.map((part) => (typeof part.type === "function" ? part.type.name : String(part.type)))).toEqual([]);
});

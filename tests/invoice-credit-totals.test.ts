// Signed provider credit totals across shared state, staff and buyer rendering.
import { createElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InvoiceView } from "@/components/mgr/views/invoice";
import { InvoicesView } from "@/components/mgr/views/invoices";
import { PortalInvoiceView } from "@/components/mgr/views/portal-invoice";
import { PortalInvoicesView } from "@/components/mgr/views/portal-invoices";
import { buyerInvoicePayment, commerceWorkflow, invoiceDetailSettlement } from "@/lib/mgr/commerce-workflow";
import { invoiceCurrentTotalCents } from "@/lib/mgr/invoice-state";
import { toInvoiceViewProps } from "@/lib/mgr/invoice-view";
import { toInvoiceListRow, type InvoiceListRecord } from "@/lib/mgr/invoices-view";
import { toPortalInvoiceViewProps } from "@/lib/mgr/portal-invoice-view";
import { toPortalInvoicesViewProps } from "@/lib/mgr/portal-invoices-view";
import { creditMemoAls } from "./fixtures/invoice";

const lines = [
  { id: "beer", kind: "sku", qty: -1, unit_price_cents: 42400, amount_cents: -42400, description: "Returned beer", skus: null },
  { id: "deposit", kind: "keg_deposit_refund", qty: -2, unit_price_cents: 3000, amount_cents: -6000, description: "Keg deposit refund", skus: null },
];
const brewery = { name: "Credit fixture brewing", customer_phone: null };
const cases = [
  { name: "local only", qbo_total_cents: null, qbo_tax_cents: null, cents: -48400, total: "−$484.00", rows: [] },
  { name: "untaxed", qbo_total_cents: 48400, qbo_tax_cents: 0, cents: -48400, total: "−$484.00", rows: [] },
  { name: "taxed", qbo_total_cents: 51792, qbo_tax_cents: 3392, cents: -51792, total: "−$517.92", rows: [{ label: "Tax refunded (QuickBooks)", value: "−$33.92" }] },
  { name: "provider zero", qbo_total_cents: 0, qbo_tax_cents: 0, cents: 0, total: "$0.00", rows: [{ label: "Other QuickBooks changes", value: "$484.00" }] },
  { name: "tax unavailable", qbo_total_cents: 51792, qbo_tax_cents: null, cents: -51792, total: "−$517.92", rows: [{ label: "Other QuickBooks changes", value: "−$33.92" }] },
  { name: "edited taxable credit", qbo_total_cents: 50792, qbo_tax_cents: 3392, cents: -50792, total: "−$507.92", rows: [{ label: "Tax refunded (QuickBooks)", value: "−$33.92" }, { label: "Other QuickBooks changes", value: "$10.00" }] },
];

describe.each(cases)("$name credit total", ({ qbo_total_cents, qbo_tax_cents, cents, total, rows }) => {
  const invoice = { ...creditMemoAls.invoice, shipment_id: null, qbo_total_cents, qbo_tax_cents };
  const snapshot = { ...creditMemoAls, invoice, lines };

  it("uses the signed gross amount without making the credit payable", () => {
    expect(invoiceCurrentTotalCents(invoice, -48400)).toBe(cents);
    expect(invoiceDetailSettlement(snapshot)).toMatchObject({ localCents: -48400, totalCents: cents, paymentBalanceCents: null, state: "credit_memo" });
    expect(buyerInvoicePayment(invoice)).toEqual({ state: "credit_memo", payable: false });
    expect(commerceWorkflow("get_invoice", snapshot)?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment", blockedBy: "credit_memo" });
  });

  it("renders the staff register and detail with the same gross credit and frozen lines", () => {
    const detail = toInvoiceViewProps(snapshot);
    const record: InvoiceListRecord = {
      ...invoice, qbo_sync_status: "pushed", qbo_sync_error: null, qbo_remote_state: "live", qbo_balance_cents: 7600,
      qbo_cash_collected_cents: 0, qbo_accountant_drift: false, written_off_at: null, subtotal_cents: -48400,
      total_cents: cents, has_pending_qbo_push: false, was_pushed_to_qbo: true, local_paid_cents: 0, local_credit_cents: 0,
    };
    const row = toInvoiceListRow(record, ["admin"], true, "UTC");
    expect(row.total).toEqual({ cents, value: total });
    expect(row.paymentBalanceCents).toBeNull();
    expect(detail.summary.total).toEqual({ label: "Credit memo total", value: total });
    expect(detail.summary.rows).toEqual([{ label: "Items", value: "−$424.00" }, { label: "Keg deposits", value: "−$60.00" }, ...rows]);
    expect(detail.lines.map(line => line.amount)).toEqual(["−$424.00", "−$60.00"]);
    const html = render(createElement(InvoiceView, { model: detail, correction: null }));
    expect(html).toContain(total);
    expect(html).not.toContain("Record payment");
    for (const summary of rows) expect(html).toContain(summary.label);
    expect(render(createElement(InvoicesView, { rows: [row] }))).toContain(total);
  });

  it("renders the buyer list and detail without offering payment even with a stale positive balance", () => {
    const detail = toPortalInvoiceViewProps({ invoice: { ...invoice, total_cents: cents }, lines, brewery });
    const list = toPortalInvoicesViewProps({ invoices: [{ ...invoice, invoice_lines: lines }] });
    expect(list.rows[0]).toMatchObject({ total, detail: "credit", unpaid: false });
    expect(detail).toMatchObject({ total, creditSummary: rows, payable: false, status: "Credit", balanceDue: undefined });
    expect(detail.lines.map(line => line.amount)).toEqual(["−$424.00", "−$60.00"]);
    const html = render(createElement(PortalInvoiceView, { model: detail, variant: "pay", paymentAction: "/not-a-payment" }));
    expect(html).toContain(total);
    expect(html).toContain("Credit memo total");
    expect(html).not.toContain("Invoice total");
    expect(html).not.toContain("Pay invoice");
    expect(html).not.toContain("Balance due");
    for (const summary of rows) expect(html).toContain(summary.label);
    expect(render(createElement(PortalInvoicesView, { model: list, linkRows: true }))).toContain(total);
  });
});

it("keeps ordinary invoice totals positive, with local fallback and a provider zero", () => {
  expect(invoiceCurrentTotalCents({ kind: "invoice", qbo_total_cents: 51792 }, 48400)).toBe(51792);
  expect(invoiceCurrentTotalCents({ kind: "invoice", qbo_total_cents: 0 }, 48400)).toBe(0);
  expect(invoiceCurrentTotalCents({ kind: "invoice" }, 48400)).toBe(48400);
  expect(invoiceCurrentTotalCents({ kind: "credit_memo" }, -48400)).toBe(-48400);
});

it("keeps a zeroed voided credit unavailable rather than restoring its frozen amount", () => {
  const invoice = { ...creditMemoAls.invoice, qbo_remote_state: "voided" as const, qbo_total_cents: 0, qbo_tax_cents: 0 };
  const staff = toInvoiceViewProps({ ...creditMemoAls, invoice, lines });
  expect(staff).toMatchObject({ state: { label: "Voided" }, summary: { total: { value: "$0.00" }, note: "Voided in QuickBooks. This credit is no longer available." }, paymentBalanceCents: null });
  const buyer = toPortalInvoiceViewProps({ invoice: { ...invoice, total_cents: 0 }, lines, brewery });
  expect(buyer).toMatchObject({ total: "$0.00", status: "Voided", payable: false });
});

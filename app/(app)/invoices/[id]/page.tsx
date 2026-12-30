// app/(app)/invoices/[id]/page.tsx — Invoice (screen record): one invoice or
// credit memo with its lines and total, the buyer's questions about it with
// Mark answered (resolve_invoice_question, mark-answered.tsx), and for an
// invoice still owed or paid (invoiceIsCreditable) Return in the closing
// Correct a shipment section: a credit memo against a subset of lines
// (credit-memo-form.tsx). Payments recorded in MGR (#1045, payment-form.tsx):
// Record payment when the model says the invoice takes one and the viewer may
// run record_invoice_payment (its Method starts on the customer's last
// payment method), and Void on each unvoided payment for a viewer
// who may run void_invoice_payment; otherwise both slots are null.
// QuickBooks mapping, exact retry, starting over a push that sent nothing,
// corrected re-push and local write-off use the same registered commands as
// the API. Write off also shows for an outstanding local balance (#1228) when
// the viewer may run write_off_invoice.
// Print is the pick sheet's PrintButton: the browser's own print of this page.
// An unknown id renders not-found.
import { InvoiceReturnButton, InvoiceView } from "@/components/mgr/views/invoice";
import { canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { getInvoicePageData } from "../invoice-data";
import { invoiceMappingRows, invoiceTitle, toInvoiceViewProps, type InvoicePaymentRecord, type InvoiceSnapshot } from "@/lib/mgr/invoice-view";
import { MarkAnswered } from "./mark-answered";
import { qboInvoicePresentation, type QboStaffInvoiceLink } from "@/lib/mgr/qbo-ui";
import { invoiceIsCreditable } from "@/lib/mgr/invoice-state";
import { breweryDate } from "@/lib/date-format";
import { RecordPaymentForm, VoidPaymentForm } from "./payment-form";
import { PrintButton } from "@/app/(app)/pick/print-button";
import { QboInvoiceActions } from "@/app/(app)/settings/accounting/qbo-controls";
import type { PaymentMethod } from "@/lib/mgr/enums";
import type { QboHealth } from "@/lib/mgr/accounting-view";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { snapshot } = await getInvoicePageData(id);
  return { title: invoiceTitle((snapshot as { invoice: Invoice }).invoice) };
}

type Invoice = { id: string; shipment_id: string | null; invoice_no: number | null; kind: "invoice" | "credit_memo"; issued_on: string; due_on: string | null; paid_at: string | null; has_qbo_credit_push: boolean; qbo_invoice_id: string | null; qbo_sync_status: "pending" | "pushed" | "push_failed" | "not_synced"; qbo_sync_error: string | null; qbo_remote_state: "live" | "voided" | "deleted"; qbo_total_cents: number | null; qbo_tax_cents: number | null; qbo_balance_cents: number | null; qbo_cash_collected_cents: number; qbo_accountant_drift: boolean; written_off_at: string | null; breweries: { name: string; invoice_address: string | null }; customers: { id: string; name: string; qbo_customer_id: string | null; qbo_realm_id: string | null } | null; shipments: { orders: { id: string; order_no: number | null } | null } | null };
type InvoiceLine = { id: string; kind: string; sku_id: string | null; qty: number; unit_price_cents: number; amount_cents: number; description: string; skus: { name: string; brands: { name: string; alias: string | null } | null; formats: { name: string } | null } | null };
type Question = { id: string; body: string; created_at: string; answered_at: string | null; customers: { name: string } | null };

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, snapshot } = await getInvoicePageData(id);
  const { invoice, lines, payments, relatedDocuments, hasPendingPush, wasPushedToQbo, pushNeverSent, localPaidCents, localCreditCents, creditedSalePaid, creditedSaleClosed, quickbooksLink, lastPaymentMethod } = snapshot as { invoice: Invoice; lines: InvoiceLine[]; payments: InvoicePaymentRecord[]; relatedDocuments: InvoiceSnapshot["relatedDocuments"]; hasPendingPush: boolean; wasPushedToQbo: boolean; pushNeverSent: boolean; localPaidCents: number; localCreditCents: number; creditedSalePaid: boolean; creditedSaleClosed: boolean; quickbooksLink: QboStaffInvoiceLink | null; lastPaymentMethod: PaymentMethod | null };
  const [questions, health] = (await Promise.all([
    canRun(ctx, "list_invoice_questions") ? runCommand("list_invoice_questions", { invoiceId: id }, ctx) : [],
    brewery.roles.includes("admin") || brewery.roles.includes("sales") ? runCommand("get_qbo_connection", {}, ctx) : null,
  ])) as [Question[], QboHealth | null];
  const memo = invoiceIsCreditable(invoice) && canRun(ctx, "return_shipment")
    ? <InvoiceReturnButton href={`/invoices/${invoice.id}/return`} />
    : null;
  const realm = health?.connected ? health.realmId : null;
  const requiredMappings = realm && health
    ? invoiceMappingRows(invoice.customers, lines, realm, health, brewery.roles.includes("admin")) : [];
  const presentation = qboInvoicePresentation({ kind: invoice.kind, roles: brewery.roles, connected: Boolean(health?.connected), syncStatus: invoice.qbo_sync_status, localPaidCents, creditedSalePaid, creditedSaleClosed, hasPendingPush, pushNeverSent, syncError: invoice.qbo_sync_error, remoteState: invoice.qbo_remote_state, balanceCents: invoice.qbo_balance_cents, cashCollectedCents: invoice.qbo_cash_collected_cents, totalCents: invoice.qbo_total_cents, accountantDrift: invoice.qbo_accountant_drift, writtenOff: Boolean(invoice.written_off_at), missingMappings: requiredMappings.length > 0, canFixMappings: requiredMappings.some(row => !row.unavailable) });
  const mappings = presentation.showMappings ? requiredMappings : undefined;
  const model = toInvoiceViewProps({ invoice, lines, questions, mappings, payments, relatedDocuments, hasPendingPush, wasPushedToQbo, localPaidCents, localCreditCents, backHref: "/invoices", timeZone: brewery.timeZone });
  const recordPayment = model.paymentBalanceCents != null && canRun(ctx, "record_invoice_payment")
    ? <RecordPaymentForm invoiceId={invoice.id} balanceCents={model.paymentBalanceCents} invoiceLabel={model.title} today={breweryDate(brewery.timeZone)} quickbooksConnected={Boolean(health?.connected)} lastMethod={lastPaymentMethod} />
    : null;
  const accountingActions = model.localBalanceCents != null && canRun(ctx, "write_off_invoice")
    ? [...presentation.actions, "write_off" as const]
    : presentation.actions;
  return (
    <InvoiceView
      model={model}
      printAction={<PrintButton reason={null} />}
      recordPayment={recordPayment}
      paymentAction={canRun(ctx, "void_invoice_payment") ? (p) => <VoidPaymentForm paymentId={p.id} amount={p.amount} /> : null}
      staffLink={quickbooksLink}
      correction={memo}
      questionAction={(q) => <MarkAnswered questionId={q.id} />}
      quickbooks={{ detail: presentation.detail }}
      accountingActions={<QboInvoiceActions invoiceId={invoice.id} invoiceLabel={model.title} kind={invoice.kind} actions={accountingActions} owedCents={model.localBalanceCents} />}
    />
  );
}

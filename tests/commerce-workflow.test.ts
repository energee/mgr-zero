import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InvoicesView } from "@/components/mgr/views/invoices";
import { PortalInvoicesView } from "@/components/mgr/views/portal-invoices";
import { PortalOrdersView } from "@/components/mgr/views/portal-orders";
import { buyerInvoicePayment, buyerQuoteWorkflow, commerceWorkflow } from "@/lib/mgr/commerce-workflow";
import { toInvoiceViewProps } from "@/lib/mgr/invoice-view";
import { toInvoiceListRow } from "@/lib/mgr/invoices-view";
import { toPortalInvoiceViewProps } from "@/lib/mgr/portal-invoice-view";
import { toPortalInvoicesViewProps } from "@/lib/mgr/portal-invoices-view";
import { toPortalOrderViewProps } from "@/lib/mgr/portal-order-view";
import { toPortalOrdersViewProps } from "@/lib/mgr/portal-orders-view";
import { toPortalAccountViewProps } from "@/lib/mgr/portal-account-view";
import { releaseDetail, type ReleaseRow } from "@/lib/mgr/release-view";
import { creditMemoAls, invoiceFailedAls, invoiceLocalCreditBalance, invoiceLocalPartlyPaid } from "./fixtures/invoice";
import { portalInvoiceUnpaid } from "./fixtures/portal-invoices";
import { portalOrderShipped } from "./fixtures/portal-orders";

function staffSnapshot() {
  return {
    ...invoiceFailedAls,
    invoice: { ...invoiceFailedAls.invoice, shipment_id: "shipment", qbo_sync_status: "pending" as const },
  };
}

const release: ReleaseRow = {
  id: "release", batch_id: "batch", batch_no: 12, sku_id: "sku", sku_name: "Pils case",
  qty: 40, ships_from: "2026-12-20", orders_close_on: null, withdrawn_at: null,
  ready_on: "2026-12-20", open: true, cancelled: false, confirmed: 20, preordered: 8, remaining: 20,
};

describe("invoice workflow decisions", () => {
  it("offers a local payment only while MGR owns a positive balance", () => {
    const snapshot = staffSnapshot();
    const decision = commerceWorkflow("get_invoice", snapshot);
    expect(decision?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment" });
    expect(toInvoiceViewProps(snapshot).paymentBalanceCents).toBe(61500);
    expect(decision?.actions).toContainEqual({ command: "return_shipment", label: "Return or credit", blockedBy: "return_details_required" });
    expect(decision?.actions).toContainEqual({ command: "get_invoice_return_sources", label: "Review return sources" });
    const pending = { ...snapshot, hasPendingPush: true };
    expect(commerceWorkflow("get_invoice", pending)?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment", blockedBy: "accounting_push_pending" });
    expect(toInvoiceViewProps(pending).paymentBalanceCents).toBeNull();
  });

  it("blocks payment, not the amount due or write-off, when QuickBooks has a linked credit push", () => {
    const snapshot = { ...staffSnapshot(), localCreditCents: 7600 };
    snapshot.invoice.has_qbo_credit_push = true;
    const decision = commerceWorkflow("get_invoice", snapshot);
    expect(decision?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment", blockedBy: "credit_memo_push" });
    expect(decision?.recovery).toMatch(/record its payment in QuickBooks/);
    expect(decision?.actions).toContainEqual({ command: "write_off_invoice", label: "Write off invoice" });
    const model = toInvoiceViewProps(snapshot);
    expect(model).toMatchObject({ paymentBalanceCents: null, localBalanceCents: 53900, state: { label: "Unpaid" } });
    expect(model.summary.settlement).toContainEqual({ label: "Outstanding balance", value: "$539.00", strong: true });
  });

  it("does not use a QuickBooks balance as permission to record a local payment", () => {
    const snapshot = staffSnapshot();
    snapshot.invoice.qbo_invoice_id = "external-invoice";
    expect(commerceWorkflow("get_invoice", snapshot)?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment", blockedBy: "external_balance_owner" });
    expect(toInvoiceViewProps(snapshot).paymentBalanceCents).toBeNull();
  });

  it("keeps payment corrections available after a partly paid local invoice", () => {
    const snapshot = { ...staffSnapshot(), payments: invoiceLocalPartlyPaid.payments, localPaidCents: 30000 };
    expect(commerceWorkflow("get_invoice", snapshot)).toMatchObject({ state: "partially_paid" });
    expect(commerceWorkflow("get_invoice", snapshot)?.actions).toContainEqual({ command: "void_invoice_payment", label: "Correct a recorded payment" });
    expect(toInvoiceViewProps(snapshot)).toMatchObject({ state: { label: "Partially paid" }, paymentBalanceCents: 31500 });
  });

  it.each([
    { written_off_at: "2026-12-01T00:00:00Z" },
    { qbo_invoice_id: "external-invoice" },
    {},
  ])("retains the append-only payment correction after closure or an ownership change: %j", (patch) => {
    const snapshot = {
      ...staffSnapshot(), payments: invoiceLocalPartlyPaid.payments, localPaidCents: 30000,
      invoice: { ...staffSnapshot().invoice, ...patch },
    };
    expect(commerceWorkflow("get_invoice", snapshot)?.actions).toContainEqual({ command: "void_invoice_payment", label: "Correct a recorded payment" });
    const voidedPayments = snapshot.payments.map(payment => ({ ...payment, void: { reason: "Wrong invoice" } }));
    expect(commerceWorkflow("get_invoice", { ...snapshot, payments: voidedPayments })?.actions)
      .not.toContainEqual(expect.objectContaining({ command: "void_invoice_payment" }));
  });

  it.each(["voided", "deleted"] as const)("offers write-off, not collection, after QuickBooks marks an invoice %s", (qbo_remote_state) => {
    const snapshot = staffSnapshot();
    const invoice = { ...snapshot.invoice, qbo_invoice_id: "external-invoice", qbo_remote_state, qbo_balance_cents: 500 };
    const decision = commerceWorkflow("get_invoice", { ...snapshot, invoice });
    expect(decision?.actions).toContainEqual({ command: "write_off_invoice", label: "Write off invoice" });
    expect(decision?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment", blockedBy: qbo_remote_state });
    expect(commerceWorkflow("get_invoice", { ...snapshot, invoice: { ...invoice, written_off_at: "2026-12-01T00:00:00Z" } })?.actions)
      .not.toContainEqual(expect.objectContaining({ command: "write_off_invoice" }));
  });

  it("shows an external credit balance consistently in the workflow and invoice document", () => {
    const snapshot = staffSnapshot();
    const invoice = { ...snapshot.invoice, qbo_invoice_id: "external-invoice", qbo_balance_cents: -500 };
    expect(commerceWorkflow("get_invoice", { ...snapshot, invoice })?.state).toBe("credit_balance");
    expect(toInvoiceViewProps({ ...snapshot, invoice }).state).toEqual({ label: "Credit balance", tone: "ok" });
  });

  it("does not turn a credit closure timestamp into a cash payment date", () => {
    const snapshot = {
      ...staffSnapshot(), localCreditCents: 61500,
      invoice: { ...staffSnapshot().invoice, paid_at: "2026-12-01T00:00:00Z" },
    };
    const model = toInvoiceViewProps(snapshot);
    expect(model.state.label).toBe("Settled");
    expect(model.facts.map(fact => fact.label)).not.toContain("Paid");
    expect(model.summary.settlement).toContainEqual({ label: "Credited in MGR", value: "$615.00" });
  });

  it("does not present a credit memo deleted by reconciliation as an available credit", () => {
    const snapshot = {
      ...creditMemoAls,
      invoice: {
        ...creditMemoAls.invoice, shipment_id: null, qbo_sync_status: "pushed" as const,
        qbo_invoice_id: "external-credit", qbo_remote_state: "deleted" as const,
      },
    };
    expect(commerceWorkflow("get_invoice", snapshot)?.state).toBe("deleted");
    const row = toInvoiceListRow({
      ...snapshot.invoice, qbo_sync_error: null, qbo_balance_cents: null, qbo_cash_collected_cents: 0,
      qbo_accountant_drift: false, written_off_at: null, subtotal_cents: -7600, total_cents: -7600,
      has_pending_qbo_push: false, was_pushed_to_qbo: true, local_paid_cents: 0, local_credit_cents: 0,
    }, ["admin"], true, "UTC");
    expect(row.payment).not.toBe("Credit memo");
    expect(row.accounting).toBe("Deleted in QuickBooks");
    expect(row.paymentBalanceCents).toBeNull();
    expect(toInvoiceViewProps(snapshot)).toMatchObject({
      state: { label: "Deleted in QuickBooks" },
      summary: { note: "Deleted in QuickBooks. This credit is no longer available." },
      paymentBalanceCents: null,
    });
    const invoice = { ...portalInvoiceUnpaid.invoice, kind: "credit_memo" as const, qbo_remote_state: "deleted" as const };
    expect(commerceWorkflow("portal_invoice", { invoice })?.state).toBe("deleted");
    expect(toPortalInvoicesViewProps({ invoices: [{ ...invoice, invoice_lines: [] }] }).rows[0])
      .toMatchObject({ detail: "Deleted", tone: "" });
  });

  it("keeps an excess credit visible even after the original payment marked the invoice paid", () => {
    const snapshot = { ...invoiceLocalCreditBalance, invoice: { ...invoiceLocalCreditBalance.invoice, shipment_id: "shipment", qbo_sync_status: "pending" as const } };
    expect(commerceWorkflow("get_invoice", snapshot)).toMatchObject({ state: "credit_balance" });
    expect(toInvoiceViewProps(snapshot)).toMatchObject({ state: { label: "Credit balance" }, paymentBalanceCents: null });
  });

  it.each(["not_synced", "pending"])("distinguishes historical invoices from eligible credits without a shipment (%s)", (qbo_sync_status) => {
    const snapshot = staffSnapshot();
    const invoice = { ...snapshot.invoice, shipment_id: null, qbo_sync_status };
    const actions = commerceWorkflow("get_invoice", { ...snapshot, invoice })?.actions;
    expect(actions).toContainEqual({ command: "return_shipment", label: "Return or credit", blockedBy: qbo_sync_status === "not_synced" ? "invoice_not_creditable" : "return_details_required" });
    expect(actions).not.toContainEqual(expect.objectContaining({ command: "get_invoice_return_sources" }));
  });

  it("never asks for cash or a return on a written-off invoice", () => {
    const snapshot = staffSnapshot();
    const closed = { ...snapshot, invoice: { ...snapshot.invoice, written_off_at: "2026-12-01T00:00:00Z" } };
    const decision = commerceWorkflow("get_invoice", closed);
    expect(decision?.state).toBe("written_off");
    expect(decision?.actions).toContainEqual({ command: "record_invoice_payment", label: "Record payment", blockedBy: "written_off" });
    expect(decision?.actions).toContainEqual({ command: "return_shipment", label: "Return or credit", blockedBy: "invoice_not_creditable" });
    expect(toInvoiceViewProps(closed).state.label).toBe("Written off");
  });

  it("requires a reply before closing a buyer question and does not select a question from a list", () => {
    expect(commerceWorkflow("list_invoice_questions", [{ answered_at: "2026-12-01" }, { answered_at: null }])).toEqual({
      state: "unanswered", attention: ["buyer_question_unanswered"],
      actions: [{ command: "resolve_invoice_question", label: "Mark answered after replying", blockedBy: "reply_required" }],
      recovery: "Reply to the buyer by phone or email before marking the question answered.",
    });
    expect(commerceWorkflow("list_invoice_questions", [{ answered_at: "2026-12-01" }])).toEqual({ state: "answered" });
  });
});

describe("buyer finance and ordering decisions", () => {
  it("does not ask a buyer to arrange payment for a confirmed no-charge invoice", () => {
    const invoice = { ...portalInvoiceUnpaid.invoice, total_cents: 0, qbo_balance_cents: null, no_payment_due: true };
    expect(commerceWorkflow("portal_invoice", { invoice })).toEqual({
      state: "no_payment_due",
      actions: [{ command: "raise_invoice_question", label: "Question this invoice" }],
    });
    expect(commerceWorkflow("portal_invoices", { rows: [invoice] })).toMatchObject({ state: "no_unpaid_invoices" });
    expect(buyerInvoicePayment(invoice)).toEqual({ state: "no_payment_due", payable: false });
    expect(toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, invoice }))
      .toMatchObject({ status: "No payment due", due: undefined, paid: false, payable: false });
    expect(toPortalInvoicesViewProps({ invoices: [{ ...invoice, invoice_lines: [] }] }).rows[0])
      .toMatchObject({ detail: "No payment due", tone: "ok" });
  });

  it("keeps an unknown external balance unpaid even when the document total is zero", () => {
    const invoice = { ...portalInvoiceUnpaid.invoice, total_cents: 0, qbo_balance_cents: null, no_payment_due: false };
    expect(commerceWorkflow("portal_invoice", { invoice })).toMatchObject({
      state: "unpaid", attention: ["payment_balance_unavailable"],
      recovery: "Contact the brewery to confirm the balance and arrange payment.",
    });
  });

  it("requires review, not payment, after accounting changes", () => {
    const snapshot = { ...portalInvoiceUnpaid, invoice: { ...portalInvoiceUnpaid.invoice, qbo_accountant_drift: true } };
    expect(commerceWorkflow("portal_invoice", snapshot)).toMatchObject({ state: "review", attention: ["accounting_review_required"] });
    expect(toPortalInvoiceViewProps(snapshot)).toMatchObject({ status: "Review", payable: false });
  });

  it("does not claim a buyer owes an invoice with an excess credit", () => {
    const invoice = { ...portalInvoiceUnpaid.invoice, qbo_balance_cents: -500 };
    expect(commerceWorkflow("portal_invoice", { invoice })?.state).toBe("credit_balance");
    expect(toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, invoice })).toMatchObject({ status: "Credit balance", payable: false });
    expect(toPortalInvoicesViewProps({ invoices: [{ ...invoice, invoice_lines: [] }] }).rows[0]).toMatchObject({ detail: "Credit balance", tone: "ok" });
  });

  it.each([
    { qbo_balance_cents: null, expected: "unpaid" },
    { qbo_balance_cents: 0, expected: "settled" },
  ])("does not infer online payment availability from $qbo_balance_cents", ({ qbo_balance_cents, expected }) => {
    const invoice = { ...portalInvoiceUnpaid.invoice, qbo_remote_state: "live" as const, qbo_balance_cents };
    expect(commerceWorkflow("portal_invoice", { invoice })?.state).toBe(expected);
    expect(buyerInvoicePayment(invoice).payable).toBe(false);
    expect(toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, invoice }).payable).toBe(false);
  });

  it.each([
    { qbo_balance_cents: 0, expected: "settled", label: "Settled" },
    { qbo_balance_cents: -500, expected: "credit_balance", label: "Credit balance" },
  ])("does not claim a reconciled balance of $qbo_balance_cents is still owed after an accounting edit", ({ qbo_balance_cents, expected, label }) => {
    const invoice = { ...portalInvoiceUnpaid.invoice, qbo_remote_state: "live" as const, qbo_accountant_drift: true, qbo_balance_cents };
    expect(commerceWorkflow("portal_invoice", { invoice })?.state).toBe(expected);
    expect(toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, invoice })).toMatchObject({ status: label, payable: false });
    expect(toPortalInvoicesViewProps({ invoices: [{ ...invoice, invoice_lines: [] }] }).rows[0].tone).not.toBe("w");
  });

  it("still allows a question on a credit memo", () => {
    const invoice = { ...portalInvoiceUnpaid.invoice, kind: "credit_memo" as const };
    expect(commerceWorkflow("portal_invoice", { invoice })).toMatchObject({ state: "credit_memo", actions: [{ command: "raise_invoice_question", label: "Question this invoice" }] });
    expect(buyerInvoicePayment(invoice).payable).toBe(false);
  });

  it("offers Reorder on an unshipped order's own page and not on its Order history row (#2532)", () => {
    const orders = ["draft", "submitted", "confirmed", "picked", "shipped", "cancelled"].map((status, index) => ({ id: String(index), order_no: index, status, requested_ship_date: null, order_lines: [] }));
    const model = toPortalOrdersViewProps({ breweryName: "Demo Brewing", orders });
    expect(model.rows.map(row => row.verb)).toEqual(["Continue / edit", undefined, undefined, undefined, "Reorder", undefined]);
    expect(orders.map(order => toPortalOrderViewProps({ ...portalOrderShipped, order: { ...portalOrderShipped.order, status: order.status } }).reorder)).toEqual([false, true, true, true, true, false]);
    expect(commerceWorkflow("portal_order", { order: orders[0] })?.actions).toContainEqual({ command: "portal_quote_order", label: "Review order", blockedBy: "current_offers_and_delivery_required" });
    for (const order of orders.slice(1, 5)) {
      expect(commerceWorkflow("portal_order", { order })).toMatchObject({ state: order.status, actions: [{ command: "portal_catalog", label: "Reorder from current offers" }], recovery: expect.stringContaining("this order stays unchanged") });
    }
    expect(commerceWorkflow("portal_order", { order: orders[1] })?.recovery).toContain("Contact the brewery if this placed order needs a change.");
    expect(commerceWorkflow("portal_order", { order: orders[4] })?.recovery).not.toContain("Contact the brewery");
    expect(commerceWorkflow("portal_order", { order: orders[5] })).toEqual({ state: "cancelled" });
  });

  it("explains missing ordering setup on the buyer account without guessing a cart", () => {
    const account = { customer: { id: "customer", name: "Demo Buyer" }, shipTos: [], fulfillmentSource: null, membership: { userId: "buyer" }, deposits: [] };
    expect(commerceWorkflow("get_portal_account", account)).toMatchObject({ state: "ordering_setup_required", actions: expect.arrayContaining([{ command: "portal_quote_order", label: "Review order", blockedBy: "fulfillment_source_missing" }]) });
    expect(toPortalAccountViewProps(account).info).toContain("Contact the brewery");
    const ready = { ...account, shipTos: [{ id: "ship-to", label: "Bar", country: "US", city: null, state: null }], fulfillmentSource: { id: "warehouse", name: "Warehouse" } };
    expect(commerceWorkflow("get_portal_account", ready)).toMatchObject({ state: "ready", actions: expect.arrayContaining([{ command: "portal_quote_order", label: "Review order", blockedBy: "cart_review_required" }]) });
  });

  it("does not block a valid quote just because tax will be calculated on the invoice", () => {
    expect(buyerQuoteWorkflow({ taxStatus: "pending" })).toMatchObject({ state: "tax_pending", actions: [{ command: "portal_submit_quote", label: "Place order" }] });
    expect(buyerQuoteWorkflow({ taxStatus: "calculated", taxCents: 35, totalCents: 614 })).toMatchObject({ state: "tax_calculated" });
    // A calculated status without amounts shows "Tax pending", so the decision says so too.
    expect(buyerQuoteWorkflow({ taxStatus: "calculated" })).toMatchObject({ state: "tax_pending", attention: ["tax_pending"] });
  });

  it("aggregates finance/history lists without choosing an invoice or draft", () => {
    expect(commerceWorkflow("portal_orders", { rows: [{ status: "shipped" }, { status: "draft" }] })).toMatchObject({ state: "drafts_available" });
    expect(commerceWorkflow("portal_invoices", { rows: [{ ...portalInvoiceUnpaid.invoice, qbo_accountant_drift: true }] })).toMatchObject({ state: "review_required" });
    const snapshot = staffSnapshot();
    const invoice = { ...snapshot.invoice, total_cents: 61500, has_pending_qbo_push: false, was_pushed_to_qbo: false, local_paid_cents: 0, local_credit_cents: 0 };
    expect(commerceWorkflow("list_invoices", { rows: [invoice] })?.state).toBe("outstanding_invoices");
    expect(commerceWorkflow("portal_invoices", { rows: [] })).toEqual({ state: "empty" });
    expect(commerceWorkflow("portal_catalog", [{ skuId: "sku" }])).toMatchObject({ state: "offers_available", actions: expect.arrayContaining([{ command: "portal_quote_order", label: "Review order", blockedBy: "cart_review_required" }]) });
    expect(commerceWorkflow("portal_catalog", [])?.state).toBe("no_offers");
  });
});

describe("filtered and paged commerce histories", () => {
  it.each(["list_invoices", "portal_invoices", "portal_orders"])("does not call an out-of-range %s page an empty account", name => {
    expect(commerceWorkflow(name, { rows: [], total: 12, nextCursor: null })).toMatchObject({
      state: "empty_page", recovery: expect.stringContaining("same filters"),
    });
    expect(commerceWorkflow(name, { rows: [], total: 0, nextCursor: null })).toEqual({ state: "empty" });
  });

  it("keeps unknown balances and accounting changes visible without declaring them collected", () => {
    const snapshot = staffSnapshot();
    const invoice = {
      ...snapshot.invoice, total_cents: 61500, qbo_invoice_id: "external-invoice",
      qbo_balance_cents: null, qbo_accountant_drift: true, has_pending_qbo_push: false,
      was_pushed_to_qbo: true, local_paid_cents: 0, local_credit_cents: 0,
    };
    expect(commerceWorkflow("list_invoices", { rows: [invoice], nextCursor: "next" })).toMatchObject({
      state: "no_known_outstanding_balance",
      attention: ["accounting_review_required", "payment_balance_unavailable"],
      recovery: expect.stringContaining("returned records"),
    });
  });

  it("still asks staff to review an accounting edit after the invoice is paid", () => {
    const snapshot = staffSnapshot();
    const invoice = {
      ...snapshot.invoice, paid_at: "2026-12-01T00:00:00Z", qbo_invoice_id: "external-invoice",
      qbo_balance_cents: 0, qbo_accountant_drift: true,
    };
    expect(commerceWorkflow("get_invoice", { ...snapshot, invoice })).toMatchObject({
      state: "paid", attention: ["accounting_review_required"],
    });
    expect(commerceWorkflow("list_invoices", { rows: [{
      ...invoice, total_cents: 61500, has_pending_qbo_push: false, was_pushed_to_qbo: true,
      local_paid_cents: 0, local_credit_cents: 0,
    }] })).toMatchObject({ attention: ["accounting_review_required"] });
  });

  it("scopes a fully settled returned page without claiming all invoices are settled", () => {
    const invoice = { ...portalInvoiceUnpaid.invoice, qbo_remote_state: "live" as const, qbo_balance_cents: 0 };
    expect(commerceWorkflow("portal_invoices", { rows: [invoice], nextCursor: "next" })).toMatchObject({
      state: "no_unpaid_invoices", recovery: expect.stringContaining("returned records"),
    });
  });

  it("renders an empty later page without claiming the account has no invoices or orders", () => {
    const pagination = { currentPage: 3 };
    const staff = renderToStaticMarkup(createElement(InvoicesView, { rows: [], status: "unpaid", customer: { name: "Buyer" }, pagination }));
    expect(staff).toContain("No invoices on this page");
    expect(staff).not.toContain("No unpaid invoices for Buyer");
    const invoices = renderToStaticMarkup(createElement(PortalInvoicesView, { model: toPortalInvoicesViewProps({ invoices: [] }), pagination }));
    expect(invoices).toContain("No invoices on this page");
    expect(invoices).not.toContain("No invoices yet");
    const orders = renderToStaticMarkup(createElement(PortalOrdersView, { model: toPortalOrdersViewProps({ breweryName: "Demo Brewing", orders: [] }), pagination }));
    expect(orders).toContain("No orders on this page");
    expect(orders).not.toContain("No orders yet");
  });
});

describe("release decisions", () => {
  it("trusts the database's open flag rather than deriving it from dates or quantity", () => {
    expect(commerceWorkflow("list_releases", [{ ...release, remaining: 0 }])).toEqual({ state: "open_releases" });
    expect(releaseDetail({ ...release, open: false })).toMatch(/^Ordering closed ·/);
    expect(commerceWorkflow("list_release_batches", [{}])).toMatchObject({ state: "planned_release_sources", actions: [{ command: "release_sku", label: "Release for ordering", blockedBy: "release_details_required" }] });
  });

  it("distinguishes cancelled and withdrawn releases without offering a first-row mutation", () => {
    expect(commerceWorkflow("list_releases", [{ ...release, open: false, cancelled: true }])).toEqual({ state: "closed_releases", attention: ["source_batch_cancelled"] });
    expect(releaseDetail({ ...release, open: false, cancelled: true })).toMatch(/^Batch cancelled ·/);
    expect(releaseDetail({ ...release, open: false, withdrawn_at: "2026-12-01" })).toMatch(/^Withdrawn ·/);
  });

  it("leaves unrelated queries and absent results alone", () => {
    expect(commerceWorkflow("unrelated", {})).toBeUndefined();
    expect(commerceWorkflow("portal_invoice", null)).toBeUndefined();
  });
});

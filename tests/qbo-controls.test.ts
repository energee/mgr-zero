import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toInvoiceListRow } from "@/lib/mgr/invoices-view";
import { QboMappingView } from "@/components/mgr/views/qbo-mapping";
import { QboInvoiceActions } from "@/app/(app)/settings/accounting/qbo-controls";
import type { QboPushResult } from "@/lib/mgr/qbo-ui";

const harness = vi.hoisted(() => ({ values: [] as unknown[], setState: vi.fn(), run: vi.fn(), warning: vi.fn(), error: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: harness.refresh }) }));
vi.mock("sonner", () => ({ toast: { warning: harness.warning, error: harness.error } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({ run: harness.run, busy: false, error: null, setError: vi.fn() }),
  useCommandForm: () => ({ open: false, setOpen: vi.fn(), submit: vi.fn(), submitting: false, error: null }),
}));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useId: () => "qbo-mapping",
  useState: (initial: unknown) => [harness.values.length ? harness.values.shift() : typeof initial === "function" ? initial() : initial, harness.setState],
}));
beforeEach(() => {
  harness.values = [];
  harness.setState.mockClear();
  harness.run.mockReset();
  harness.warning.mockClear();
  harness.error.mockClear();
  harness.refresh.mockClear();
});

describe("QuickBooks control boundaries", () => {
  it.each(["invoice", "credit_memo"] as const)("shows a durable %s push warning at the command-result boundary", async kind => {
    const result: QboPushResult = { pushId: "saved-push", status: "pushed", remoteId: "remote",
      taxWarning: "Review this saved tax result in QuickBooks." };
    harness.run.mockImplementation(async (_command, _input, onSuccess) => { onSuccess(result); return true; });
    const controls = QboInvoiceActions({ invoiceId: "invoice", invoiceLabel: "1042", kind, actions: ["retry"], owedCents: null });
    controls.props.push.onConfirm("retry");
    expect(harness.run).toHaveBeenCalledWith("push_invoice_to_qbo",
      { invoiceId: "invoice", newAttemptReason: undefined, salesTax: undefined }, expect.any(Function), { target: "invoice" });
    expect(harness.warning).toHaveBeenCalledExactlyOnceWith(result.taxWarning, { duration: Infinity, closeButton: true });
    await vi.waitFor(() => expect(harness.setState).toHaveBeenCalledWith(null));
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it("does not show a review warning for a successful result without one", async () => {
    harness.run.mockImplementation(async (_command, _input, onSuccess) => {
      onSuccess({ status: "pushed", remoteId: "remote" } satisfies QboPushResult);
      return true;
    });
    const controls = QboInvoiceActions({ invoiceId: "invoice", invoiceLabel: "1042", kind: "invoice", actions: ["retry"], owedCents: null });
    controls.props.push.onConfirm("retry");
    await vi.waitFor(() => expect(harness.setState).toHaveBeenCalledWith(null));
    expect(harness.warning).not.toHaveBeenCalled();
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it("starts over the invoice's own waiting push", async () => {
    harness.run.mockResolvedValue(true);
    const controls = QboInvoiceActions({ invoiceId: "invoice", invoiceLabel: "1042", kind: "invoice", actions: ["retry", "start_over"], owedCents: null });
    await expect(controls.props.startOver.onConfirm()).resolves.toBe(true);
    expect(harness.run).toHaveBeenCalledExactlyOnceWith("start_over_invoice_push", { invoiceId: "invoice" }, undefined, expect.objectContaining({ target: "invoice" }));
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it("refreshes the page when a start-over is refused, and keeps the reason on screen", async () => {
    harness.run.mockImplementation(async (_command, _input, _onSuccess, options) => {
      options.onFailure?.({ kind: "definitive", message: "MGR may already have sent this push to QuickBooks" });
      return false;
    });
    const controls = QboInvoiceActions({ invoiceId: "invoice", invoiceLabel: "1042", kind: "invoice", actions: ["retry", "start_over"], owedCents: null });
    await expect(controls.props.startOver.onConfirm()).resolves.toBe(false);
    expect(harness.refresh).toHaveBeenCalledOnce();
    // The refresh can take Start over off the page, and its dialog with it.
    expect(harness.error).toHaveBeenCalledExactlyOnceWith("MGR may already have sent this push to QuickBooks");
  });

  it("tells Write off what is still owed", () => {
    const controls = QboInvoiceActions({ invoiceId: "invoice", invoiceLabel: "INV-0005", kind: "invoice", actions: ["write_off"], owedCents: 38900 });
    expect(controls.props.writeOff.owedCents).toBe(38900);
  });

  it("requires a separate company-wide confirmation before saving Beer Sales", () => {
    const save = vi.fn();
    const props = {
      kind: "beer_sales" as const, company: "Actual company · Company ID 9341", currentId: "19", value: "20", onSubmit: save,
      picker: { options: [{ id: "20", name: "Approved Beer Sales" }], loading: false, error: null },
    };
    const review = QboMappingView(props);
    review.props.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent);
    expect(save).not.toHaveBeenCalled();
    expect(harness.setState).toHaveBeenCalledWith(true);
    harness.values = ["", true];
    const confirmation = QboMappingView(props);
    const html = renderToStaticMarkup(confirmation);
    expect(html).toContain("Approved Beer Sales · ID 20 as Beer Sales for Actual company · Company ID 9341");
    expect(html).toContain("This affects every invoice and credit not yet sent to QuickBooks. Exact retries are unchanged.");
    expect(html).toContain("Confirm Beer Sales mapping");
    confirmation.props.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent);
    expect(save).toHaveBeenCalledOnce();
  });

  it.each([
    { options: [], loading: true, error: null },
    { options: [], loading: false, error: "QuickBooks unavailable" },
    { options: [{ id: "different", name: "Other item" }], loading: false, error: null },
  ])("never submits an unverified Beer Sales selection: %j", picker => {
    const save = vi.fn();
    harness.values = ["", true];
    const form = QboMappingView({ kind: "beer_sales", company: "Actual company", currentId: "19", value: "20", picker, onSubmit: save });
    form.props.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps accounting review separate from payment and current totals", () => {
    const row = toInvoiceListRow({
      id: "inv", invoice_no: 1042, kind: "invoice", due_on: "2026-09-12", paid_at: null,
      qbo_sync_status: "pushed", qbo_sync_error: null, qbo_remote_state: "live",
      qbo_balance_cents: 98000, qbo_cash_collected_cents: 0, qbo_accountant_drift: true,
      written_off_at: null, subtotal_cents: 98000, total_cents: 99000, has_pending_qbo_push: false, has_qbo_credit_push: false,
      qbo_invoice_id: "qbo-1042", local_paid_cents: 0, local_credit_cents: 0, was_pushed_to_qbo: false,
      customers: { name: "Ridgeline" }, quickbooks_link: { href: "https://app.qbo.intuit.com/app/invoice?txnId=7&companyId=9341", reason: null },
    }, ["admin"], true, "America/New_York");
    expect(row.accounting).toMatch(/review/i);
    expect(row.payment).toBe("Unpaid");
    expect(row.localSubtotal?.cents).toBe(98000);
    expect(row.total.cents).toBe(99000);
    expect(row.quickbooksHref).toContain("txnId=7");
  });
});

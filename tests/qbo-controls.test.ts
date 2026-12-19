import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toInvoiceListRow } from "@/lib/mgr/invoices-view";
import { QboMappingView } from "@/components/mgr/views/qbo-mapping";

const harness = vi.hoisted(() => ({ values: [] as unknown[], setState: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useId: () => "qbo-mapping",
  useState: (initial: unknown) => [harness.values.length ? harness.values.shift() : typeof initial === "function" ? initial() : initial, harness.setState],
}));
beforeEach(() => { harness.values = []; harness.setState.mockClear(); });

describe("QuickBooks control boundaries", () => {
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
    expect(html).toContain("not already-pushed documents or exact retries");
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

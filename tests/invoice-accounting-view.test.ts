// Shared invoice accounting controls: allowed actions, confirmation consent, and write-off feedback.
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ConfirmDeleteControl } from "@/components/mgr/views/confirm-delete";
import { InvoiceAccountingActionsView, PushInvoiceView, WriteOffInvoiceView } from "@/components/mgr/views/invoice-accounting";
import { qboInvoicePresentation, type QboInvoiceAction, type QboRemoteCreateAction } from "@/lib/mgr/qbo-ui";

// The real control shows its text only once open, in a portal that static markup leaves out.
vi.mock("@/components/mgr/views/confirm-delete", () => ({
  ConfirmDeleteControl: ({ title, name, warning }: ComponentProps<typeof ConfirmDeleteControl>) => createElement("section", { "aria-label": title }, name, " ", warning),
}));

const htmlOf = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

describe("Invoice accounting actions", () => {
  it.each([
    [["fix_mapping", "corrected_push"], ["Fix mapping", "Push corrected invoice"]],
    [["push"], ["Push to QuickBooks"]],
    [["retry"], ["Retry exact push"]],
    [["repush", "write_off"], ["Re-push deleted invoice", "Write off"]],
  ] satisfies [QboInvoiceAction[], string[]][])("offers only authorized actions %j", (actions: QboInvoiceAction[], labels: string[]) => {
    const html = htmlOf(createElement(InvoiceAccountingActionsView, { invoiceLabel: "INV-42", actions, mappingHref: "/invoices/42/mapping" }));
    for (const label of labels) expect(html).toContain(`>${label}<`);
    expect(html.match(/<button\b/g)?.length ?? 0).toBe(labels.length - (actions.includes("fix_mapping") ? 1 : 0));
    if (actions.includes("fix_mapping")) expect(html).toContain('href="/invoices/42/mapping"');
    expect(html).not.toContain("Confirm push");
    expect(html).not.toContain("Confirm write-off");
  });

  it("names credit memo recovery actions as credit memos", () => {
    const html = htmlOf(createElement(InvoiceAccountingActionsView, { invoiceLabel: "CM-42", kind: "credit_memo", actions: ["corrected_push", "repush"] }));
    expect(html).toContain("Push corrected credit memo");
    expect(html).toContain("Re-push deleted credit memo");
    expect(html).not.toContain("deleted invoice");
  });

  it("warns before starting over a credit memo that its sale can keep it from being sent again", () => {
    const dialog = (kind: "invoice" | "credit_memo") => htmlOf(createElement(InvoiceAccountingActionsView, { invoiceLabel: "42", kind, actions: ["start_over"] }));
    const warning = "Check its sale first: a credit memo cannot be sent again while its sale is written off, voided or deleted, or has a payment recorded in MGR.";
    expect(dialog("credit_memo")).toContain(warning);
    expect(dialog("invoice")).not.toContain(warning);
    for (const kind of ["invoice", "credit_memo"] as const) expect(dialog(kind)).toContain("This cannot be undone.");
  });

  it("offers no accounting writes for read-only roles", () => {
    const { actions } = qboInvoicePresentation({ kind: "invoice", roles: ["warehouse"], connected: true, syncStatus: "pending", localPaidCents: 0 });
    expect(htmlOf(createElement(InvoiceAccountingActionsView, { invoiceLabel: "INV-42", actions }))).not.toMatch(/<button|<a\b/);
  });

  it.each([
    ["push", "frozen document details", "Confirm push"],
    ["retry", "exact saved request", "Confirm exact retry"],
    ["corrected_push", "Fix what caused the last push to fail, and check the mapping and sales tax, before sending.", "Confirm corrected push"],
    ["repush", "prior QuickBooks document was deleted", "Confirm re-push"],
  ] satisfies [QboRemoteCreateAction, string, string][])("explains and confirms %s without sending when opened", (action, detail, label) => {
    const confirm = vi.fn();
    const view = PushInvoiceView({ action, invoiceLabel: "INV-42", onConfirm: confirm });
    const html = htmlOf(view);
    expect(html).toContain("INV-42");
    expect(html).toContain(detail);
    expect(html).toContain(`>${label}<`);
    expect(confirm).not.toHaveBeenCalled();
    view.props.children[2].props.children.props.onClick();
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("blocks an unreviewed tax choice but never asks an exempt customer to choose a rate", () => {
    const tax = { loading: false, code: "", onChange: vi.fn() };
    const props = { action: "push" as const, invoiceLabel: "INV-42" };
    const preview = { message: "Choose sales tax.", rates: { realmId: "books", customerRef: "42",
      options: [{ value: "1", label: "County" }, { value: "automatic", label: "Automatic calculation" }] } };
    const render = (field: NonNullable<Parameters<typeof PushInvoiceView>[0]["tax"]>) =>
      htmlOf(createElement(PushInvoiceView, { ...props, tax: field }));
    expect(render({ ...tax, preview: null, loading: true })).toMatch(/disabled=""[^>]*>Confirm push/);
    expect(render({ ...tax, preview })).toMatch(/disabled=""[^>]*>Confirm push/);
    const selected = render({ ...tax, preview, code: "1" });
    expect(selected).toContain("County");
    expect(selected).not.toMatch(/disabled=""[^>]*>Confirm push/);
    const exempt = render({ ...tax, preview: { message: "Tax-exempt in QuickBooks." } });
    expect(exempt).toContain("Tax-exempt in QuickBooks.");
    expect(exempt).not.toMatch(/combobox|disabled=""/);
  });

  it("keeps failed push feedback visible and disables confirmation while sending", () => {
    const html = htmlOf(createElement(PushInvoiceView, { action: "retry", invoiceLabel: "INV-42", busy: true, error: "QuickBooks refused this request" }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("QuickBooks refused this request");
    expect(html).toContain("disabled");
    expect(html).toContain("Sending…");
  });
});

describe("Write off invoice", () => {
  it.each(["", "   "])("requires a nonblank reason %j", reason => {
    const html = htmlOf(createElement(WriteOffInvoiceView, { invoiceLabel: "INV-0005", owedCents: 38900, reason }));
    expect(html).toContain('maxLength="500"');
    expect(html).toContain("required");
    expect(html).toContain("disabled");
    expect(html).toContain("Still needed: a reason");
  });

  it.each([
    [38900, "Writes off the $389.00 still owed on INV-0005 in MGR only. This cannot be undone. It does not change QuickBooks, record cash or create a credit."],
    // Voided or deleted in QuickBooks: MGR knows of no balance, so it names none.
    [null, "Writes off INV-0005 in MGR only. This cannot be undone. It does not change QuickBooks, record cash or create a credit."],
  ])("names the invoice, what is still owed (%s) and that it is final", (owedCents, sentence) => {
    expect(htmlOf(createElement(WriteOffInvoiceView, { invoiceLabel: "INV-0005", owedCents }))).toContain(sentence);
  });

  it("retains the entered reason beside the server error", () => {
    const html = htmlOf(createElement(WriteOffInvoiceView, { invoiceLabel: "INV-0005", owedCents: 38900, reason: "Customer closed", error: "Invoice changed; review it again" }));
    expect(html).toContain('value="Customer closed"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Invoice changed; review it again");
    expect(html).not.toContain('disabled=""');
  });

  it("freezes the reason and confirm action while saving", () => {
    const html = htmlOf(createElement(WriteOffInvoiceView, { invoiceLabel: "INV-0005", owedCents: 38900, reason: "Customer closed", busy: true }));
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain("Writing off…");
  });
});

// tests/portal-invoices-view.test.ts — Portal invoice views share adapters
// with portal_invoices / portal_invoice. Views own no sample data. Tests
// paint the views.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { E } from "../components/mgr/e";
import { PortalInvoiceView } from "../components/mgr/views/portal-invoice";
import { PortalInvoicesView } from "../components/mgr/views/portal-invoices";
import { QuestionInvoiceView } from "../components/mgr/views/question-invoice";
import { portalInvoicePaid, portalInvoiceUnpaid, portalInvoicesRidgeline } from "./fixtures/portal-invoices";
import { toPortalInvoiceViewProps, type PortalInvoiceSnapshot } from "../lib/mgr/portal-invoice-view";
import { toPortalInvoicesViewProps } from "../lib/mgr/portal-invoices-view";
import { toQuestionInvoiceViewProps } from "../lib/mgr/question-invoice-view";

const htmlOf = (node: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(createElement("div", null, node));

it("question shares required input, errors, busy and sent states", () => {
  const model = { label: "INV-42", breweryName: "Actual brewery" };
  const pending = htmlOf(createElement(QuestionInvoiceView, { model, body: "Question", onBody: () => {}, sending: true, messages: "Request failed" }));
  expect(pending).toContain('maxLength="2000"');
  expect(pending).toContain("required");
  expect(pending).toContain("Request failed");
  expect(pending).toContain("Sending…");
  expect(pending).toContain("disabled");
  const sent = htmlOf(createElement(QuestionInvoiceView, { model, sent: true }));
  expect(sent).toContain("Sent to the brewery");
  expect(sent).toContain(">Close<");
  expect(sent).not.toContain("textarea");
  expect(htmlOf(createElement(QuestionInvoiceView, { model, sent: true, footer: null }))).not.toContain(">Close<");
});

it("question counts characters against the 2,000 limit so a long paste is not cut silently (#493)", () => {
  const model = { label: "INV-42", breweryName: "Actual brewery" };
  expect(htmlOf(createElement(QuestionInvoiceView, { model, body: "Question", onBody: () => {} }))).toContain("8 of 2,000 characters");
  expect(htmlOf(createElement(QuestionInvoiceView, { model, body: "x".repeat(2000), onBody: () => {} }))).toContain("2,000 of 2,000 characters · longer text is cut off");
});

describe("Invoice history view", () => {
  it("maps portal_invoices rows, summing invoice_lines", () => {
    const model = toPortalInvoicesViewProps(portalInvoicesRidgeline);
    expect(model.empty).toBeUndefined();
    expect(model.rows).toHaveLength(2);
    expect(model.rows[0]).toMatchObject({
      title: "INV-1042",
      // The status word stays beside the date: the guide promises the word, not only a colour.
      detail: "unpaid · due Oct 3, 2026",
      total: "$948.00",
      unpaid: true,
      tone: "w",
      href: "/portal/invoices/00000000-0000-4000-8000-000000001042",
    });
    expect(model.rows[1]).toMatchObject({
      title: "INV-1037",
      detail: "paid",
      total: "$980.00",
      unpaid: false,
      tone: "ok",
    });
  });

  it("names an empty list without inventing rows", () => {
    const model = toPortalInvoicesViewProps({ invoices: [] });
    expect(model.empty?.title).toBe("No invoices yet");
    expect(model.rows).toEqual([]);
  });

  it("treats a credit memo as neutral money, not Pay or paid", () => {
    const model = toPortalInvoicesViewProps({
      invoices: [{
        id: "cm-12",
        invoice_no: 12,
        kind: "credit_memo",
        due_on: null,
        paid_at: null,
        invoice_lines: [{ amount_cents: -10600 }],
      }],
    });
    expect(model.rows[0]).toMatchObject({
      title: "CM-0012",
      detail: "credit",
      total: "−$106.00",
      unpaid: false,
      tone: "",
    });
  });

  it("calls a zero-balance invoice without cash evidence settled instead of unpaid", () => {
    const invoice = {
      id: "credit-settled",
      invoice_no: 43,
      kind: "invoice" as const,
      issued_on: "2026-09-09",
      due_on: "2026-10-09",
      paid_at: null,
      qbo_remote_state: "live" as const,
      qbo_balance_cents: 0,
      qbo_total_cents: 10000,
      invoice_lines: [{ amount_cents: 10000 }],
    };
    expect(toPortalInvoicesViewProps({ invoices: [invoice] }).rows[0])
      .toMatchObject({ detail: "settled", unpaid: false, tone: "ok" });
    expect(toPortalInvoiceViewProps({
      invoice: { ...invoice, total_cents: 10000 },
      lines: [],
      brewery: { name: "Demo Brewing", customer_phone: null },
    })).toMatchObject({ status: "Settled", due: undefined, paid: false, payable: false });
  });

  it("the inventory drawing still offers Pay on the unpaid row", () => {
    const html = htmlOf(createElement(PortalInvoicesView, { model: toPortalInvoicesViewProps(portalInvoicesRidgeline) }));
    expect(html).toMatch(/Invoices/);
    expect(html).toMatch(/INV-1042/);
    expect(html).toMatch(/due Oct 3, 2026 · \$948\.00/);
    expect(html).toMatch(/>Pay</);
    expect(html).toMatch(/INV-1037/);
    expect(html).toMatch(/>paid<\/p>/);
    expect(html).not.toMatch(/paid Aug/);
    expect(html).toMatch(/\$980\.00/);
    expect(html).not.toMatch(/href="\/portal\/invoices/);
    expect(html).not.toMatch(/→/);
  });

  it("linkRows turns the unpaid total into the invoice link", () => {
    const html = htmlOf(createElement(PortalInvoicesView, {
      model: toPortalInvoicesViewProps(portalInvoicesRidgeline),
      linkRows: true,
    }));
    expect(html).toMatch(/href="\/portal\/invoices\/00000000-0000-4000-8000-000000001042"/);
    expect(html).toMatch(/>\$948\.00</);
    expect(html).not.toMatch(/>Pay</);
    expect(html).toMatch(/due Oct 3, 2026/);
    expect(html).not.toMatch(/due Oct 3, 2026 · \$948\.00/);
  });

  it("linkRows opens every invoice from its row, as Order history opens orders", () => {
    const html = htmlOf(createElement(PortalInvoicesView, {
      model: toPortalInvoicesViewProps(portalInvoicesRidgeline),
      linkRows: true,
    }));
    // The unpaid row's number is a link too, beside its total.
    expect(html).toMatch(new RegExp(`<a[^>]*href="/portal/invoices/${portalInvoiceUnpaid.invoice.id}"[^>]*>INV-1042</a>`));
    // A paid row is one link to its invoice, still showing its total.
    expect(html).toMatch(new RegExp(`<a[^>]*href="/portal/invoices/${portalInvoicePaid.invoice.id}"[^>]*>[\\s\\S]*INV-1037[\\s\\S]*\\$980\\.00[\\s\\S]*?</a>`));
  });
});

describe("Portal invoice view", () => {
  const states: {
    status: string;
    tone: "" | "ok" | "w";
    invoice: Partial<PortalInvoiceSnapshot["invoice"]>;
  }[] = [
    { status: "Paid", tone: "ok", invoice: { paid_at: "2026-09-10T12:00:00Z", qbo_balance_cents: 0 } },
    { status: "Settled", tone: "ok", invoice: { qbo_remote_state: "live", qbo_balance_cents: 0 } },
    { status: "No payment due", tone: "ok", invoice: { no_payment_due: true, total_cents: 0, qbo_balance_cents: null } },
    { status: "Unpaid", tone: "w", invoice: { qbo_balance_cents: 94800 } },
    { status: "Review", tone: "w", invoice: { qbo_accountant_drift: true, qbo_balance_cents: 94800 } },
    { status: "Voided", tone: "", invoice: { qbo_remote_state: "voided", paid_at: "2026-09-10T12:00:00Z", qbo_balance_cents: 0 } },
    { status: "Deleted", tone: "", invoice: { qbo_remote_state: "deleted", paid_at: "2026-09-10T12:00:00Z", qbo_balance_cents: 0 } },
    { status: "Written off", tone: "", invoice: { written_off_at: "2026-09-10T12:00:00Z", paid_at: "2026-09-09T12:00:00Z", qbo_balance_cents: 0 } },
    { status: "Credit", tone: "", invoice: { kind: "credit_memo" } },
  ];

  it.each(states)("maps $status to its financial status, payability and list tone", ({ status, tone, invoice }) => {
    const snapshot = { ...portalInvoiceUnpaid, invoice: { ...portalInvoiceUnpaid.invoice, ...invoice } };
    const model = toPortalInvoiceViewProps(snapshot);
    expect(model).toMatchObject({ status, payable: status === "Unpaid" });
    const list = toPortalInvoicesViewProps({
      invoices: [{ ...snapshot.invoice, invoice_lines: snapshot.lines }],
    });
    expect(list.rows[0].tone).toBe(tone);
  });

  it("gives an invoice edited in QuickBooks the same Review state in the list as on its page", () => {
    const invoice = { ...portalInvoiceUnpaid.invoice, qbo_accountant_drift: true, qbo_balance_cents: 94800 };
    const row = toPortalInvoicesViewProps({ invoices: [{ ...invoice, invoice_lines: portalInvoiceUnpaid.lines }] }).rows[0];
    expect(row).toMatchObject({ detail: "review", unpaid: true, tone: "w" });
  });

  it.each([undefined, "/invoices"])("uses warning tokens on status badges without losing words or links (%s)", (href) => {
    const warning = htmlOf(E.status("Needs review", "w", href));
    expect(warning).toContain("bg-warning");
    expect(warning).toContain("text-warning-foreground");
    expect(warning).toContain(">Needs review<");
    if (href) expect(warning).toContain(`href="${href}"`);
    expect(htmlOf(E.status("Paid", "ok"))).not.toContain("bg-warning");
    expect(htmlOf(E.status("Credit"))).not.toContain("bg-warning");
  });

  it("maps portal_invoice onto number, total, due, lines, and brewery phone", () => {
    const model = toPortalInvoiceViewProps(portalInvoiceUnpaid);
    expect(model.title).toBe("INV-1042");
    expect(model.backHref).toBeUndefined();
    expect(model.total).toBe("$948.00");
    expect(model.due).toBe("Oct 3, 2026");
    expect(model.issued).toBe("Sep 3, 2026");
    expect(model.paid).toBe(false);
    expect(model.breweryName).toBe("Demo Brewing");
    expect(model.breweryPhone).toBe("(610) 555-0142");
    expect(model.lines.map((l) => [l.item, l.qty, l.amount])).toEqual([
      ["Hazy IPA · ½ bbl", "4", "$600.00"],
      ["Pils · 16 oz case", "6", "$228.00"],
      ["Keg deposit · NON", "4", "$120.00"],
    ]);
  });

  it("shows the remaining balance separately from a partially paid invoice total", () => {
    const model = toPortalInvoiceViewProps({
      ...portalInvoiceUnpaid,
      invoice: { ...portalInvoiceUnpaid.invoice, qbo_balance_cents: 20000 },
    });
    expect(model.balanceDue).toBe("$200.00");
    expect(model.total).toBe("$948.00");
    const html = htmlOf(createElement(PortalInvoiceView, { model, variant: "unavailable" }));
    expect(html).toMatch(/Balance due[\s\S]*\$200\.00/);
    expect(html).toMatch(/Invoice total[\s\S]*\$948\.00/);
    expect(html.indexOf("$200.00")).toBeLessThan(html.indexOf("Ask about this invoice"));
  });

  it("does not invent an outstanding balance when none is supplied", () => {
    const model = toPortalInvoiceViewProps({
      ...portalInvoiceUnpaid,
      invoice: { ...portalInvoiceUnpaid.invoice, qbo_balance_cents: null },
    });
    expect(model.balanceDue).toBeUndefined();
    expect(htmlOf(createElement(PortalInvoiceView, { model }))).not.toContain("Balance due");
  });

  it("maps a paid invoice onto status without claiming a settlement date", () => {
    const model = toPortalInvoiceViewProps(portalInvoicePaid);
    expect(model.title).toBe("INV-1037");
    expect(model.total).toBe("$980.00");
    expect(model.paid).toBe(true);
    expect(model.paidOn).toBeUndefined();
    expect(model.lines).toHaveLength(2);
  });

  it("shows no-charge status without a due reminder or payment request", () => {
    const model = toPortalInvoiceViewProps({
      ...portalInvoiceUnpaid,
      invoice: { ...portalInvoiceUnpaid.invoice, total_cents: 0, qbo_balance_cents: null, no_payment_due: true },
    });
    const html = htmlOf(createElement(PortalInvoiceView, { model, paymentAction: "/portal/invoices/zero/pay" }));
    expect(html).toContain("No payment due");
    expect(html).not.toContain("Oct 3, 2026");
    expect(html).not.toContain("Pay invoice");
    expect(html).not.toContain("how to pay");
    expect(html).toContain("Ask about this invoice");
  });

  it("makes an invoice edited in QuickBooks review-only", () => {
    const model = toPortalInvoiceViewProps({
      ...portalInvoiceUnpaid,
      invoice: { ...portalInvoiceUnpaid.invoice, qbo_accountant_drift: true },
    });
    expect(model.status).toBe("Review");
    expect(model.payable).toBe(false);
  });

  it("the unavailable drawing has no Pay and still offers Question", () => {
    const html = htmlOf(createElement(PortalInvoiceView, {
      model: toPortalInvoiceViewProps(portalInvoiceUnpaid),
      variant: "unavailable",
    }));
    expect(html).toMatch(/Online payment isn’t available/);
    expect(html).toMatch(/Ask Demo Brewing how to pay this invoice/);
    expect(html).toContain("(610) 555-0142");
    expect(html).toMatch(/Balance due/);
    expect(html).toMatch(/Ask about this invoice/);
    expect(html.indexOf("Ask about this invoice")).toBeLessThan(html.indexOf("What you ordered"));
    expect(html.match(/Online payment isn’t available/g)).toHaveLength(1);
    expect(html).not.toMatch(/>Pay invoice</);
    expect(html).not.toMatch(/>Download PDF</);
  });

  it("omitting variant on an unpaid invoice is the unavailable drawing", () => {
    const html = htmlOf(createElement(PortalInvoiceView, {
      model: toPortalInvoiceViewProps(portalInvoiceUnpaid),
    }));
    expect(html).toMatch(/Online payment isn’t available/);
    expect(html).not.toMatch(/>Pay invoice</);
    expect(html).toMatch(/Ask about this invoice/);
  });

  it("starts the payment handoff only through an explicit POST form, never a prefetched link", () => {
    const html = htmlOf(createElement(PortalInvoiceView, {
      model: toPortalInvoiceViewProps(portalInvoiceUnpaid), variant: "pay",
      paymentAction: "/portal/invoices/actual-invoice/pay",
    }));
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/portal/invoices/actual-invoice/pay"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain(">Pay invoice<");
    expect(html).not.toContain('href="/portal/invoices/actual-invoice/pay"');
    const inventory = htmlOf(createElement(PortalInvoiceView, {
      model: toPortalInvoiceViewProps(portalInvoiceUnpaid), variant: "pay",
    }));
    expect(inventory).toContain(">Pay invoice<");
    expect(inventory).toContain('method="post"');
    expect(inventory).toContain('type="button"');
    expect(inventory).not.toContain('action="/portal/invoices/actual-invoice/pay"');
  });

  it("a question slot replaces the inventory Question nav", () => {
    const html = htmlOf(createElement(PortalInvoiceView, {
      model: toPortalInvoiceViewProps(portalInvoiceUnpaid),
      variant: "unavailable",
      question: "Ask about this invoice" as unknown as ReactNode,
    }));
    expect(html).toMatch(/Ask about this invoice/);
    expect(html.match(/Ask about this invoice/g)).toHaveLength(1);
  });
});

describe("Question invoice view", () => {
  it("maps portal_invoice onto the invoice label and brewery name", () => {
    const model = toQuestionInvoiceViewProps(portalInvoiceUnpaid);
    expect(model.label).toBe("INV-1042 · $948.00");
    expect(model.breweryName).toBe("Demo Brewing");
  });

  it("the inventory drawing still offers Send to Demo Brewing", () => {
    const html = htmlOf(createElement(QuestionInvoiceView, {
      model: toQuestionInvoiceViewProps(portalInvoiceUnpaid),
    }));
    expect(html).toMatch(/INV-1042 · \$948\.00/);
    expect(html).toMatch(/What’s wrong with this invoice\?/);
    expect(html).toMatch(/>Send to Demo Brewing</);
    expect(html).not.toMatch(/→/);
  });

  it("a footer slot replaces the send button", () => {
    const html = htmlOf(createElement(QuestionInvoiceView, {
      model: toQuestionInvoiceViewProps(portalInvoiceUnpaid),
      footer: "Send now" as unknown as ReactNode,
    }));
    expect(html).toMatch(/Send now/);
    expect(html).not.toMatch(/Send to Demo Brewing/);
  });
});

describe("live portal invoices", () => {

  it("the live portal invoice pages mount the views with no second E.* tree", () => {
    const list = readFileSync("app/(portal)/portal/invoices/page.tsx", "utf8");
    const detail = readFileSync("app/(portal)/portal/invoices/[id]/page.tsx", "utf8");
    expect(list).toMatch(/<PortalInvoicesView\b/);
    expect(list).not.toMatch(/from "@\/components\/mgr\/e"/);
    expect(detail).toMatch(/<PortalInvoiceView\b/);
    expect(detail).not.toMatch(/from "@\/components\/mgr\/e"/);
  });
});

describe("portal invoice brand alias", () => {
  it("names a SKU line brand · format with the brand's alias muted under it", () => {
    const giraffe = { name: "Animal #31 · Sixtel", brands: { name: "Masai Giraffe", alias: "Animal #31" }, formats: { name: "Sixtel" } };
    const model = toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, lines: [{ ...portalInvoiceUnpaid.lines[0], skus: giraffe }] });
    expect(model.lines[0]).toMatchObject({ item: "Masai Giraffe · Sixtel", alias: "Animal #31" });
    expect(renderToStaticMarkup(createElement(PortalInvoiceView, { model }))).toContain('<span>Masai Giraffe · Sixtel</span><span class="text-xs font-normal text-muted-foreground">Animal #31</span>');
  });
});

describe("portal invoice lines, order and total", () => {
  const brand = (name: string, format: string) => ({ name: `${name} · ${format}`, brands: { name, alias: null }, formats: { name: format } });
  const lines = [
    { id: "fee", kind: "adjustment", qty: 1, unit_price_cents: 500, amount_cents: 500, description: "Delivery fee", skus: null },
    { id: "wolf", kind: "sku", qty: 2, unit_price_cents: 10500, amount_cents: 21000, description: null, skus: brand("Gray Wolf", "Sixtel") },
    { id: "boa", kind: "sku", qty: 3, unit_price_cents: 7500, amount_cents: 22500, description: null, skus: brand("Emerald Tree Boa", "Sixtel") },
  ];

  it("lists beer lines by brand, then other charges, each with its unit price", () => {
    const model = toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, lines });
    expect(model.lines.map((l) => [l.item, l.qty, l.each, l.amount])).toEqual([
      ["Emerald Tree Boa · Sixtel", "3", "$75.00", "$225.00"],
      ["Gray Wolf · Sixtel", "2", "$105.00", "$210.00"],
      ["Delivery fee", "1", "$5.00", "$5.00"],
    ]);
  });

  it("links the order the invoice bills, and ends the lines with a labelled total", () => {
    const model = toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, order: { id: "o-1", order_no: 236 } });
    expect(model.order).toEqual({ title: "ORD-0236", href: "/portal/orders/o-1" });
    expect(toPortalInvoiceViewProps({ ...portalInvoiceUnpaid, order: null }).order).toBeUndefined();
    const html = renderToStaticMarkup(createElement(PortalInvoiceView, { model, linkRows: true }));
    expect(html).toContain('href="/portal/orders/o-1"');
    expect(renderToStaticMarkup(createElement(PortalInvoiceView, { model }))).not.toContain('href="/portal/orders/o-1"');
    expect(html).toMatch(/What you ordered[\s\S]*<dt[^>]*>Invoice total<\/dt><dd[^>]*>\$948\.00</);
    expect(html).toContain("4 × $150.00");
    expect(html).not.toContain("<table");
  });
});

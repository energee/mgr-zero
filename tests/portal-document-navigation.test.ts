import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { formatDate } from "@/lib/date-format";
const state = vi.hoisted(() => ({ kind: "invoice" as "invoice" | "credit_memo", paid: false, events: [] as { id: string; event: string; created_at: string }[] }));
vi.mock("@/app/(portal)/portal/orders/[id]/forget-discarded-draft", () => ({ ForgetDiscardedDraft: ({ orderId }: { orderId: string }) => `forgets ${orderId}` }));
vi.mock("next/navigation", async original => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => ({ replace() {}, refresh() {} }) }));
vi.mock("@/lib/portal", () => {
  const customer = { breweryId: "brewery", customerId: "buyer", customerName: "Buyer" };
  return { getActiveCustomer: async () => customer, getPortalContext: async () => ({ customer, ctx: { roles: ["customer"] } }) };
});
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ roles: ["customer"] }) }));
vi.mock("@/lib/commands/all", () => ({}));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: "", run() {} }) }));
vi.mock("@/lib/commands/registry", async original => ({ ...await original<typeof import("@/lib/commands/registry")>(), runCommand: async (name: string, input: { orderId?: string }) => {
  if (name === "portal_brands") return [];
  if (name === "portal_order") return { order: { id: input.orderId, order_no: 42, status: input.orderId, po_number: null, requested_ship_date: null, note: null, ship_tos: null }, lines: [], events: state.events, shipment: null };
  if (name === "portal_invoice") return { invoice: { id: "invoice", invoice_no: 42, kind: state.kind, issued_on: "2026-09-08", due_on: "2026-10-08", paid_at: state.paid ? "2026-09-09T12:00:00Z" : null, qbo_balance_cents: state.kind === "invoice" && !state.paid ? 500 : 0, total_cents: state.kind === "credit_memo" ? -500 : 500 }, lines: [], brewery: { name: "Brewery", customer_phone: null } };
  if (name === "portal_orders") return { nextCursor: null, total: 2, rows: ["draft", "shipped"].map(status => ({ id: status, order_no: 42, status, requested_ship_date: null, order_lines: [{ id: "line", qty_ordered: 4, qty_shipped: status === "shipped" ? 2 : null }] })) };
  throw new Error(name);
} }));
import InvoicePage from "@/app/(portal)/portal/invoices/[id]/page";
import OrdersPage from "@/app/(portal)/portal/orders/page";
import OrderPage from "@/app/(portal)/portal/orders/[id]/page";

it.each([{ kind: "invoice" as const, paid: false, status: "Unpaid" }, { kind: "invoice" as const, paid: true, status: "Paid" }, { kind: "credit_memo" as const, paid: false, status: "Credit" }])("retains $status document facts, history navigation and invoice-help entry", async ({ kind, paid, status }) => {
  state.kind = kind; state.paid = paid;
  const html = renderToStaticMarkup(await InvoicePage({ params: Promise.resolve({ id: "invoice" }), searchParams: Promise.resolve({}) }));
  expect(html).toMatch(/<button\b[^>]*\baria-haspopup="dialog"/);
  expect(html).toContain('href="/portal/invoices"');
  expect(html).toContain(formatDate("2026-09-08"));
  expect(html).toContain(`>${status}<`);
  if (kind === "credit_memo") {
    expect(html).not.toContain('action="/portal/invoices/invoice/pay"');
    expect(html).not.toContain('href="/portal/invoices/invoice/pay"');
    expect(html).not.toContain(">Paid<");
    expect(html).not.toContain(formatDate("2026-10-08"));
  }
});
it("keeps each history detail link alongside exact draft and short-shipped reorder actions", async () => {
  const html = renderToStaticMarkup(await OrdersPage({ searchParams: Promise.resolve({}) }));
  for (const [id, action] of [["draft", "draft"], ["shipped", "reorder"]]) {
    expect(html).toContain(`href="/portal/orders/${id}"`);
    expect(html).toContain(`href="/portal?${action}=${id}"`);
  }
});

it.each(["draft", "submitted", "cancelled"])("offers Discard draft, behind a confirm sheet, only on a draft: %s", async status => {
  const html = renderToStaticMarkup(await OrderPage({ params: Promise.resolve({ id: status }) }));
  const trigger = html.match(/<button[^>]*>Discard draft<\/button>/)?.[0];
  if (status === "draft") expect(trigger).toContain('aria-haspopup="dialog"');
  else expect(html).not.toContain("Discard");
});

it("disables payment submission after an unavailable handoff while retaining history and help entry", async () => {
  state.kind = "invoice"; state.paid = false;
  const available = renderToStaticMarkup(await InvoicePage({ params: Promise.resolve({ id: "invoice" }), searchParams: Promise.resolve({}) }));
  expect(available).toContain('method="post"');
  expect(available).toContain('action="/portal/invoices/invoice/pay"');
  const page = await InvoicePage({ params: Promise.resolve({ id: "invoice" }), searchParams: Promise.resolve({ payment: "unavailable" }) });
  const html = renderToStaticMarkup(page);
  expect(html).not.toContain('action="/portal/invoices/invoice/pay"');
  expect(html).not.toContain('href="/portal/invoices/invoice/pay"');
  expect(html).toContain('href="/portal/invoices"');
  expect(html).toMatch(/<button\b[^>]*\baria-haspopup="dialog"/);
});

it("clears this tab's leftovers from the page of a discarded draft, whoever discarded it, and never from a placed order", async () => {
  // Retry saved request finishes a discard by reloading this page, so the page has to do it, not the discard button.
  const page = async (status: string, ...events: string[]) => {
    state.events = events.map(event => ({ id: event, event, created_at: "2026-12-29T12:00:00Z" }));
    return renderToStaticMarkup(await OrderPage({ params: Promise.resolve({ id: status }) }));
  };
  expect(await page("cancelled", "cancelled")).toContain("forgets cancelled");
  expect(await page("draft")).not.toContain("forgets");
  // Placed first: the lost request may be the one that placed it, and what was set aside then is beer still to order.
  expect(await page("cancelled", "submitted", "cancelled")).not.toContain("forgets");
});

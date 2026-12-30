import { cache } from "react";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery } from "@/lib/mgr/page-query";
import type { Ctx } from "@/lib/commands/registry";
import type { HistoryPage, HistoryRow } from "@/lib/mgr/history-page";
import { unpaidBalance, type InvoiceListRecord } from "@/lib/mgr/invoices-view";
import { orNotFound } from "@/lib/mgr/not-found";
import "@/lib/commands/all";

/** Share the authorized record read between pages and metadata within one request. */
export const getInvoicePageData = cache(async function getInvoicePageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const snapshot = await orNotFound(runPageQuery("get_invoice", { invoiceId: id }, ctx, "this invoice"));
  return { brewery, ctx, snapshot };
});

/** Start with the register's first page when available. Only the running total needs to survive each page. */
export async function unpaidInvoices(ctx: Ctx, customerId: string | undefined, status: "unpaid" | "overdue", first?: HistoryPage<InvoiceListRecord & HistoryRow>) {
  const readPage = (cursor?: string) =>
    runPageQuery("list_invoices", { customerId, status, limit: 200, cursor }, ctx) as Promise<HistoryPage<InvoiceListRecord & HistoryRow>>;
  let page = first ?? await readPage();
  const total = unpaidBalance(page.rows);
  while (page.nextCursor) {
    page = await readPage(page.nextCursor);
    const next = unpaidBalance(page.rows);
    total.cents = total.cents == null || next.cents == null ? null : total.cents + next.cents;
    total.invoices += next.invoices;
  }
  return total;
}

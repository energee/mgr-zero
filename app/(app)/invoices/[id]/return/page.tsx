// Return page: credit an invoice's beer lines (back to stock, or to loss when
// damaged) and refund its keg deposit lines, in one return_shipment credit memo.
// An invoice that takes no credit redirects to its page; a refusal link whose
// invoice needs no credit redirects to stock-only check-in or role guidance.
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery, requirePagePermission } from "@/lib/mgr/page-query";
import { orNotFound } from "@/lib/mgr/not-found";
import { getInvoicePageData } from "../../invoice-data";
import type { ReturnSource } from "@/lib/commands/orders";
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { CreditMemoForm, type ReturnLine } from "../credit-memo-form";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { invoiceIsCreditable } from "@/lib/mgr/invoice-state";
import { fromTicks, toTicks } from "@/lib/mgr/quantity-input";

type Invoice = Parameters<typeof invoiceIsCreditable>[0] & { id: string; invoice_no: number | null; shipment_id: string | null; customer_id: string; shipments: { deliveries: { id: string }[] } | null };
type Line = { id: string; kind: string; sku_id: string | null; order_line_id: string | null; keg_pool_id: string | null; keg_size: string | null; qty: number; qty_returnable: number; qty_creditable: number; unit_price_cents: number; description: string; skus: { name: string; formats: { package_type: string | null } | null } | null; order_lines: { sku_id: string } | null };

type KegBalance = { rows: { pool_id: string; keg_size: string; kegs_out: number; kegs_on_deposit: number }[] };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ refusedDeliveryId?: string | string[] }> };

const getReturnPageData = cache(async function getReturnPageData(id: string, refusedDeliveryId?: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  requirePagePermission(ctx, "return_shipment");
  const [{ snapshot }, sources] = await Promise.all([
    getInvoicePageData(id),
    orNotFound(runPageQuery("get_invoice_return_sources", { invoiceId: id }, ctx)) as Promise<ReturnSource[]>,
  ]);
  const { invoice, lines } = snapshot as { invoice: Invoice; lines: Line[] };
  if (refusedDeliveryId) {
    const stop = await orNotFound(runPageQuery("get_delivery_stop", { deliveryId: refusedDeliveryId }, ctx)) as { invoice: { id: string } | null; delivery: { needs_credit: boolean } };
    if (stop.invoice?.id !== invoice.id) notFound();
    if (!stop.delivery.needs_credit) redirect(`/work/deliveries/${refusedDeliveryId}/return`);
  }
  // Ordinary returns still require a creditable invoice.
  if (!invoiceIsCreditable(invoice)) redirect(`/invoices/${invoice.id}`);
  return { ctx, invoice, lines, sources };
});

export async function generateMetadata({ params, searchParams }: Props) {
  const { id } = await params;
  const { refusedDeliveryId } = await searchParams;
  if (Array.isArray(refusedDeliveryId)) notFound();
  await getReturnPageData(id, refusedDeliveryId);
  return { title: navTitle("/invoices") };
}

export default async function ReturnPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { refusedDeliveryId } = await searchParams;
  if (Array.isArray(refusedDeliveryId)) notFound();
  const { ctx, invoice, lines, sources } = await getReturnPageData(id, refusedDeliveryId);
  const [locations, bins, outstanding, balance] = await Promise.all([
    runPageQuery("list_locations", {}, ctx) as Promise<{ id: string; name: string }[]>,
    runPageQuery("list_bins", {}, ctx) as Promise<{ id: string; name: string; location_id: string }[]>,
    refusedDeliveryId ? runPageQuery("list_refused_returns", { deliveryId: refusedDeliveryId }, ctx) as Promise<{ sku_id: string; outstanding_qty: number }[]> : undefined,
    lines.some(line => line.kind === "keg_deposit") ? runPageQuery("get_customer_keg_balance", { customerId: invoice.customer_id }, ctx) as Promise<KegBalance> : undefined,
  ]);
  const refusedQuantities: Record<string, number> | undefined = outstanding && Object.fromEntries(outstanding.map(line => [line.sku_id, Number(line.outstanding_qty)]));
  // A beer line and its one-way fee line share a SKU; only the fee line names its order line.
  const oneWayFees = new Map(lines.flatMap(line => line.kind === "one_way_keg_fee" && line.order_lines ? [[line.order_lines.sku_id, Number(line.unit_price_cents)] as const] : []));
  const shells = new Map(sources.map(source => [source.sku_id, source.shell]));
  const deposits = new Map(lines.filter(line => line.kind === "keg_deposit").map(line => [line.order_line_id, line]));
  const returnLines = lines.flatMap((line): (ReturnLine & { qtyReturnable: number; unitPriceCents: number; oneWayFeeCents?: number })[] => {
    if (line.kind === "sku" && line.sku_id) {
      const qtyReturnable = refusedDeliveryId
        ? Math.min(Number(line.qty_creditable), refusedQuantities?.[line.sku_id] ?? 0)
        : Number(line.qty_returnable);
      const shell = shells.get(line.sku_id);
      const charge = shell && deposits.get(shell.order_line_id);
      const deposit = shell && charge && {
        id: charge.id, qtyReturnable: Number(charge.qty_returnable),
        matches: charge.keg_pool_id === shell.pool_id && charge.keg_size === shell.keg_size,
      };
      const qtyRefused = refusedDeliveryId ? undefined : fromTicks(toTicks(Number(line.qty_creditable)) - toTicks(Number(line.qty_returnable)));
      return [{ id: line.id, kind: "sku", skuId: line.sku_id, isKeg: invoice.shipment_id === null ? line.skus?.formats?.package_type === "keg" : sources.some(source => source.sku_id === line.sku_id && source.package_type === "keg"), deposit, label: line.skus?.name ?? line.description, qty: Number(line.qty), qtyReturnable, qtyRefused, unitPriceCents: Number(line.unit_price_cents), oneWayFeeCents: oneWayFees.get(line.sku_id) }];
    }
    if (line.kind === "keg_deposit") {
      const held = balance?.rows.find(row => row.pool_id === line.keg_pool_id && row.keg_size === line.keg_size);
      const kegs = { poolSize: `${line.keg_pool_id} ${line.keg_size}`, out: held?.kegs_out ?? 0, onDeposit: held?.kegs_on_deposit ?? 0 };
      return [{ id: line.id, kind: "keg_deposit", skuId: null, kegs, label: line.keg_size ? `${line.description} · ${SIZE_LABEL[line.keg_size] ?? line.keg_size}` : line.description, qty: Number(line.qty), qtyReturnable: Number(line.qty_returnable), unitPriceCents: Number(line.unit_price_cents) }];
    }
    return [];
  });
  const deliveryId = invoice.shipments?.deliveries[0]?.id;
  const refusedHref = deliveryId && returnLines.some(line => line.kind === "sku" && (line.qtyRefused ?? 0) > 0)
    ? `/invoices/${invoice.id}/return?refusedDeliveryId=${deliveryId}` : undefined;
  return <CreditMemoForm key={refusedDeliveryId ?? "ordinary"} refusedDeliveryId={refusedDeliveryId} refusedHref={refusedHref}
    invoiceId={invoice.id} invoiceNo={invoice.invoice_no} shipmentId={invoice.shipment_id}
    lines={returnLines} locations={locations} sources={sources} bins={bins} />;
}

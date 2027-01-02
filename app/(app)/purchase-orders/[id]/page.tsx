// app/(app)/purchase-orders/[id]/page.tsx — one purchase order
// (get_purchase_order): header with the PO total, lines with their cost and
// ordered / received / still due (derived from receipts, never stored; a draft
// gives only ordered), receipts so far, and the one next
// action for its state (po-actions.tsx): Mark sent (with Edit draft and the
// label break note, labelBreakNote) or Receive, both with the Email button (draftEmail),
// then reason-bearing cancellation before receipts or short closure after
// receiving, folded below it.
import { cache } from "react";
import { formatVariance, receiptHref, toPostedReceiptViewProps, type ReceiptSnapshot } from "@/lib/mgr/receipt-view";
import { notFound } from "next/navigation";
import { getActiveBrewery } from "@/lib/brewery";
import { formatDate } from "@/lib/date-format";
import { draftEmail } from "@/lib/mgr/po-email";
import { buildContext } from "@/lib/commands/context";
import { breweryToday, canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { orNotFound } from "@/lib/mgr/not-found";
import { poNo } from "@/lib/mgr/doc-no";
import { poTotal, receiveMode } from "@/lib/mgr/receive-po-view";
import { labelBreakNote, type LabelPrices } from "@/lib/mgr/new-po-view";
import { purchaseOrderClosure, purchaseOrderCorrectionIssue } from "@/lib/mgr/supply-workflow";
import { poDetailStatus } from "@/lib/mgr/purchase-orders-view";
import { KeptEntries } from "@/components/mgr/kept-entries";
import { ReceiveForm, ReceiptBillAdapter, type PoLine } from "./po-actions";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ receipt?: string; correctReceipt?: string }> };

export async function generateMetadata({ params, searchParams }: Props) {
  const { id } = await params;
  const { receipt, correctReceipt } = await searchParams;
  const { title } = await getPurchaseOrderPageData(id, receipt, correctReceipt);
  return { title };
}

type Po = {
  id: string; po_no: number; vendor_id: string; status: string; ordered_on: string | null; expected_on: string | null;
  sent_via: string | null; note: string | null; vendor: { name: string; email: string | null; qbo_vendor_id: string | null; qbo_realm_id: string | null } | null;
  closed_at: string | null; close_reason: string | null;
  lines: PoLine[];
  receipts: ReceiptSnapshot[];
  correction_receipt: ReceiptSnapshot | null; correction_lines: PoLine[];
};
type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };
type OnHand = { material_id: string; location_id: string; bin_id: string; qty: number };
type QboHealth = { connected: boolean; realmId?: string; purchaseAccountId: string | null };

const getPurchaseOrderPageData = cache(async function getPurchaseOrderPageData(id: string, receipt?: string, correctReceipt?: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const po = await orNotFound(runCommand("get_purchase_order", { poId: id, correctionReceiptId: correctReceipt }, ctx, "this purchase order")) as Po;
  const correcting = Boolean(correctReceipt && po.correction_receipt);
  const correctionIssue = correcting ? purchaseOrderCorrectionIssue(po) : undefined;
  let receiptModel: ReturnType<typeof toPostedReceiptViewProps>;
  if (correctReceipt && correctionIssue) {
    const posted = toPostedReceiptViewProps(po, correctReceipt, `/purchase-orders/${po.id}`);
    if (!posted) notFound();
    receiptModel = { ...posted, info: `${posted.info} ${correctionIssue.recovery}` };
  } else if (receipt && !correcting) {
    // Warehouse retains receipt access without acquiring admin-only accounting reads or actions.
    const canPost = canRun(ctx, "post_receipt_bill");
    const health = canPost ? await runCommand("get_qbo_connection", {}, ctx) as QboHealth : null;
    receiptModel = toPostedReceiptViewProps(po, receipt, `/purchase-orders/${po.id}`, {
      canPost, connected: health?.connected ?? false,
      mappingsReady: Boolean(health?.purchaseAccountId && health.realmId && po.vendor?.qbo_vendor_id && po.vendor.qbo_realm_id === health.realmId),
      mappingHref: "/settings/accounting/mappings",
    });
    if (!receiptModel) notFound();
  }
  // The page heading, which the browser tab repeats.
  const title = receiptModel?.title ?? `${poNo(po.po_no)} · ${correcting ? "correct receipt" : po.vendor?.name ?? "—"}`;
  return { ctx, po, receiptModel, title };
});

export default async function PurchaseOrderPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { receipt, correctReceipt } = await searchParams;
  const { ctx, po, receiptModel, title } = await getPurchaseOrderPageData(id, receipt, correctReceipt);
  if (receiptModel) return <ReceiptBillAdapter model={receiptModel} />;
  if (correctReceipt && po.correction_receipt) {
    const [locations, bins] = await Promise.all([
      runCommand("list_locations", {}, ctx), runCommand("list_bins", {}, ctx),
    ]) as [Location[], Bin[]];
    return <ReceiveForm key={correctReceipt} poId={po.id} correctionReceiptId={correctReceipt}
      lines={po.correction_lines} locations={locations} bins={bins} onHand={[]} today={po.correction_receipt.received_on}
      model={{ title, state: "correction", locationId: po.correction_receipt.location_id ?? "", binId: po.correction_receipt.bin_id ?? "", status: `Received ${formatDate(po.correction_receipt.received_on)}`, backHref: receiptHref(`/purchase-orders/${po.id}`, correctReceipt) }} />;
  }
  const materialIds = receiveMode(po.status) === "receive" ? po.lines.filter(line => line.qty_open > 0).map(line => line.material_id) : [];
  // A draft with a label line reads the brewery's label prices for its break note.
  const labelDraft = po.status === "draft" && po.lines.some(line => line.material?.label_for);
  const [locations, bins, today, onHand, labelPrices] = await Promise.all([
    runCommand("list_locations", {}, ctx), runCommand("list_bins", {}, ctx), breweryToday(ctx),
    materialIds.length ? runCommand("get_material_on_hand", { materialIds }, ctx) : [],
    labelDraft ? runCommand("get_brewery", {}, ctx) : null,
  ]) as [Location[], Bin[], string, OnHand[], LabelPrices | null];
  const lineById = new Map(po.lines.map(line => [line.id, line]));
  return <KeptEntries form="receive" recordId={po.id}><ReceiveForm key={`${po.status}:${po.receipts.length}`} poId={po.id} lines={po.lines} locations={locations} bins={bins} onHand={onHand} today={today} model={{
    title, backHref: "/purchase-orders", state: po.status, status: poDetailStatus(po), note: po.note ?? undefined,
    total: poTotal(po.lines), expected: po.status === "draft" && po.expected_on ? formatDate(po.expected_on) : undefined,
    editHref: `/purchase-orders/${po.id}/edit`,
    closure: purchaseOrderClosure(po.status, po.receipts.length),
    history: po.receipts.map(receipt => ({
      key: receipt.id, label: `${receipt.corrects_receipt_id ? "Corrected" : "Received"} ${formatDate(receipt.received_on)}${receipt.corrected_by_receipt_id ? " · superseded" : ""}`, href: receiptHref(`/purchase-orders/${po.id}`, receipt.id),
      detail: receipt.receipt_lines.map(count => {
        const line = lineById.get(count.po_line_id);
        const variance = Number(count.variance);
        return `${count.material_name ?? line?.material?.name ?? "line"} ${count.qty_counted}${variance === 0 ? "" : ` (${formatVariance(variance)})`}`;
      }).join(" · "),
    })),
    email: draftEmail(po),
    breakNote: labelPrices ? labelBreakNote(labelPrices, po.lines.map(line => ({
      qty: line.qty_ordered, costCents: line.unit_cost_cents, label: Boolean(line.material?.label_for), factor: line.material?.purchase_uom_factor ?? 1,
    }))) : undefined,
  }} /></KeptEntries>;
}

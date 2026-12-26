// components/mgr/views/vendor-detail.tsx — one vendor's page (#1586): its facts, its contracts
// read-only with the four drawdown numbers, its open purchase orders (left
// out when the viewer's role cannot read orders), and its default materials.
// Live passes VendorForm as the Edit action and links the email, each order and
// each material.
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { ContractsView } from "@/components/mgr/views/contracts";
import { PurchaseOrderRows } from "@/components/mgr/views/purchase-orders";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import type { VendorDetailViewModel } from "@/lib/mgr/vendor-detail-view";

export function VendorDetailView({ model, editAction, linkRows }: {
  model: VendorDetailViewModel;
  /** Live: the Edit vendor sheet, which also holds Deactivate vendor. */
  editAction?: ReactNode;
  /** Live: the email opens a mail client, and each purchase order and material row links to its page. */
  linkRows?: boolean;
}) {
  const { purchaseOrders, materials } = model;
  return (
    <>
      {E.back("Vendors", model.title, editAction ?? E.btn("Edit"), model.backHref)}
      {model.facts.map(([label, value, href]) => <Fragment key={label}>{E.fld(label, linkRows && href ? <a href={href} className="underline">{value}</a> : value)}</Fragment>)}
      <details id="lead-time-evidence" open={model.leadEvidence.warning || undefined}>
        <summary className="cursor-pointer text-sm font-medium">{model.leadEvidence.warning ? "Date discrepancy · Check receipt and sent dates" : "Inspect lead-time date evidence"}</summary>
        <div className="mt-3 flex flex-col gap-3">
          {model.leadEvidence.warning && E.note("A receipt is dated before its order was marked sent, so that order is left out of the average. Check both dates.")}
          {E.polite("Averages the last 10 completed orders, from marked sent to last receipt. Planning uses the lead time you set instead.")}
          {model.leadEvidence.orders.length ? model.leadEvidence.orders.map(order => <section key={order.key} aria-label={`${order.title} date evidence`}>
            {E.row(order.title, order.status, order.discrepancy ? "Receipt before marked sent" : "", order.discrepancy ? "w" : "")}
            {E.fld("Marked sent", order.sent)}
            {E.fld("How it went out", order.sentVia)}
            {order.receipts.map(receipt => <Fragment key={receipt.key}>{E.fld("Recorded receipt", linkRows && receipt.href ? <Link href={receipt.href} prefetch={rowLinkPrefetch(receipt.href)} className="underline">{receipt.date} · Inspect receipt</Link> : receipt.date)}</Fragment>)}
          </section>) : E.polite("No received orders yet.")}
        </div>
      </details>
      <ContractsView model={model.contracts} header={E.group("Contracts")} />
      {purchaseOrders && (
        <>
          {E.group("Open purchase orders")}
          {purchaseOrders.empty ? E.blank(purchaseOrders.empty) : <PurchaseOrderRows rows={purchaseOrders.rows} />}
        </>
      )}
      {E.group("Default materials")}
      {materials.empty
        ? E.blank(materials.empty)
        : materials.rows.map((row) => <Fragment key={row.key}>{E.nav(row.title, row.detail, "", undefined, linkRows ? row.href : undefined)}</Fragment>)}
    </>
  );
}

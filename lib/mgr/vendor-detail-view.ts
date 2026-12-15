// lib/mgr/vendor-detail-view.ts — view model for one vendor's page (#1586):
// its facts, its contracts read-only with the four drawdown numbers, its open
// purchase orders (null when the viewer's role may not read orders) and the
// materials whose default vendor it is, each linking Materials on hand searched
// to its name. Status and lead times come from the Vendors list's own row, so
// both pages word them the same.
import type { EmptyState } from "./empty-state";
import type { PackName } from "./enums";
import { contractRowView, toContractsViewProps, type ContractBalance, type ContractsViewModel } from "./contracts-view";
import { poNo } from "./doc-no";
import { paymentTermLabel, sentenceCase } from "./labels";
import { unitWord } from "./pack-qty";
import { PO_SENT_VIA, poListStatus, purchaseOrderNext, type PurchaseOrdersRowView } from "./purchase-orders-view";
import { toVendorsRow, type VendorsVendor } from "./vendors-view";
import { formatDate } from "@/lib/date-format";
import { receiptHref } from "./receipt-view";

/** One list_vendors_and_contracts row, keyed by its id. */
export type VendorRecord = Omit<VendorsVendor, "contracts"> & {
  email: string | null;
  phone: string | null;
  payment_terms: string;
  contracts: ContractBalance[];
};

/** The fields of one list_purchase_orders row that its list status needs. */
export type VendorPo = {
  id: string; po_no: number | null; status: string; closed_at: string | null;
  ordered_on: string | null; expected_on: string | null; lines_open: number;
};

/** One list_materials row. */
export type VendorMaterial = { id: string; name: string; category: string; purchase_uom: string; pack_name?: PackName | null; active: boolean };

export type VendorDetailSnapshot = {
  backHref?: string;
  vendor: VendorRecord;
  /** null: the viewer's role cannot read purchase orders (Brewer). */
  purchaseOrders: VendorPo[] | null;
  materials: VendorMaterial[];
};

type Rows<Row> = { rows: Row[]; empty?: EmptyState };

export type VendorDetailViewModel = {
  backHref?: string;
  title: string;
  /** Label, value, and the email's mailto: link. */
  facts: [string, string, string?][];
  contracts: ContractsViewModel;
  leadEvidence: {
    warning: boolean;
    orders: { key: string; title: string; sent: string; sentVia: string; status: string; discrepancy: boolean; receipts: { key: string; date: string; href?: string }[] }[];
  };
  purchaseOrders: Rows<PurchaseOrdersRowView> | null;
  materials: Rows<{ key: string; title: string; detail: string; href: string }>;
};

const NO_OPEN_ORDERS: EmptyState = { title: "No open purchase orders" };
const NO_MATERIALS: EmptyState = { title: "No default materials" };

const withEmpty = <Row>(rows: Row[], empty: EmptyState): Rows<Row> => ({ rows, empty: rows.length ? undefined : empty });

export function toVendorDetailViewProps(s: VendorDetailSnapshot): VendorDetailViewModel {
  const v = s.vendor;
  const row = toVendorsRow(v);
  const facts: [string, string, string?][] = [["Status", row.status]];
  if (v.email) facts.push(["Email", v.email, `mailto:${v.email}`]);
  if (v.phone) facts.push(["Phone", v.phone]);
  facts.push(
    ["Terms", paymentTermLabel(v.payment_terms)],
    ["Planning lead time", row.leadTime],
    row.observedHref ? ["Observed lead time", row.observed, row.observedHref] : ["Observed lead time", row.observed],
  );
  return {
    backHref: s.backHref,
    title: v.name,
    facts,
    leadEvidence: {
      warning: Boolean(row.observedWarning) || (v.lead_time_evidence ?? []).some(order => order.receipts.some(receipt => receipt.received_on < order.ordered_on)),
      orders: (v.lead_time_evidence ?? []).map(order => ({
        key: order.id, title: poNo(order.po_no), sent: formatDate(order.ordered_on), sentVia: PO_SENT_VIA[order.sent_via] ?? order.sent_via,
        status: order.status === "partially_received" ? "Partially received · not included in the completed-order average" : "Received",
        discrepancy: order.receipts.some(receipt => receipt.received_on < order.ordered_on),
        receipts: order.receipts.map(receipt => ({
          key: receipt.id, date: formatDate(receipt.received_on),
          ...(s.purchaseOrders !== null ? { href: receiptHref(`/purchase-orders/${order.id}`, receipt.id) } : {}),
        })),
      })),
    },
    contracts: toContractsViewProps({ rows: v.contracts.map((c) => contractRowView(c)) }),
    purchaseOrders: s.purchaseOrders && withEmpty(s.purchaseOrders.map((po) => ({
      key: po.id,
      title: poNo(po.po_no),
      detail: poListStatus(po),
      ...purchaseOrderNext(po.status),
      warning: po.status === "partially_received",
      href: `/purchase-orders/${po.id}`,
    })), NO_OPEN_ORDERS),
    materials: withEmpty(s.materials.map((m) => ({
      key: m.id,
      title: m.name,
      detail: `${sentenceCase(m.category)} · ${unitWord(m.purchase_uom, m.pack_name)}${m.active ? "" : " · Inactive"}`,
      href: `/materials?q=${encodeURIComponent(m.name)}`,
    })), NO_MATERIALS),
  };
}

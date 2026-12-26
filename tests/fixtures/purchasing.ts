import type { ContractViewModel } from "@/lib/mgr/contract-view";
import type { ContractsSnapshot } from "@/lib/mgr/contracts-view";
import type { CycleCountViewModel } from "@/lib/mgr/cycle-count-view";
import type { MaterialViewModel } from "@/lib/mgr/material-view";
import type { MaterialsOnHandSnapshot } from "@/lib/mgr/materials-on-hand-view";
import type { NewPoViewModel } from "@/lib/mgr/new-po-view";
import type { PurchaseOrdersSnapshot } from "@/lib/mgr/purchase-orders-view";
import type { ReceiptViewModel } from "@/lib/mgr/receipt-view";
import { CORRECTION_INFO, type ReceivePoViewModel } from "@/lib/mgr/receive-po-view";
import type { VendorViewModel } from "@/lib/mgr/vendor-view";
import type { VendorDetailSnapshot } from "@/lib/mgr/vendor-detail-view";
import type { VendorsSnapshot } from "@/lib/mgr/vendors-view";

export const purchaseOrdersWarehouse: PurchaseOrdersSnapshot = {
  title: "Purchase orders",
  rows: [
    { key: "po142", title: "PO-0142 · Fictional Malt Supply", detail: "Sent Sep 7, 2026 · expected Sep 10, 2026", verb: "Receive", tone: "info" },
    { key: "po141", title: "PO-0141 · Fictional Hop Supply", detail: "Partially received · 1 line still due", verb: "Receive", tone: "info", warning: true },
    { key: "po143", title: "PO-0143 · CanSource", detail: "Draft", verb: "Mark sent", tone: "info" },
  ],
};

export const newPoDraft: NewPoViewModel = {
  vendor: "malt-supply",
  vendors: [{ id: "malt-supply", name: "Fictional Malt Supply" }],
  materials: [
    { id: "malt", name: "2-row · 55 lb bags", purchase_uom: "bag", lot_tracked: true },
    { id: "citra", name: "Citra · 44 lb boxes", purchase_uom: "box", lot_tracked: true },
    { id: "hulls", name: "Rice hulls · 50 lb", purchase_uom: "bag", lot_tracked: false },
  ],
  expected: "2026-09-10",
  expectedNote: "Today plus 7 business days: the lead time set on Fictional Malt Supply.",
  lines: [
    { key: "malt", materialId: "malt", qty: 40, cost: "28.50", lot: "CM-26-4410" },
    { key: "citra", materialId: "citra", qty: 4, cost: "9.40", lot: "2026-CIT-77" },
    { key: "hulls", materialId: "hulls", qty: 6, cost: "0.62" },
  ],
};

export const receivePoSent: ReceivePoViewModel = {
  state: "sent", closure: "cancel", closureReason: "Vendor cannot fulfil this order", locationId: "warehouse", binId: "shelf", receivedOn: "2026-09-10",
  locations: [{ id: "warehouse", name: "Warehouse" }], bins: [{ id: "shelf", name: "Shelf" }],
  title: "PO-0142 · Fictional Malt Supply",
  status: "Marked sent Sep 7, 2026 · expected Sep 10, 2026",
  lines: [
    {
      key: "malt", title: "2-row · 55 lb bags", detail: "expected 40 · lot from the PO", qty: 42, warning: true,
      cost: "28.50",
      lot: "CM-26-4410", bestBy: "2027-03-31", cropYear: "",
    },
    {
      key: "citra", title: "Citra · 44 lb boxes", detail: "expected 4 · lot from the PO", qty: 3, warning: true,
      cost: "",
      lot: "2026-CIT-91", bestBy: "2027-08-31", cropYear: "2026",
    },
    { key: "hulls", title: "Rice hulls · 50 lb", detail: "expected 6 · not lot-tracked", qty: 6, cost: "0.62" },
  ],
  tape: [
    ["+2,310 lb 2-row · receipt", "lot CM-26-4410 · over 2 bags"],
    ["+132 lb Citra · receipt", "lot 2026-CIT-91 · substituted · short 1"],
    ["+300 lb rice hulls · receipt", "not lot-tracked"],
  ],
  info: "2-row is over by 2 bags and Citra short 1 on a substituted lot; the PO becomes partially received.",
};

export const draftPoCanSource: ReceivePoViewModel = {
  state: "draft", closure: "cancel", title: "PO-0143 · CanSource", status: "Draft · expected Oct 30, 2026",
  editHref: "/purchase-orders/po143/edit",
  lines: [
    { key: "cans", title: "Cans · 16 oz", detail: "ordered 3 pallets", qty: "3 pallets" },
  ],
};

export const editPoCanSource: NewPoViewModel = {
  title: "Edit PO-0143",
  vendor: "can-source",
  vendors: [{ id: "can-source", name: "CanSource" }],
  materials: [{ id: "cans", name: "Cans · 16 oz", purchase_uom: "pallet", lot_tracked: false }],
  expected: "2026-10-30",
  lines: [
    { key: "cans", materialId: "cans", qty: 3, cost: "1850.00" },
  ],
};

export const receiptPoPartial: ReceiptViewModel = {
  correction: { href: "/purchase-orders/po142?correctReceipt=receipt-malt-supply" },
  bill: { receiptId: "receipt-malt-supply", status: "not_posted", action: "post" },
  title: "PO-0142 · receipt Sep 10, 2026", backTo: "PO-0142",
  status: "partially received",
  stillOwed: "1 Citra box · 44 lb",
  tape: [
    ["+2,310 lb 2-row · receipt", "lot CM-26-4410 · over 2 bags"],
    ["+132 lb Citra · receipt", "lot 2026-CIT-91 · substituted · short 1"],
    ["+300 lb rice hulls · receipt", "not lot-tracked"],
  ],
  info: "2-row is over by 2 bags and Citra short 1 on a substituted lot.",
  revisions: [{ label: "Original receipt", href: "#" }, { label: "Corrected receipt", href: "#" }],
};

export const correctReceiptPo: ReceivePoViewModel = {
  title: "PO-0142 · correct receipt", state: "correction", status: "Received Sep 10, 2026",
  correctionReason: "Two malt bags were counted twice",
  locationId: receivePoSent.locationId, binId: receivePoSent.binId, receivedOn: receivePoSent.receivedOn,
  locations: receivePoSent.locations, bins: receivePoSent.bins,
  lines: receivePoSent.lines?.map(line => ({ ...line, qty: line.key === "malt" ? 40 : line.qty,
    detail: `originally counted ${line.qty} purchase units` })),
  tape: [["+2,200 lb 2-row · replacement preview", "Lot CM-26-4410"], ["+132 lb Citra · replacement preview", "Lot 2026-CIT-91"], ["+300 lb rice hulls · replacement preview", "untracked"]],
  info: CORRECTION_INFO,
};

export const materialsOnHandList: MaterialsOnHandSnapshot = {
  rows: [
    { key: "cans", name: "Cans · 16 oz", category: "packaging", unit: "each", onHand: 3100, lotTracked: false, active: true },
    { key: "citra", name: "Citra 2026 · Fictional Hop Supply", category: "hop", unit: "lb", onHand: 262, lotTracked: true, active: true },
    { key: "malt", name: "2-row 2026 · Fictional Malt Supply", category: "malt", unit: "lb", onHand: 8800, lotTracked: true, active: true },
    { key: "yeast", name: "Yeast · WLP066", category: "yeast", unit: "each", onHand: 0, lotTracked: true, active: false },
  ],
};

const cansLine: CycleCountViewModel["lines"][number] = {
  key: "cans",
  material: "Cans · 16 oz",
  qty: "3050",
  unitIndex: 0,
  units: ["each"],
  preview: "system 3,100 · variance −50 · reviewed against current stock",
  adjustments: [{ key: "lot-0774", lot: "L-0774", expected: 3100, counted: 3050, delta: -50, unit: "each" }],
};

export const cycleCountCans: CycleCountViewModel = {
  lines: [cansLine],
  locationId: "warehouse", binId: "shelf",
  locations: [{ id: "warehouse", name: "Warehouse" }],
  bins: [{ id: "shelf", name: "Shelf" }],
};

export const materialCitra: MaterialViewModel = {
  name: "Citra",
  kind: "hop",
  kindOptions: ["malt", "hop", "yeast", "adjunct", "chemical", "packaging", "other"],
  baseUnits: "44",
  purchaseUnit: "each",
  purchaseUnitOptions: ["lb", "kg", "oz", "g", "each", "l", "gal", "ml"],
  soldBy: "box",
  soldBySaved: true,
  unit: "lb",
  unitOptions: ["lb", "kg", "oz", "g", "each", "l", "gal", "ml"],
  defaultVendorId: "hop-supply",
  defaultVendorOptions: [
    { id: "hop-supply", label: "Fictional Hop Supply" },
    { id: "cm", label: "Fictional Malt Supply" },
  ],
  alphaAcid: "12.5",
  price: "660.00",
  lotTracked: true,
  active: true,
};

export const vendorsList: VendorsSnapshot = {
  rows: [
    { key: "hop-supply", name: "Fictional Hop Supply", active: true, lead_time_days: 7, receipt_date_discrepancy: false, observed: [{ sent_via: "mailto", n: 4, avg_lead_days: 6.5 }], contracts: [{ id: "hop-supply-citra" }] },
    { key: "cm", name: "Fictional Malt Supply", active: true, lead_time_days: 10, receipt_date_discrepancy: false, observed: [], contracts: [{ id: "cm-2row" }] },
    { key: "can", name: "CanSource", active: false, lead_time_days: null, receipt_date_discrepancy: false, observed: [], contracts: [] },
  ],
  materials: "12 materials",
  contracts: "2 active commitments",
};

export const vendorDetail: VendorDetailSnapshot = {
  vendor: {
    ...vendorsList.rows![0], email: "orders@hop-supply.example", phone: "509-555-0142", payment_terms: "net30",
    contracts: [{ id: "hop-supply-citra", contract_no: "Citra 2026", material_name: "Citra", qty_committed: 400, qty_received: 262, qty_on_order: 100, qty_available: 38 }],
  },
  purchaseOrders: [{ id: "po141", po_no: 141, status: "sent", closed_at: null, ordered_on: "2026-09-03", expected_on: "2026-09-10", lines_open: 1 }],
  today: "2026-09-10",
  materials: [
    { id: "citra", name: "Citra 2026", category: "hop", purchase_uom: "each", pack_name: "box", active: true },
    { id: "mosaic", name: "Mosaic 2025", category: "hop", purchase_uom: "each", pack_name: "box", active: false },
  ],
};

export const vendorEdit: VendorViewModel = {
  name: "Fictional Hop Supply",
  email: "orders@hop-supply.example",
  phone: "509-555-0142",
  terms: "Net 30",
  termsOptions: ["Due on receipt", "Net 15", "Net 30"],
  leadDays: "7",
  active: true,
};

export const contractsList: ContractsSnapshot = {
  rows: [
    { key: "hop-supply", title: "Fictional Hop Supply · Citra 2026", detail: "400 committed · 262 received · 100 on order · 38 lb available", verb: "Edit", warning: true },
    { key: "cm", title: "Fictional Malt Supply · 2-row 2026", detail: "20,000 committed · 8,800 received · 0 on order · 11,200 lb available", verb: "Edit" },
  ],
};

export const contractEdit: ContractViewModel = {
  vendorId: "hop-supply",
  vendorOptions: [{ id: "hop-supply", label: "Fictional Hop Supply" }],
  materialId: "citra",
  materialOptions: [{ id: "citra", label: "Citra 2026" }],
  quantity: "400",
  received: "262 lb · read-only",
  onOrder: "100 lb · read-only",
  available: "38 lb",
  starts: "2026-09-01",
  ends: "2026-10-31",
  unitCost: "9.40",
  contractNo: "CITRA-2026",
};

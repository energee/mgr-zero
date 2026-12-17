// lib/mgr/vendors-view.ts — view-model for the Vendors list. Each vendor from
// list_vendors_and_contracts becomes one RecordTable row: name, status, the
// typed lead time, the observed averages, and how many contracts it holds.
import { plural } from "@/lib/mgr/plural";
import type { EmptyState } from "./empty-state";
import { PO_SENT_VIA } from "./purchase-orders-view";

/** One vendor as list_vendors_and_contracts returns it, keyed by its id. */
export type VendorsVendor = {
  key: string;
  name: string;
  active: boolean;
  lead_time_days: number | null;
  receipt_date_discrepancy: boolean;
  observed: { sent_via: string; n: number; avg_lead_days: number }[];
  contracts: unknown[];
  lead_time_evidence?: VendorLeadEvidence[];
};

export type VendorLeadEvidence = {
  id: string;
  po_no: number | null;
  status: string;
  ordered_on: string;
  sent_via: string;
  receipts: { id: string; received_on: string }[];
};

export type VendorsRowView = {
  key: string;
  name: string;
  status: "Active" | "Inactive";
  /** The typed lead time, "7 business days", or "Not set". */
  leadTime: string;
  /** Each observed average, in calendar days, with how many orders it rests on
   *  and how they were sent (#1501), or "No valid completed orders yet". */
  observed: string;
  observedWarning?: boolean;
  observedHref?: string;
  contracts: number;
  /** The vendor's own page (#1586). */
  href: string;
};

export type VendorsViewModel = {
  backHref?: string;
  rows: VendorsRowView[];
  materials: string;
  contracts: string;
  empty?: EmptyState;
};

export type VendorsSnapshot = {
  backHref?: string;
  rows?: VendorsVendor[];
  materials?: string;
  contracts?: string;
  /** A search is on, so an empty list means no match, not no vendors. */
  filtered?: boolean;
};

/** The Vendors list's number format: thousands separated, at most two decimals. */
export const fmtVendorQty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** The typed lead time counts business days; an observed average is measured
 *  from sent to received in calendar days, so each says which it is. */
const days = (n: number, kind: "business" | "calendar") => `${fmtVendorQty(n)} ${kind} ${n === 1 ? "day" : "days"}`;

/** One vendor's row; the vendor page reads its status and lead times from it too. */
export function toVendorsRow(v: VendorsVendor): VendorsRowView {
  const observed = v.observed.map((o) =>
    `${days(o.avg_lead_days, "calendar")} over ${plural(o.n, "order")} sent ${PO_SENT_VIA[o.sent_via] ?? o.sent_via}`);
  const summary = observed.length ? observed.join(" · ") : "No valid completed orders yet";
  return {
    key: v.key,
    name: v.name,
    status: v.active ? "Active" : "Inactive",
    leadTime: v.lead_time_days === null ? "Not set" : days(v.lead_time_days, "business"),
    observed: v.receipt_date_discrepancy ? `Date discrepancy: ${summary}` : summary,
    ...(v.receipt_date_discrepancy ? { observedWarning: true, observedHref: `/vendors/${v.key}#lead-time-evidence` } : {}),
    contracts: v.contracts.length,
    href: `/vendors/${v.key}`,
  };
}

export function toVendorsViewProps(s: VendorsSnapshot): VendorsViewModel {
  const rows = (s.rows ?? []).map(toVendorsRow);
  return {
    backHref: s.backHref,
    rows,
    materials: s.materials ?? "",
    contracts: s.contracts ?? "",
    empty: rows.length > 0 ? undefined
      : s.filtered ? { title: "No vendors match" }
      : { title: "No vendors yet" },
  };
}

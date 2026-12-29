// lib/mgr/contracts-view.ts — view-model for the Contracts list, which the
// Vendors page and one vendor's page (#1586) both draw.
import type { EmptyState } from "./empty-state";
import { formatDate } from "@/lib/date-format";
import { money } from "./money";
import { fmtVendorQty as fmt } from "./vendors-view";
import { contractExhausted } from "./supply-workflow";

export type ContractsRowView = {
  key: string;
  title: string;
  detail: string;
  /** The row's action; a read-only list (one vendor's page) has none. */
  verb?: string;
  warning?: boolean;
};

/** One list_vendors_and_contracts contract with its four drawdown numbers. */
export type ContractBalance = {
  id: string; contract_no: string | null; material_name: string | null;
  purchase_uom?: string | null; unit_cost_cents?: number | null; ends_on?: string | null;
  qty_committed: number; qty_received: number; qty_on_order: number; qty_available: number;
};

/** One contract's row. The Vendors list names the vendor and offers Edit,
 *  because only it mounts ContractForm; a vendor's own page passes no name,
 *  so its rows are read-only. */
export function contractRowView(c: ContractBalance, vendorName?: string): ContractsRowView {
  const unit = c.purchase_uom ? ` ${c.purchase_uom}` : "";
  const quantity = (value: number) => `${fmt(value)}${unit}`;
  return {
    key: c.id,
    title: [vendorName, c.material_name ?? "contract", c.contract_no].filter(Boolean).join(" · "),
    detail: [
      `${quantity(c.qty_committed)} committed · ${quantity(c.qty_received)} received · ${quantity(c.qty_on_order)} on order · ${quantity(c.qty_available)} available`,
      c.unit_cost_cents == null ? undefined : `${money(c.unit_cost_cents)}${c.purchase_uom ? `/${c.purchase_uom}` : ""}`,
      c.ends_on ? `ends ${formatDate(c.ends_on)}` : undefined,
    ].filter(Boolean).join(" · "),
    verb: vendorName ? "Edit" : undefined,
    warning: contractExhausted(c.qty_available),
  };
}

export type ContractsViewModel = {
  backHref?: string;
  rows: ContractsRowView[];
  empty?: EmptyState;
};

export type ContractsSnapshot = {
  backHref?: string;
  rows?: ContractsRowView[];
  /** A vendor search is on, so an empty list means no match, not no contracts. */
  filtered?: boolean;
};

export function toContractsViewProps(s: ContractsSnapshot): ContractsViewModel {
  const rows = s.rows ?? [];
  return {
    backHref: s.backHref,
    rows,
    empty: rows.length > 0 ? undefined
      : s.filtered ? { title: "No contracts match" }
      : { title: "No contracts yet" },
  };
}

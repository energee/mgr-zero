// lib/mgr/keg-balance-view.ts — view-model for Customer keg balance.
import type { EmptyState } from "./empty-state";
export type KegBalanceRowView = {
  key: string;
  title: string;
  detail: string;
  trailing: string;
  warning?: boolean;
  verb?: string;
  returnBlockedReason?: string;
};

export type KegBalanceViewModel = {
  backTo?: string;
  backHref?: string;
  customer: string;
  kegs: string;
  deposits: string;
  rows: KegBalanceRowView[];
  empty?: EmptyState;
};

export type KegBalanceSnapshot = {
  backTo?: string;
  backHref?: string;
  customer: string;
  kegs: string;
  deposits: string;
  rows?: KegBalanceRowView[];
};

export function toKegBalanceViewProps(s: KegBalanceSnapshot): KegBalanceViewModel {
  const rows = s.rows ?? [];
  return {
    backTo: s.backTo,
    backHref: s.backHref,
    customer: s.customer,
    kegs: s.kegs,
    deposits: s.deposits,
    rows,
    empty: rows.length === 0 ? { title: "No kegs currently out" } : undefined,
  };
}

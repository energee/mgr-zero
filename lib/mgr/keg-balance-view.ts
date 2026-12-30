// lib/mgr/keg-balance-view.ts — view-model for Customer keg balance.
import type { EmptyState } from "./empty-state";
import type { KegDepositRow } from "../keg-deposits";

/** A row's kegs out, with its kegs on deposit when the two differ or the row is flagged. A difference does not mean a
 *  refund is due: a lost keg keeps its deposit (#577). */
export function kegCounts({ kegs_out, kegs_on_deposit, mismatch }: Pick<KegDepositRow, "kegs_out" | "kegs_on_deposit" | "mismatch">): string {
  return mismatch || kegs_out !== kegs_on_deposit ? `${kegs_out} out · ${kegs_on_deposit} on deposit` : `${kegs_out} out`;
}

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

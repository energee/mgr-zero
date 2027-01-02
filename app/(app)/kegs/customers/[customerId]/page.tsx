// app/(app)/kegs/customers/[customerId]/page.tsx — Customer keg balance
// (screen record Customer keg balance): kegs one customer has out per pool
// and size with the deposit invoiced for them, from get_customer_keg_balance.
// A row shows both counts when they differ (kegCounts, #2526), and is flagged
// once a refund leaves them in disagreement (#577).
// Each row's Record return opens Record keg event prefilled with its pool,
// size, Returned and this customer (#1507); the count and bin stay to choose.
// Reachable from Keg fleet, and from Record empties on a finished delivery stop
// or its route row, where the back link then returns (?from=, #2529). History
// filtered to this customer is one tap. The customer is read with get_customer
// (getCustomerPageData), like its own page.
import { E } from "@/components/mgr/e";
import { KegBalanceView } from "@/components/mgr/views/keg-balance";
import { requirePagePermission, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { kegCounts, toKegBalanceViewProps } from "@/lib/mgr/keg-balance-view";
import "@/lib/commands/all";
import { money } from "@/lib/mgr/money";
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { plural } from "@/lib/mgr/plural";
import type { KegSize } from "@/lib/mgr/keg-fleet-view";
import { canReturnKegs, KEG_RETURN_POOL_RECOVERY } from "@/lib/mgr/supply-workflow";
import { kegBalanceBack } from "@/lib/mgr/record-empties-link";
import { KegEventForm } from "../../event-form";
import { getCustomerPageData } from "../../../customers/customer-data";

/** The page's customer, by id and name only, from the shared get_customer read. */
async function getCustomerData(customerId: string) {
  const { ctx, snapshot } = await getCustomerPageData(customerId);
  const { id, name } = (snapshot as { customer: { id: string; name: string } }).customer;
  return { ctx, customer: { id, name } };
}

export async function generateMetadata({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  const { customer } = await getCustomerData(customerId);
  return { title: customer.name };
}

type Balance = {
  rows: { pool_id: string; pool_name: string; pool_active: boolean; keg_size: string; kegs_out: number; kegs_on_deposit: number; deposit_cents: number; mismatch: boolean }[];
  kegs_out: number; deposit_cents: number;
};

export default async function CustomerKegBalancePage({ params, searchParams }: { params: Promise<{ customerId: string }>; searchParams: Promise<{ from?: string | string[] }> }) {
  const [{ customerId }, { from }] = await Promise.all([params, searchParams]);
  const { ctx, customer } = await getCustomerData(customerId);
  // Sales may read the balance on Return, but this page also needs the fleet (#2750).
  requirePagePermission(ctx, "get_keg_fleet", "Customer keg balance");
  const [balance, locations, bins, fleet] = (await Promise.all([
    runCommand("get_customer_keg_balance", { customerId }, ctx),
    runCommand("list_locations", {}, ctx),
    runCommand("list_bins", {}, ctx),
    runCommand("get_keg_fleet", {}, ctx),
  ])) as [Balance, { id: string; name: string }[], { id: string; location_id: string; name: string }[], { rows: { pool_id: string; keg_size: string; bin_id: string; qty: number }[]; balances: { customer_id: string; pool_id: string; keg_size: string; qty: number }[] }];
  // The pools this customer holds kegs of are the only ones a return can name.
  const pools = [...new Map(balance.rows.filter(r => r.pool_active && canReturnKegs(r.kegs_out)).map(r => [r.pool_id, { id: r.pool_id, name: r.pool_name }])).values()];
  return (
    <KegBalanceView
      model={toKegBalanceViewProps({
        ...kegBalanceBack(from),
        customer: customer.name,
        kegs: plural(balance.kegs_out, "keg"),
        deposits: `${money(balance.deposit_cents)} deposits held`,
        rows: balance.rows.map((r) => ({
          key: `${r.pool_id}-${r.keg_size}`,
          title: `${r.pool_name} ${SIZE_LABEL[r.keg_size] ?? r.keg_size}`,
          detail: kegCounts(r),
          trailing: money(r.deposit_cents),
          warning: r.mismatch,
          returnBlockedReason: canReturnKegs(r.kegs_out) && !r.pool_active ? KEG_RETURN_POOL_RECOVERY : undefined,
        })),
      })}
      // A row of deposits held with no keg out has nothing to return.
      rowActions={Object.fromEntries(balance.rows.map((r) => [`${r.pool_id}-${r.keg_size}`, canReturnKegs(r.kegs_out) && r.pool_active
        ? <KegEventForm label="Record return" pools={pools} locations={locations} bins={bins} customers={[customer]} stock={fleet.rows} balances={fleet.balances}
          prefill={{ poolId: r.pool_id, kegSize: r.keg_size as KegSize, reason: "returned", customerId }} />
        : null]))}
      footer={E.nav("Keg event history", "This customer's events", "", undefined, `/kegs/history?customer=${customerId}`)}
    />
  );
}

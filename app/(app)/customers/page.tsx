// app/(app)/customers/page.tsx — Customers (screen record): every account
// with its type, state and channel; a name opens Customer detail in a sheet
// over the list (?customer=, customer-sheet.tsx). Add customer opens
// customer-form.tsx. Customer detail owns portal-user invites.
// ?q= narrows list_customers by name or alias, as Catalog's search does.
// ?missingEmail=1 keeps only customers without a portal login email; Admin and
// Sales get a link that turns it on and back off (#2877).
import { z } from "zod";
import { CustomersView } from "@/components/mgr/views/customers";
import { toCustomersViewProps } from "@/lib/mgr/customers-view";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { CustomerForm } from "./customer-form";
import { ListControls } from "@/components/mgr/list-controls";
import { listParams, searchQuery } from "@/lib/mgr/list-params";
import { navTitle } from "@/lib/mgr/nav";
import { CUSTOMER_SHEET_PARAM, sheetId } from "@/lib/mgr/order-sheet";
import { hasAnyRole } from "@/lib/mgr/roles";
import { CustomerSheetFromAddress } from "./customer-sheet";

export const metadata = { title: navTitle("/customers") };

type SaleChannel = { id: string; name: string };
type Customer = { id: string; name: string; alias: string | null; type: string; country: string; state: string | null; payment_terms: string; sale_channels: { name: string } };

const customersParams = z.object({
  q: searchQuery,
  missingEmail: z.string().catch(""),
});

export default async function CustomersPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const given = (await searchParams) ?? {};
  const { params, queryWith, hrefWith } = listParams(customersParams, given);
  const sheet = sheetId(given[CUSTOMER_SHEET_PARAM]);
  const missingPortalEmail = params.missingEmail === "1";
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const [customers, channels] = (await Promise.all([runCommand("list_customers", { missingPortalEmail, q: params.q }, ctx), runCommand("list_sale_channels", {}, ctx)])) as [Customer[], SaleChannel[]];
  // The search form resubmits only q, so it carries ?missingEmail along.
  const keep = Object.fromEntries(queryWith({ q: "" }));
  // list_customers refuses missingPortalEmail to every other role, and a brewery with no customers has nothing to filter.
  const canFilterMissing = hasAnyRole(brewery.roles, ["admin", "sales"]) && (customers.length || params.q || missingPortalEmail);
  const canWrite = brewery.roles.includes("admin") || brewery.roles.includes("pricing_manager");
  return <CustomersView
    model={toCustomersViewProps({ customers, missingPortalEmail, filtered: Boolean(params.q) })}
    createAction={canWrite ? <CustomerForm channels={channels} /> : null}
    search={customers.length || params.q ? <ListControls resultCount={customers.length} search={{ label: "Search customers", value: params.q, keep, path: "/customers" }} /> : undefined}
    toggleMissingHref={canFilterMissing ? hrefWith("/customers", { missingEmail: missingPortalEmail ? "" : "1" }) : undefined}
    linkRows
    backHref="/more"
    sheet={sheet && <CustomerSheetFromAddress id={sheet} />}
  />;
}

// app/(app)/customers/[id]/customer-detail.tsx — the Customer screen's live
// body, shared by the customer page and the customer sheet (../customer-sheet.tsx):
// account details, ship-tos, portal users and invitations, open balance, and links to its
// kegs, orders and invoices. The drawing is CustomerDetailForm (CustomerView).
import { CustomerDetailForm } from "../customer-detail-form";
import { invitationKey, toCustomerViewProps } from "@/lib/mgr/customer-view";
import { canOpen } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { getCustomerPageData } from "../customer-data";
import { InviteForm } from "../../settings/team/invite-form";
import { InvitationActions, InvitedBuyerActions } from "../../settings/team/invitation-actions";
import type { TaxTreatment } from "../customer-form";
import type { CustomerType } from "@/lib/mgr/enums";
import { CUSTOMER_COLUMNS, savedColumns } from "@/lib/mgr/saved-columns";
import { ShipToForm, type ShipToEditData } from "../ship-to-form";
import { DeleteCommandButton } from "../../delete-command-button";
import { DeleteCustomerControl } from "@/components/mgr/views/delete-customer";
import { DeleteShipToControl } from "@/components/mgr/views/delete-ship-to";
import { RevokePortalUserControl } from "@/components/mgr/views/revoke-portal-user";
import type { CustomerInvitation, PortalUser } from "@/lib/commands/invites";
import { shipToAddress } from "@/lib/mgr/ship-to-view";
import { invoicesHref, unpaidBalance, type InvoiceListRecord } from "@/lib/mgr/invoices-view";
import type { HistoryPage, HistoryRow } from "@/lib/mgr/history-page";
import type { Ctx } from "@/lib/commands/registry";

type Customer = { id: string; name: string; alias: string | null; type: CustomerType; country: string; state: string | null; sale_channel_id: string; license_no: string | null; payment_terms: string; tax_treatment: TaxTreatment | null; release_delay_days: number; release_share_pct: number | null; sale_channels: { name: string } };
type ShipTo = ShipToEditData;
type SaleChannel = { id: string; name: string };

/** Every unpaid invoice of the customer, page by page, so the open balance never sums a truncated list. */
async function unpaidInvoices(customerId: string, ctx: Ctx) {
  const rows: InvoiceListRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await runCommand("list_invoices", { customerId, status: "unpaid", limit: 200, cursor }, ctx) as HistoryPage<InvoiceListRecord & HistoryRow>;
    rows.push(...page.rows);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

export async function CustomerDetail({ id }: { id: string }) {
  const { brewery, ctx, snapshot } = await getCustomerPageData(id);
  const isAdmin = brewery.roles.includes("admin");
  const canWrite = isAdmin || brewery.roles.includes("sales");
  const canPrice = isAdmin || brewery.roles.includes("pricing_manager");
  const { customer, shipTos, inUse } = snapshot as { customer: Customer; shipTos: ShipTo[]; inUse?: boolean };
  // Open balance is Admin and Sales only, like the Invoices register's money (#1585).
  const [channels, portalUsers, invitations, unpaid] = (await Promise.all([
    runCommand("list_sale_channels", {}, ctx),
    canWrite ? runCommand("list_customer_users", { customerId: id }, ctx) : [],
    canWrite ? runCommand("list_customer_invitations", { customerId: id }, ctx) : [],
    canWrite ? unpaidInvoices(id, ctx) : null,
  ])) as [SaleChannel[], PortalUser[], CustomerInvitation[], InvoiceListRecord[] | null];
  return <CustomerDetailForm key={customer.id} customerId={customer.id} expected={savedColumns(customer, CUSTOMER_COLUMNS)} canWrite={canWrite} canPrice={canPrice}
    model={toCustomerViewProps({ customer, shipTos, channels, portalUsers, invitations, timeZone: brewery.timeZone, openBalance: unpaid ? unpaidBalance(unpaid) : undefined, backHref: "/customers" })}
    // delete_customer refuses a customer in use, so only an unused one offers Delete.
    deleteAction={isAdmin && inUse === false ? <DeleteCommandButton control={DeleteCustomerControl} command="delete_customer" input={{ customerId: customer.id }} name={customer.name} redirect="/customers" /> : null}
    detail={{
      shipTos: shipTos.map(s => ({
        key: s.id,
        title: `${s.label}${s.is_default ? " · default" : ""}`,
        detail: [shipToAddress(s), s.country === "US" && !s.address1 ? "Street address not recorded" : ""].filter(Boolean).join(" · "),
        action: canWrite ? <ShipToForm key={JSON.stringify(s)} customerId={customer.id} customerCountry={customer.country} customerState={customer.state} shipTo={s} shipTos={shipTos} /> : null,
        // delete_ship_to refuses the default (make another the default first, #1487), so it offers no Delete.
        remove: canWrite && !s.is_default ? <DeleteCommandButton control={DeleteShipToControl} command="delete_ship_to" input={{ shipToId: s.id }} name={s.label} redirect={`/customers/${customer.id}`} /> : null,
      })),
      addShipTo: canWrite ? <ShipToForm customerId={customer.id} customerCountry={customer.country} customerState={customer.state} shipTos={shipTos} /> : null,
      portalUsers: canWrite ? <InviteForm customerId={customer.id} /> : null,
      revokePortalUser: Object.fromEntries(portalUsers.map(u => [u.userId, <DeleteCommandButton key={u.userId} control={RevokePortalUserControl} command="revoke_customer_user" input={{ customerId: customer.id, userId: u.userId }} name={u.email} redirect={`/customers/${customer.id}`} />])),
      // Resend is Admin only (resend_customer_invite, resend_account_invitation); Sales can cancel.
      invitationActions: Object.fromEntries(invitations.map(i => [invitationKey(i), i.userId
        ? <InvitedBuyerActions key={i.userId} customerId={customer.id} userId={i.userId} email={i.email} canResend={isAdmin} />
        : <InvitationActions key={i.inviteId} inviteId={i.inviteId!} email={i.email} canResend={isAdmin} />])),
      kegHref: canOpen(brewery.roles, "/kegs") ? `/kegs/customers/${customer.id}` : undefined,
      ordersHref: canOpen(brewery.roles, "/orders") ? `/orders?customerId=${customer.id}` : undefined,
      invoicesHref: canWrite ? invoicesHref(customer.id, "unpaid") : undefined,
      // canWrite is create_order's roles (admin, sales).
      newOrderHref: canWrite ? `/orders/new?customerId=${customer.id}` : undefined,
    }}
  />;
}

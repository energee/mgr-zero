import { CommandRecovery } from "@/components/mgr/command-recovery";
import { PendingInvitations } from "@/components/mgr/pending-invitations";
// app/(portal)/layout.tsx — chrome for the customer portal: the same
// AppShell as staff, fed the buyer-facing portal manifest (Order · Orders ·
// Invoices · Account) and the customer's account name. Resolves the caller's customer
// account instead of a brewery membership and provides breweryId via the same
// BreweryProvider so lib/commands/client.ts's command() works unmodified. The
// rail's collapsed state round-trips through the sidebar_state cookie exactly
// as in the staff layout. Toaster shows the cart's "Order placed" and "Draft
// saved" messages, which outlive the move to the order's page. A line above the
// page links to Invitations while one waits.
import { getActiveCustomer } from "@/lib/portal";
import { switchCustomer } from "@/app/(auth)/actions";
import { getCustomerMemberships, getRequestIdentity } from "@/lib/auth/request-context";
import { shellInvitationCount } from "@/lib/auth/invite";
import { sidebarOpenFromCookie } from "@/lib/mgr/sidebar-state";
import { BreweryProvider } from "@/lib/brewery-provider";
import { PortalShell } from "@/components/mgr/app-shell";
import { Toaster } from "@/components/ui/sonner";
import { MeSheet, MeSheetActions } from "@/components/mgr/me-sheet";
import { MasqueradeBanner } from "@/components/mgr/masquerade-controls";
import { PortalMeView } from "@/components/mgr/views/portal-me";
import { toPortalMeViewProps } from "@/lib/mgr/portal-me-view";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const [customer, sidebarOpen, identity, memberships, invitations] = await Promise.all([getActiveCustomer(), sidebarOpenFromCookie(), getRequestIdentity(), getCustomerMemberships(), shellInvitationCount()]);
  return (
    <BreweryProvider id={customer.breweryId} actorId={identity!.userId} customerId={customer.customerId}>
      <PortalShell
        brand={customer.customerName}
        sidebarOpen={sidebarOpen}
        banner={identity?.masquerade && <MasqueradeBanner email={identity.email ?? identity.userId} scope={`${customer.customerName} · ${customer.breweryName}`} expiresAt={identity.masquerade.expiresAt} />}
        headerRight={
          <MeSheet>
            <PortalMeView
              model={toPortalMeViewProps({ email: identity?.email ?? "", account: customer.customerName })}
              accounts={memberships.map(m => ({ value: m.customerId, label: `${m.customerName} · ${m.breweryName}` }))}
              activeCustomerId={customer.customerId} switchAction={switchCustomer}
              footer={<MeSheetActions guide="/docs/portal-guide" canMasquerade={identity?.canMasquerade} masquerading={Boolean(identity?.masquerade)} />}
            />
          </MeSheet>
        }
      >
        <CommandRecovery />
        <PendingInvitations count={invitations} />
        {children}
      </PortalShell>
      <Toaster />
    </BreweryProvider>
  );
}

// app/(auth)/no-membership/page.tsx — No membership and Portal staff only
// (screen records). A login on no brewery and no customer sees No brewery yet.
// A staff login on no customer account only lands here from the portal: any
// portal page (the portal layout runs getActiveCustomer in lib/portal.ts) or
// the invoice pay route. So it is told the portal is for customers and offered
// Today. An account with a customer membership is sent
// home instead, so a customer-only login never sees this page. A waiting invitation
// is linked first, as in both shells.
import { getServerEnv } from "@/lib/env/server";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { MasqueradeBanner } from "@/components/mgr/masquerade-controls";
import { endMasquerade } from "../masquerade/actions";
import { redirect } from "next/navigation";
import { EntrySurface } from "@/components/mgr/entry-surface";
import { PendingInvitations } from "@/components/mgr/pending-invitations";
import { shellInvitationCount } from "@/lib/auth/invite";
import { EntryView } from "@/components/mgr/views/entry";
import { noMembershipModel, portalStaffOnlyModel } from "@/lib/mgr/entry-view";
import { getCustomerMemberships, getRequestIdentity, getStaffMemberships } from "@/lib/auth/request-context";
import { logout } from "../actions";

export async function generateMetadata() {
  const staff = (await getStaffMemberships()).length > 0;
  return { title: staff ? portalStaffOnlyModel.title : noMembershipModel.title };
}

export default async function NoMembershipPage() {
  const identity = await getRequestIdentity();
  if (!identity) redirect("/login");
  const createBreweryHref = getServerEnv().dedicated || identity.masquerade ? null : "/create-brewery";
  const memberships = await getStaffMemberships();
  const staff = memberships.length > 0;
  if ((await getCustomerMemberships()).length) redirect(staff ? "/" : "/portal");
  const model = staff ? portalStaffOnlyModel : noMembershipModel;
  return <>
    {identity.masquerade && <div className="sticky top-0 z-40">
      <MasqueradeBanner email={identity.email ?? identity.userId} scope={staff ? memberships.map(m => m.breweryName).join(", ") : "No brewery or customer account"} expiresAt={identity.masquerade.expiresAt} />
    </div>}
    <EntrySurface>
      <PendingInvitations count={await shellInvitationCount()} />
      <EntryView
        model={identity.masquerade ? { ...model, extraPrimary: "Exit switch user" } : model}
        primaryHref={staff ? "/" : createBreweryHref}
        extraAction={identity.masquerade ? endMasquerade : logout}
      />
      {identity.canMasquerade && !identity.masquerade && <Button variant="outline" asChild><Link prefetch={false} href="/masquerade">Switch user</Link></Button>}
    </EntrySurface>
  </>;
}

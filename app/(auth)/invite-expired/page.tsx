// app/(auth)/invite-expired/page.tsx — an invitation that no longer works. `audience` keeps a
// buyer on the portal's sign-in and reset pages; it grants nothing.
import { EntrySurface } from "@/components/mgr/entry-surface";
import { EntryView } from "@/components/mgr/views/entry";
import { inviteAudience } from "@/lib/auth/invite";
import { signInPath } from "@/lib/auth/password";
import { expiredInviteModel } from "@/lib/mgr/entry-view";

export const metadata = { title: expiredInviteModel.title };

export default async function InviteExpiredPage({ searchParams }: { searchParams: Promise<{ audience?: string }> }) {
  const portal = inviteAudience((await searchParams).audience) === "customer";
  return <EntrySurface>
    <EntryView model={expiredInviteModel} primaryHref={portal ? "/reset?portal=1" : "/reset"} secondaryHref={signInPath(portal)} />
  </EntrySurface>;
}

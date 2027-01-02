// app/(auth)/accept/page.tsx — both steps of an emailed invitation. The link opens it without
// `audience`, to offer Accept invitation; that press signs the person in and returns here with
// it, for their name and password.
import { redirect } from "next/navigation";
import { EntryView } from "@/components/mgr/views/entry";
import { EntrySurface } from "@/components/mgr/entry-surface";
import { openInviteModel, toAcceptInviteViewProps } from "@/lib/mgr/entry-view";
import { createRequestAuthContext } from "@/lib/auth/request-context";
import { inviteAudience, inviteExpiredPath, inviteHome, inviteLanding } from "@/lib/auth/invite";
import { openedInvite } from "@/lib/auth/invite-cookie";
import { createServerClient } from "@/lib/supabase/server";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";
import { acceptInvite, openInvite } from "../actions";

export const metadata = { title: "Accept invitation" };

export default async function AcceptPage({ searchParams }: { searchParams: Promise<{ audience?: string; error?: string; name?: string }> }) {
  if (await hasMasquerade()) redirect("/masquerade");
  const { audience: rawAudience, error, name } = await searchParams;
  const joining = inviteAudience(rawAudience);
  const opened = joining ? null : await openedInvite();
  if (opened) return <EntrySurface>
    <EntryView model={{ ...openInviteModel, error: error ? "MGR could not check the invitation. Try again in a few minutes." : undefined }} action={openInvite}
      hidden={<><input type="hidden" name="audience" value={opened.audience} /><input type="hidden" name="code" value={opened.digest} /></>} />
  </EntrySurface>;
  const db = await createServerClient();
  const { data } = await db.auth.getUser();
  const invited = data.user?.user_metadata;
  // Back to the emailed page after its code was used: the session says which invitation it was.
  const audience = joining ?? inviteAudience(invited?.mgr_invite_kind);
  if (!audience || invited?.mgr_invite_kind !== audience) redirect(inviteExpiredPath(audience));
  if (invited.mgr_invite_accepted) redirect(inviteHome(audience));
  const landing = await inviteLanding(createRequestAuthContext(() => Promise.resolve(db)), audience);
  if (!landing) redirect(inviteExpiredPath(audience));

  return <EntrySurface>
    <EntryView model={{ ...toAcceptInviteViewProps(landing.name, landing.roles, landing.email), error: error ? "Enter your name and a password of at least 8 characters." : undefined }}
      action={acceptInvite} defaults={{ name }} hidden={<input type="hidden" name="audience" value={audience} />} />
  </EntrySurface>;
}

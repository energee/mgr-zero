// app/(auth)/accept/page.tsx — both steps of an emailed invitation. With `token_hash` (the link
// as emailed) it only offers Accept invitation; that press signs the person in and returns here
// without it, for their name and password.
import { redirect } from "next/navigation";
import { EntryView } from "@/components/mgr/views/entry";
import { EntrySurface } from "@/components/mgr/entry-surface";
import { openInviteModel, toAcceptInviteViewProps } from "@/lib/mgr/entry-view";
import { createRequestAuthContext } from "@/lib/auth/request-context";
import { inviteAudience, inviteExpiredPath, inviteHome, inviteLanding } from "@/lib/auth/invite";
import { createServerClient } from "@/lib/supabase/server";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";
import { acceptInvite, openInvite } from "../actions";

export const metadata = { title: "Accept invitation" };

export default async function AcceptPage({ searchParams }: { searchParams: Promise<{ audience?: string; token_hash?: string; error?: string; name?: string }> }) {
  if (await hasMasquerade()) redirect("/masquerade");
  const { audience: rawAudience, token_hash: tokenHash, error, name } = await searchParams;
  const audience = inviteAudience(rawAudience);
  if (!audience) redirect(inviteExpiredPath(null));
  if (tokenHash) return <EntrySurface>
    <EntryView model={openInviteModel} action={openInvite}
      hidden={<><input type="hidden" name="audience" value={audience} /><input type="hidden" name="token_hash" value={tokenHash} /></>} />
  </EntrySurface>;
  const db = await createServerClient();
  const { data } = await db.auth.getUser();
  const invited = data.user?.user_metadata;
  if (invited?.mgr_invite_kind !== audience) redirect(inviteExpiredPath(audience));
  if (invited.mgr_invite_accepted) redirect(inviteHome(audience));
  const landing = await inviteLanding(createRequestAuthContext(() => Promise.resolve(db)), audience);
  if (!landing) redirect(inviteExpiredPath(audience));

  return <EntrySurface>
    <EntryView model={{ ...toAcceptInviteViewProps(landing.name, landing.roles), error: error ? "Enter your name and a password of at least 8 characters." : undefined }}
      action={acceptInvite} defaults={{ name }} hidden={<input type="hidden" name="audience" value={audience} />} />
  </EntrySurface>;
}

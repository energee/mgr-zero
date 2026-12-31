import { E } from "@/components/mgr/e";
import type { AccountInvitation } from "@/lib/mgr/account-invitations";
import { sentenceCase } from "@/lib/mgr/labels";
import { invitationWorkflow } from "@/lib/mgr/administration-workflow";

export function AccountInvitationsView({ invitations, action, error, continueHref }: {
  invitations: AccountInvitation[]; action?: (form: FormData) => Promise<void>; error?: string; continueHref?: string;
}) {
  const workflow = invitationWorkflow(invitations.length);
  return <>
    {E.hd("Invitations", undefined, E.help("Accepting gives you access to the brewery or customer account shown. Your password stays the same."))}
    {error && E.note(error, "alert")}
    {/* A staff invitation always carries a role (invite_requests check), so the fallback never shows. */}
    {workflow.state === "invitations_pending" ? invitations.map(invite => <form key={invite.id} action={action}>
      <input type="hidden" name="inviteId" value={invite.id} />
      {E.row(invite.breweryName, invite.kind === "staff" ? `Staff · ${sentenceCase(invite.role ?? "")}` : `Customer · ${invite.customerName}`,
        E.btn("Accept invitation"))}
    </form>) : E.blank(workflow.recovery)}
    {E.link("Continue", continueHref)}
  </>;
}

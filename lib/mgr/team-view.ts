// lib/mgr/team-view.ts — view-model for Team (list_team_members and
// list_pending_invitations). Members still `invited` are drawn as pending invitations.
import type { PendingInvitation, TeamMember } from "@/lib/commands/invites";
import { invitationDetail } from "@/lib/mgr/customer-view";
import { sentenceCase, staffRolesLabel } from "@/lib/mgr/labels";
import { staffInvitationState } from "@/lib/mgr/administration-workflow";

export type TeamRowView = {
  key: string;
  title: string;
  detail: string;
  you?: boolean;
};

/** Settings counts the same people Team shows above Pending invitations. */
export const joinedTeamMembers = (members: TeamMember[]) =>
  members.filter(member => staffInvitationState(member.invited) === "staff_joined");

/** The RPC's name is `Profile name <email>`, or the email alone when no name is
 *  saved (#1659), so the title identifies the account and the detail is only
 *  the roles. */
export function toTeamMemberRow(member: Pick<TeamMember, "userId" | "name" | "roles">, currentUserId?: string): TeamRowView {
  return { key: member.userId, title: member.name, detail: staffRolesLabel(member.roles), you: member.userId === currentUserId };
}

/** One pending invitation: the email, then the role and how the invitation stands. */
export type PendingInvitationRowView = { key: string; email: string; detail: string; expired: boolean };

export type TeamViewModel = {
  backHref?: string;
  rows: TeamRowView[];
  invitations: PendingInvitationRowView[];
};

/** The sent day is the brewery's calendar day, like every timestamp on screen. */
export const toPendingInvitationRows = (invitations: PendingInvitation[], timeZone: string): PendingInvitationRowView[] =>
  invitations.map((i) => ({ key: i.id, email: i.email, detail: `${sentenceCase(i.role)} · ${invitationDetail({ userId: null, sentAt: i.createdAt, expired: i.expired }, timeZone)}`, expired: i.expired }));

/** A new-account invitee is a member who has not signed in yet; Team shows them beside the
 *  existing-account invitations, sent on the day of their last email (always set for an invitee). */
export const toInvitedMemberRows = (members: TeamMember[], timeZone: string): PendingInvitationRowView[] =>
  members.filter((m) => staffInvitationState(m.invited) === "first_sign_in_pending").map((m) => ({ key: m.userId, email: m.email, detail: `${staffRolesLabel(m.roles)} · ${invitationDetail({ userId: m.userId, sentAt: m.invitedAt!, expired: m.inviteExpired }, timeZone)}`, expired: m.inviteExpired }));

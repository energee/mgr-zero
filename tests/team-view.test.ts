// tests/team-view.test.ts — Team's pending-invitation rows (#1204): the email, then
// the invited role and the customer page's words for how the invitation stands (#2782),
// for existing-account invitations and new-account invitees alike.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TeamView } from "@/components/mgr/views/team";
import { joinedTeamMembers, toInvitedMemberRows, toPendingInvitationRows } from "@/lib/mgr/team-view";

it("says an existing account got no email, and when its invitation expired", () => {
  const invitation = { id: "i1", email: "sam@example.com", role: "warehouse" as const, createdAt: "2026-10-22T03:30:00Z", expired: false };
  expect(toPendingInvitationRows([invitation, { ...invitation, id: "i2", expired: true }], "America/New_York")).toEqual([
    { key: "i1", email: "sam@example.com", detail: "Warehouse · Invited Oct 21, 2026 · accepts after signing in, no email sent", expired: false },
    { key: "i2", email: "sam@example.com", detail: "Warehouse · Invitation expired · sent Oct 21, 2026", expired: true },
  ]);
});

it("lists a new-account invitee under pending invitations, not the roster, until they sign in", () => {
  const base = { email: "jeff@example.com", name: "jeff@example.com", roles: ["admin" as const], createdAt: "2026-11-24T14:35:00Z", invited: true, invitedAt: "2026-11-28T14:35:00Z", inviteExpired: false };
  const members = [
    { ...base, userId: "u1" },
    { ...base, userId: "u2", inviteExpired: true },
    { ...base, userId: "u3", email: "sam@example.com", invited: false },
  ];
  expect(joinedTeamMembers(members).map(member => member.email)).toEqual(["sam@example.com"]);
  expect(toInvitedMemberRows(members, "America/New_York")).toEqual([
    { key: "u1", email: "jeff@example.com", detail: "Admin · Invited by email · sent Nov 28, 2026", expired: false },
    { key: "u2", email: "jeff@example.com", detail: "Admin · Invitation expired · sent Nov 28, 2026", expired: true },
  ]);
});

it("marks only an expired invitation as needing attention", () => {
  const html = (expired: boolean) => renderToStaticMarkup(createElement(TeamView, { model: { rows: [], invitations: [{ key: "i1", email: "sam@example.com", detail: "Warehouse", expired }] } }));
  expect(html(true)).toContain("Needs attention");
  expect(html(false)).not.toContain("Needs attention");
});

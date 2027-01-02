import { z } from "zod";
import { email } from "@/lib/mgr/email";
import { definePreTenantCommand, definePreTenantQuery, defineCommand, defineQuery, unwrap, STAFF_ROLES, type StaffRole } from "./registry";

// Metadata is also read by docs tooling; load the server-only Auth boundary only on execution.

defineCommand({
  name: "invite_staff", agentHidden: true,
  description: "Invite a person by email to join this brewery's staff with one role; use update_staff_role to change an existing member's roles",
  compensation: "Reverse with revoke_account_invitation while the invitation is pending, or revoke_staff once the person is a member.",
  input: z.object({ email, role: z.enum(STAFF_ROLES).describe("The role the new member gets") }),
  roles: ["admin"],
  handler: async (ctx, input, execution) => (await import("@/lib/supabase/invites")).inviteStaff(ctx, input, execution),
});

defineCommand({
  name: "invite_customer_user", agentHidden: true,
  description: "Invite a buyer by email to the customer portal for one customer; use revoke_customer_user to end that access",
  compensation: "Reverse with revoke_account_invitation while the invitation is pending, or revoke_customer_user once the buyer has access.",
  input: z.object({ email, customerId: z.string().uuid() }),
  roles: ["admin", "sales"],
  handler: async (ctx, input, execution) => (await import("@/lib/supabase/invites")).inviteCustomerUser(ctx, input, execution),
});

/** `invited`: sent a new-account invitation and never signed in; Team lists them as pending. `invitedAt` is when
 *  its last email went out (null when not `invited`), and `inviteExpired` that its link no longer works. */
export type TeamMember = { userId: string; email: string; name: string; roles: StaffRole[]; createdAt: string; invited: boolean; invitedAt: string | null; inviteExpired: boolean };

defineQuery({
  name: "list_team_members", description: "Staff roster for the brewery: user id, name as `Profile name <email>` (the email alone when no profile name is saved), email, roles, whether they were invited and have not signed in yet, when the invitation was last emailed, and whether its link has expired",
  input: z.object({}), roles: ["admin", "sales", "warehouse"],
  handler: async (ctx): Promise<TeamMember[]> => {
    // A table-returning RPC returns an array, including [] for an empty roster.
    const rows = (await unwrap(ctx.db.rpc("list_team_members", { p_brewery: ctx.breweryId })))!;
    return rows.map((r) => ({ userId: r.user_id, email: r.email, name: r.name, roles: r.roles, createdAt: r.created_at, invited: r.invited, invitedAt: r.invited_at, inviteExpired: r.invite_expired }));
  },
});

defineCommand({
  name: "resend_staff_invite", agentHidden: true,
  description: "Email a new-account staff invitation again (admin), for a member who was invited and has not signed in yet; existing-account invitations use resend_account_invitation",
  compensation: "Nothing to reverse; the earlier email's link stops working. Use revoke_staff to withdraw access.",
  input: z.object({ userId: z.string().uuid() }), roles: ["admin"],
  handler: async (ctx, input) => (await import("@/lib/supabase/invites")).resendStaffInvite(ctx, input.userId),
});

defineCommand({
  name: "update_staff_role", agentHidden: true, description: "Change one member's roles (admin); refused when it would leave the brewery without an admin",
  compensation: "Reverse with update_staff_role and the previous roles.",
  input: z.object({ userId: z.string().uuid(), roles: z.array(z.enum(STAFF_ROLES)).min(1) }), roles: ["admin"],
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_staff_role", { p_brewery: ctx.breweryId, p_user: i.userId, p_roles: i.roles, p_request_id: execution.requestId })),
});

defineCommand({
  name: "revoke_staff", agentHidden: true, description: "End one member's brewery membership (admin); never yourself or the last admin; the sign-in account remains",
  compensation: "Reverse by inviting the person again with invite_staff.",
  input: z.object({ userId: z.string().uuid() }), roles: ["admin"], requiresConfirmation: true,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("revoke_staff", { p_brewery: ctx.breweryId, p_user: i.userId, p_request_id: execution.requestId })),
});

export type PortalUser = { userId: string; email: string; createdAt: string };

defineQuery({
  name: "list_customer_users", description: "One customer's portal users: user id, email and when access was granted",
  input: z.object({ customerId: z.string().uuid() }), roles: ["admin", "sales"],
  handler: async (ctx, i): Promise<PortalUser[]> => {
    const rows = await unwrap(ctx.db.rpc("list_customer_users", { p_brewery: ctx.breweryId, p_customer: i.customerId })) as { user_id: string; email: string; created_at: string }[];
    return rows.map((r) => ({ userId: r.user_id, email: r.email, createdAt: r.created_at }));
  },
});

/** One buyer invitation not yet taken up. A new sign-in has a userId (it is on the customer already, without
 *  having signed in); an existing sign-in has an inviteId to accept. */
export type CustomerInvitation = { userId: string | null; inviteId: string | null; email: string; sentAt: string; expired: boolean };

defineQuery({
  name: "list_customer_invitations", description: "One customer's open buyer invitations: email, when sent and whether expired. A new sign-in has userId (see resend_customer_invite); an existing sign-in has inviteId (see resend_account_invitation)",
  input: z.object({ customerId: z.string().uuid() }), roles: ["admin", "sales"],
  handler: async (ctx, i): Promise<CustomerInvitation[]> => {
    const rows = (await unwrap(ctx.db.rpc("list_customer_invitations", { p_brewery: ctx.breweryId, p_customer: i.customerId })))!;
    return rows.map((r) => ({ userId: r.user_id, inviteId: r.invite_id, email: r.email, sentAt: r.sent_at, expired: r.expired }));
  },
});

defineCommand({
  name: "resend_customer_invite", agentHidden: true,
  description: "Email a new-account buyer invitation again (admin), for a buyer of this customer who has not signed in yet; existing-account invitations use resend_account_invitation",
  compensation: "Nothing to reverse; the earlier email's link stops working. Use revoke_customer_user to withdraw access.",
  input: z.object({ customerId: z.string().uuid(), userId: z.string().uuid() }), roles: ["admin"],
  handler: async (ctx, input) => (await import("@/lib/supabase/invites")).resendCustomerInvite(ctx, input),
});

defineCommand({
  name: "revoke_customer_user", agentHidden: true, description: "End one buyer's portal access to a customer (admin or sales); the sign-in account remains",
  compensation: "Reverse by inviting the buyer again with invite_customer_user.",
  input: z.object({ customerId: z.string().uuid(), userId: z.string().uuid() }), roles: ["admin", "sales"], requiresConfirmation: true,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("revoke_customer_user", { p_brewery: ctx.breweryId, p_customer: i.customerId, p_user: i.userId, p_request_id: execution.requestId })),
});

definePreTenantQuery({
  name: "list_my_invitations", description: "List pending invitations for this signed-in account.",
  input: z.object({}), handler: ctx => unwrap(ctx.db.rpc("list_my_invitations")),
});
definePreTenantCommand({
  name: "accept_account_invitation", description: "Consent to join the brewery or customer account in an invitation.",
  compensation: "An admin reverses it with revoke_staff or revoke_customer_user.",
  input: z.object({ inviteId: z.uuid() }),
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("accept_account_invitation", {
    p_invite: input.inviteId, p_request_id: execution.requestId,
  })),
});

export type PendingInvitation = { id: string; email: string; role: StaffRole; createdAt: string; expired: boolean };

defineQuery({
  name: "list_pending_invitations", description: "Staff invitations an existing account has not yet accepted (admin): invite id, email, role, when it was sent and whether it expired",
  input: z.object({}), roles: ["admin"],
  handler: async (ctx): Promise<PendingInvitation[]> => {
    const rows = (await unwrap(ctx.db.rpc("list_pending_invitations", { p_brewery: ctx.breweryId })))!;
    return rows.map((r) => ({ id: r.id, email: r.email, role: r.role, createdAt: r.created_at, expired: r.expired }));
  },
});

defineCommand({
  name: "resend_account_invitation", agentHidden: true, description: "Resend a pending existing-account invitation with the same role (admin); the old invitation can no longer be accepted",
  compensation: "Cannot be undone; the old invitation stays dead, and revoke_account_invitation withdraws the new one.",
  roles: ["admin"], input: z.object({ inviteId: z.uuid() }),
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("resend_account_invitation", {
    p_brewery: ctx.breweryId, p_invite: input.inviteId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "revoke_account_invitation", agentHidden: true, description: "Revoke a pending existing-account invitation so it can no longer be accepted; use resend_account_invitation to replace it with a new one.",
  compensation: "Cannot be undone; send a new invitation with invite_staff or invite_customer_user.",
  roles: ["admin", "sales"], input: z.object({ inviteId: z.uuid() }),
  handler: (ctx, input, execution) => unwrap(ctx.db.rpc("revoke_account_invitation", {
    p_brewery: ctx.breweryId, p_invite: input.inviteId, p_request_id: execution.requestId,
  })),
});

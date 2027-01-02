// tests/pending-invitations.test.ts — #1204: Team lists the brewery's pending
// (not yet accepted) staff invitations to admins. Resend renews one with the
// same role and retires the old one; Cancel revokes it. Either way the old
// invitation can no longer be accepted. The customer page lists a buyer's
// invitations the same way, expired ones included.
import { describe, expect, it } from "vitest";
import "@/lib/commands/all";
import { runCommand, type PreTenantCtx } from "@/lib/commands/registry";
import type { CustomerInvitation, PendingInvitation, TeamMember } from "@/lib/commands/invites";
import { asUser, makeBrewery, makeCustomerUser, makeStaff, makeStaffCtx, seedCustomer, sql } from "./helpers";

const execution = () => ({ requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() });

async function invited(role: "sales" | "brewer" = "sales") {
  const inviter = await makeStaffCtx((await makeBrewery()).id);
  const recipient = await makeStaff((await makeBrewery()).id);
  const recipientCtx: PreTenantCtx = { db: await asUser(recipient.email), userId: recipient.id, breweryId: null, roles: [] };
  const { inviteId } = await runCommand("invite_staff", { email: recipient.email, role }, inviter) as { inviteId: string };
  const pending = () => runCommand("list_pending_invitations", {}, inviter) as Promise<PendingInvitation[]>;
  return { inviter, recipient, recipientCtx, inviteId, pending };
}

describe("pending invitations", () => {
  it("lists only this brewery's unaccepted staff invitations, to admins only", async () => {
    const { inviter, recipient, recipientCtx, inviteId, pending } = await invited("brewer");
    const buyer = await makeStaff((await makeBrewery()).id);
    const customer = await seedCustomer(inviter.breweryId);
    await runCommand("invite_customer_user", { email: buyer.email, customerId: customer.customerId }, inviter);
    const rows = await pending();
    expect(rows).toEqual([{ id: inviteId, email: recipient.email.toLowerCase(), role: "brewer", createdAt: expect.any(String), expired: false }]);
    expect(Number.isNaN(Date.parse(rows[0].createdAt))).toBe(false);

    const sales = await makeStaffCtx(inviter.breweryId, "sales");
    await expect(runCommand("list_pending_invitations", {}, sales)).rejects.toThrow(/permission denied/);
    // The definer RPC is granted to authenticated, so it applies the same rule.
    expect((await sales.db.rpc("list_pending_invitations", { p_brewery: inviter.breweryId })).data).toEqual([]);
    const other = await makeStaffCtx((await makeBrewery()).id);
    expect(await runCommand("list_pending_invitations", {}, other)).toEqual([]);

    await runCommand("accept_account_invitation", { inviteId }, recipientCtx);
    expect(await pending()).toEqual([]);
  });

  it("resends with the same role; only the new invitation can be accepted", async () => {
    const { inviter, recipient, recipientCtx, inviteId, pending } = await invited();
    const sales = await makeStaffCtx(inviter.breweryId, "sales");
    await expect(runCommand("resend_account_invitation", { inviteId }, sales)).rejects.toThrow(/permission denied/);

    const ex = execution();
    const resent = await runCommand("resend_account_invitation", { inviteId }, inviter, ex) as { inviteId: string };
    expect(resent.inviteId).not.toBe(inviteId);
    expect(await runCommand("resend_account_invitation", { inviteId }, inviter, ex)).toEqual(resent);
    expect(await pending()).toEqual([{ id: resent.inviteId, email: recipient.email.toLowerCase(), role: "sales", createdAt: expect.any(String), expired: false }]);

    await expect(runCommand("accept_account_invitation", { inviteId }, recipientCtx)).rejects.toThrow(/expired or revoked/);
    expect(await runCommand("accept_account_invitation", { inviteId: resent.inviteId }, recipientCtx)).toMatchObject({ breweryId: inviter.breweryId });
    await expect(runCommand("resend_account_invitation", { inviteId: resent.inviteId }, inviter)).rejects.toThrow(/not pending/);
  });

  it("keeps an expired invitation listed until it is resent, which can be accepted (#2782)", async () => {
    const { inviter, recipientCtx, inviteId, pending } = await invited("brewer");
    sql(`update private.invite_requests set consent_expires_at = now() where id = '${inviteId}'`);
    expect(await pending()).toMatchObject([{ id: inviteId, expired: true }]);
    expect(await runCommand("list_my_invitations", {}, recipientCtx)).toEqual([]);
    await expect(runCommand("accept_account_invitation", { inviteId }, recipientCtx)).rejects.toThrow(/expired or revoked/);

    const resent = await runCommand("resend_account_invitation", { inviteId }, inviter) as { inviteId: string };
    expect(await pending()).toMatchObject([{ id: resent.inviteId, expired: false }]);
    await runCommand("accept_account_invitation", { inviteId: resent.inviteId }, recipientCtx);
    expect(await pending()).toEqual([]);
  });

  it("marks a new person's emailed invitation expired after a day, until Resend (#2782)", async () => {
    const inviter = await makeStaffCtx((await makeBrewery()).id);
    const { userId } = await runCommand("invite_staff", { email: `${crypto.randomUUID()}@test.local`, role: "warehouse" }, inviter) as { userId: string };
    const member = async () => (await runCommand("list_team_members", {}, inviter) as TeamMember[]).find(row => row.userId === userId)!;
    expect(await member()).toMatchObject({ invited: true, inviteExpired: false });
    sql(`update auth.users set invited_at = now() - interval '25 hours' where id = '${userId}'`);
    const stale = await member();
    expect(stale).toMatchObject({ invited: true, inviteExpired: true });
    await runCommand("resend_staff_invite", { userId }, inviter);
    const fresh = await member();
    expect(fresh).toMatchObject({ invited: true, inviteExpired: false });
    expect(Date.parse(fresh.invitedAt!) - Date.parse(stale.invitedAt!)).toBeGreaterThan(24 * 3600_000);
    // Someone who has joined is a member however old the invitation is.
    sql(`update auth.users set last_sign_in_at = now(), invited_at = now() - interval '25 hours' where id = '${userId}'`);
    expect(await member()).toMatchObject({ invited: false, invitedAt: null, inviteExpired: false });
  });

  it("cancel revokes the invitation so accepting it is refused", async () => {
    const { inviter, recipientCtx, inviteId, pending } = await invited();
    await runCommand("revoke_account_invitation", { inviteId }, inviter);
    expect(await pending()).toEqual([]);
    await expect(runCommand("accept_account_invitation", { inviteId }, recipientCtx)).rejects.toThrow(/expired or revoked/);
    expect(await runCommand("list_my_invitations", {}, recipientCtx)).toEqual([]);
  });
});

describe("a customer's buyer invitations", () => {
  const address = () => `${crypto.randomUUID()}@test.local`;
  async function setup() {
    const brewery = await makeBrewery();
    const [admin, sales, { customerId }] = [await makeStaffCtx(brewery.id), await makeStaffCtx(brewery.id, "sales"), await seedCustomer(brewery.id)];
    const list = (ctx = admin) => runCommand("list_customer_invitations", { customerId }, ctx) as Promise<CustomerInvitation[]>;
    return { brewery, admin, sales, customerId, list };
  }

  it("lists a new sign-in until its first sign-in, and marks it expired after a day", async () => {
    const { admin, sales, customerId, list } = await setup();
    await makeCustomerUser(customerId); // a buyer who has access is not an invitation
    const email = address();
    const { userId } = await runCommand("invite_customer_user", { email, customerId }, sales) as { userId: string };
    expect(await list(sales)).toEqual([{ userId, inviteId: null, email, sentAt: expect.any(String), expired: false }]);
    sql(`update auth.users set invited_at = now() - interval '25 hours' where id = '${userId}'`);
    expect(await list()).toMatchObject([{ userId, expired: true }]);

    expect(await runCommand("resend_customer_invite", { customerId, userId }, admin)).toEqual({ userId });
    expect(await list()).toMatchObject([{ userId, expired: false }]);
    // A buyer who confirmed the address without signing in cannot be invited again; Auth refuses.
    sql(`update auth.users set email_confirmed_at = now() where id = '${userId}'`);
    await expect(runCommand("resend_customer_invite", { customerId, userId }, admin)).rejects.toThrow(/Forgot password/);
    sql(`update auth.users set last_sign_in_at = now() where id = '${userId}'`);
    expect(await list()).toEqual([]);
    await expect(runCommand("resend_customer_invite", { customerId, userId }, admin)).rejects.toThrow(/no pending invitation/);
  });

  it("lists an existing sign-in's invitation, and an expired one can be resent and accepted", async () => {
    const { admin, customerId, list } = await setup();
    const buyer = await makeStaff((await makeBrewery()).id);
    const { inviteId } = await runCommand("invite_customer_user", { email: buyer.email, customerId }, admin) as { inviteId: string };
    expect(await list()).toEqual([{ userId: null, inviteId, email: buyer.email.toLowerCase(), sentAt: expect.any(String), expired: false }]);
    sql(`update private.invite_requests set consent_expires_at = now() where id = '${inviteId}'`);
    expect(await list()).toMatchObject([{ inviteId, expired: true }]);

    const resent = await runCommand("resend_account_invitation", { inviteId }, admin) as { inviteId: string };
    expect(await list()).toMatchObject([{ inviteId: resent.inviteId, expired: false }]);
    const buyerCtx: PreTenantCtx = { db: await asUser(buyer.email), userId: buyer.id, breweryId: null, roles: [] };
    await runCommand("accept_account_invitation", { inviteId: resent.inviteId }, buyerCtx);
    expect(await list()).toEqual([]);
  });

  it("shows nothing to other roles, other breweries or another customer", async () => {
    const { brewery, admin, customerId } = await setup();
    const email = address();
    const { userId } = await runCommand("invite_customer_user", { email, customerId }, admin) as { userId: string };
    const other = await setup();
    expect(await other.list()).toEqual([]);
    // Another brewery naming this customer, under its own brewery or this one.
    expect(await runCommand("list_customer_invitations", { customerId }, other.admin)).toEqual([]);
    expect((await other.admin.db.rpc("list_customer_invitations", { p_brewery: brewery.id, p_customer: customerId })).data).toEqual([]);
    const warehouse = await makeStaffCtx(brewery.id, "warehouse");
    await expect(runCommand("list_customer_invitations", { customerId }, warehouse)).rejects.toThrow(/permission denied/);
    expect((await warehouse.db.rpc("list_customer_invitations", { p_brewery: brewery.id, p_customer: customerId })).data).toEqual([]);

    // A resend reaches only an open invitation of the named customer, in the caller's own brewery.
    const sent = sql(`select invited_at from auth.users where id = '${userId}'`)[0];
    const second = await seedCustomer(brewery.id, { name: "Second account" });
    await expect(runCommand("resend_customer_invite", { customerId, userId }, other.admin)).rejects.toThrow(/no pending invitation/);
    await expect(runCommand("resend_customer_invite", { customerId: second.customerId, userId }, admin)).rejects.toThrow(/no pending invitation/);
    await expect(runCommand("resend_customer_invite", { customerId, userId }, await makeStaffCtx(brewery.id, "sales"))).rejects.toThrow(/permission denied/);
    expect(sql(`select invited_at from auth.users where id = '${userId}'`)[0]).toBe(sent);
  });

  it("does not offer another brewery's new sign-in for a resend", async () => {
    const first = await setup(), second = await setup();
    const email = address();
    await runCommand("invite_customer_user", { email, customerId: first.customerId }, first.admin);
    // The account exists now, so the second brewery's invitation waits for consent and names no user.
    await runCommand("invite_customer_user", { email, customerId: second.customerId }, second.admin);
    expect(await second.list()).toEqual([{ userId: null, inviteId: expect.any(String), email, sentAt: expect.any(String), expired: false }]);
  });
});

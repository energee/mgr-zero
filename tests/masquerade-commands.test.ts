import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  _clearRegistry, canRun, CommandError, defineCommand, definePreTenantCommand,
  definePreTenantQuery, defineQuery, previewCommand, runCommand,
  type CommandExecution, type Ctx, type PreTenantCtx,
} from "@/lib/commands/registry";

const auth = vi.hoisted(() => ({
  identity: { userId: "00000000-0000-4000-8000-000000000002" } as {
    userId: string; masquerade?: { operatorId: string; expiresAt: string };
  },
  staff: true,
  db: {} as Ctx["db"],
  scopedDb: {} as Ctx["db"],
}));
vi.mock("@/lib/portal", () => ({ pickedCustomerId: async () => undefined }));
vi.mock("@/lib/auth/request-context", () => {
  const request = () => ({
    getIdentity: async () => auth.identity,
    getSupabaseClient: async () => auth.db,
    getScopedSupabaseClient: async () => auth.scopedDb,
    getStaffRoles: async () => auth.staff ? ["sales"] : null,
    getCustomerMembership: async () => ({ customerId: "00000000-0000-4000-8000-000000000004" }),
  });
  return {
    createRequestAuthContext: request,
    getRequestAuthContext: request,
    staffRolesAt: async () => ["sales"],
  };
});

import { buildRouteContext, ctxForBearer } from "@/lib/commands/context";

const USER = "00000000-0000-4000-8000-000000000002";
const OPERATOR = "00000000-0000-4000-8000-000000000003";
const BREWERY = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-17T12:00:00Z");
const liveSession = { operatorId: OPERATOR, expiresAt: "2026-12-17T12:30:00Z" };
const execution: CommandExecution = {
  requestId: "00000000-0000-4000-8000-000000000005",
  correlationId: "00000000-0000-4000-8000-000000000006", origin: "ui",
};

// These are registry-boundary unit tests: no provider or database is contacted.
function caller() {
  const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
  const ctx: Ctx = {
    db: { rpc } as unknown as Ctx["db"], userId: USER, breweryId: BREWERY,
    roles: ["admin"], masquerade: liveSession,
  };
  return { ctx, rpc };
}

beforeEach(() => {
  _clearRegistry();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  auth.identity = { userId: USER, masquerade: liveSession };
  auth.staff = true;
});
afterEach(() => { vi.useRealTimers(); });

describe("masquerade command permissions", () => {
  it.each([
    "invite_staff", "invite_customer_user", "resend_staff_invite", "resend_customer_invite", "update_staff_role",
    "revoke_staff", "revoke_customer_user", "resend_account_invitation", "revoke_account_invitation",
    "connect_qbo", "disconnect_qbo", "connect_square", "disconnect_square",
    "begin_chat_installation", "begin_chat_reauthorization", "disable_chat_installation",
    "disconnect_chat_installation", "set_slack_bot_settings", "set_brewery_typesafe_key",
    "set_brewery_suggestions_enabled", "set_brewery_agents_enabled", "approve_agent_proposal",
    "decline_agent_proposal", "consume_chat_link_proof", "unlink_chat_user", "set_notification_destination",
  ])("refuses %s before auditing or invoking its handler", async name => {
    const handler = vi.fn().mockResolvedValue("changed");
    defineCommand({ name, input: z.object({}), roles: ["admin"], handler });
    const { ctx, rpc } = caller();
    expect(canRun(ctx, name)).toBe(false);
    await expect(runCommand(name, {}, ctx, execution)).rejects.toMatchObject({ status: 403, code: "permission_denied" });
    expect(handler).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    const ownSession: Ctx = { ...ctx, masquerade: undefined };
    expect(canRun(ownSession, name)).toBe(true);
    await expect(runCommand(name, {}, ownSession, execution)).resolves.toBe("changed");
  });

  it.each(["provision_brewery", "accept_account_invitation"] as const)("refuses pretenant %s", async name => {
    const handler = vi.fn().mockResolvedValue("joined");
    definePreTenantCommand({ name, description: "Join a workspace", input: z.object({}), handler });
    const { ctx, rpc } = caller();
    const pretenant: PreTenantCtx = { ...ctx, breweryId: null, roles: [] };
    expect(canRun(pretenant, name)).toBe(false);
    await expect(runCommand(name, {}, pretenant, execution)).rejects.toMatchObject({ status: 403 });
    expect(handler).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("preserves selected roles, ordinary writes, and connection/roster reads", async () => {
    const { ctx, rpc } = caller();
    for (const name of ["get_qbo_connection", "list_team_members"]) {
      defineQuery({ name, input: z.object({}), roles: ["admin"], handler: async current => current.userId });
      expect(canRun(ctx, name)).toBe(true);
      await expect(runCommand(name, {}, ctx)).resolves.toBe(USER);
    }
    defineCommand({ name: "create_order", input: z.object({}), roles: ["sales"], handler: async () => "order" });
    expect(canRun(ctx, "create_order")).toBe(false);
    await expect(runCommand("create_order", {}, ctx, execution)).rejects.toMatchObject({ status: 403 });
    const sales: Ctx = { ...ctx, roles: ["sales"] };
    await expect(runCommand("create_order", {}, sales, execution)).resolves.toBe("order");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("preserves portal isolation and pretenant reads", async () => {
    const { ctx, rpc } = caller();
    defineCommand({ name: "portal_create_order", input: z.object({}), roles: "customer", handler: async current => current.customerId });
    definePreTenantQuery({ name: "list_my_invitations", description: "Pending invitations", input: z.object({}), handler: async current => current.userId });
    const buyer: Ctx = { ...ctx, roles: ["customer"], customerId: "buyer" };
    await expect(runCommand("portal_create_order", {}, buyer, execution)).resolves.toBe("buyer");
    expect(canRun(ctx, "portal_create_order")).toBe(false);
    expect(canRun({ ...buyer, roles: ["customer", "admin"] }, "portal_create_order")).toBe(false);
    const pretenant: PreTenantCtx = { ...ctx, breweryId: null, roles: [] };
    await expect(runCommand("list_my_invitations", {}, pretenant)).resolves.toBe(USER);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each(["2026-12-17T11:59:59Z", "2026-12-17T12:00:00Z", "invalid"])("refuses writes, reads and previews with deadline %s", async expiresAt => {
    const handler = vi.fn().mockResolvedValue("changed");
    const preview = vi.fn().mockResolvedValue({ effects: [], warnings: [], version: null });
    defineCommand({ name: "record_movement", input: z.object({}), roles: ["admin"], requiresConfirmation: true, preview, handler });
    defineQuery({ name: "get_on_hand", input: z.object({}), roles: ["admin"], handler });
    const { ctx, rpc } = caller();
    ctx.masquerade = { ...liveSession, expiresAt };
    for (const name of ["record_movement", "get_on_hand"]) {
      expect(canRun(ctx, name)).toBe(false);
      await expect(runCommand(name, {}, ctx, execution)).rejects.toMatchObject({ status: 409, code: "context_changed" });
    }
    await expect(previewCommand("record_movement", {}, ctx, "conversation")).resolves.toMatchObject({ allowed: false });
    expect(handler).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a masquerade context that still acts as its operator", async () => {
    const handler = vi.fn().mockResolvedValue("changed");
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler });
    const { ctx, rpc } = caller();
    ctx.userId = OPERATOR;
    expect(canRun(ctx, "create_order")).toBe(false);
    await expect(runCommand("create_order", {}, ctx, execution)).rejects.toMatchObject({ code: "context_changed" });
    expect(handler).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects nested sensitive operations without their side effects", async () => {
    const sensitive = vi.fn().mockResolvedValue("linked");
    defineCommand({ name: "consume_chat_link_proof", input: z.object({}), roles: ["admin"], handler: sensitive });
    defineCommand({ name: "composed_write", input: z.object({}), roles: ["admin"], handler: current => runCommand("consume_chat_link_proof", {}, current, execution) });
    const { ctx, rpc } = caller();
    await expect(runCommand("composed_write", {}, ctx, execution)).rejects.toMatchObject({ status: 403 });
    expect(sensitive).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("audit_masquerade_command", { p_name: "composed_write", p_request_id: execution.requestId, p_brewery: BREWERY });
  });
});

describe("masquerade write audit gate", () => {
  it("awaits successful auditing before any write side effects", async () => {
    const { ctx, rpc } = caller();
    const audit = Promise.withResolvers<{ data: boolean; error: null }>();
    rpc.mockReturnValue(audit.promise);
    const handler = vi.fn().mockResolvedValue("order");
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler });
    const pending = runCommand("create_order", {}, ctx, execution);
    expect(rpc).toHaveBeenCalledWith("audit_masquerade_command", { p_name: "create_order", p_request_id: execution.requestId, p_brewery: BREWERY });
    expect(handler).not.toHaveBeenCalled();
    audit.resolve({ data: true, error: null });
    await expect(pending).resolves.toBe("order");
    expect(handler).toHaveBeenCalledWith(ctx, {}, execution);
  });

  it.each([false, null, "true", 1])("fails closed when audit returns %s instead of true", async data => {
    const { ctx, rpc } = caller();
    rpc.mockResolvedValue({ data, error: null });
    const handler = vi.fn().mockResolvedValue("changed");
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler });
    await expect(runCommand("create_order", {}, ctx, execution)).rejects.toMatchObject({ status: 409, code: "context_changed" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("fails closed on database and transport audit errors", async () => {
    const { ctx, rpc } = caller();
    const handler = vi.fn().mockResolvedValue("changed");
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      rpc.mockResolvedValueOnce({ data: true, error: { code: "42501", message: "invalid session" } });
      await expect(runCommand("create_order", {}, ctx, execution)).rejects.toMatchObject({ status: 403 });
      rpc.mockRejectedValueOnce(new Error("offline"));
      await expect(runCommand("create_order", {}, ctx, execution)).rejects.toThrow("offline");
      expect(handler).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("refuses a session that expires while the audit request is in flight", async () => {
    const { ctx, rpc } = caller();
    rpc.mockImplementation(async () => {
      vi.setSystemTime(new Date(liveSession.expiresAt));
      return { data: true, error: null };
    });
    const handler = vi.fn().mockResolvedValue("changed");
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler });
    await expect(runCommand("create_order", {}, ctx, execution)).rejects.toMatchObject({ code: "context_changed" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("audits handler failures and repeated attempts using the original request id", async () => {
    const { ctx, rpc } = caller();
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler: async () => { throw new CommandError("Cannot submit"); } });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(runCommand("create_order", {}, ctx, execution)).rejects.toThrow("Cannot submit");
    }
    expect(rpc.mock.calls).toEqual(Array.from({ length: 2 }, () => ["audit_masquerade_command", {
      p_name: "create_order", p_request_id: execution.requestId, p_brewery: BREWERY,
    }]));
  });

  it("uses generated execution metadata for internal command calls", async () => {
    const { ctx, rpc } = caller();
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler: async (_ctx, _input, current) => current.requestId });
    const requestId = await runCommand("create_order", {}, ctx);
    expect(requestId).toEqual(expect.any(String));
    expect(rpc).toHaveBeenCalledWith("audit_masquerade_command", { p_name: "create_order", p_request_id: requestId, p_brewery: BREWERY });
  });

  it("does not audit ordinary sessions or change agent command restrictions", async () => {
    const { ctx, rpc } = caller();
    const ownSession: Ctx = { ...ctx, masquerade: undefined };
    defineCommand({ name: "create_order", input: z.object({}), roles: ["admin"], handler: async () => "order" });
    defineQuery({ name: "get_on_hand", input: z.object({}), roles: ["admin"], handler: async () => "stock" });
    await expect(runCommand("create_order", {}, ownSession, execution)).resolves.toBe("order");
    const agent: Ctx = { ...ownSession, agent: { clientId: "client" } };
    await expect(runCommand("create_order", {}, agent, execution)).rejects.toMatchObject({ code: "agent_not_allowed" });
    await expect(runCommand("get_on_hand", {}, agent)).resolves.toBe("stock");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("cookie command identity metadata", () => {
  it.each([
    { scope: "staff", staff: true, breweryId: BREWERY, roles: ["sales"] },
    { scope: "customer", staff: false, breweryId: BREWERY, roles: ["customer"] },
    { scope: "pretenant", staff: true, breweryId: undefined, roles: [] },
  ])("propagates masquerade into $scope cookie contexts", async ({ staff, breweryId, roles }) => {
    auth.staff = staff;
    const ctx = await buildRouteContext(breweryId);
    expect(ctx.masquerade).toEqual(liveSession);
    expect(ctx.userId).toBe(USER);
    expect(ctx.db).toBe(auth.scopedDb);
    expect(ctx.roles).toEqual(roles);
  });

  it("leaves ordinary cookie and bearer contexts unmarked", async () => {
    auth.identity = { userId: USER };
    expect((await buildRouteContext(BREWERY)).masquerade).toBeUndefined();
    auth.identity = { userId: USER, masquerade: liveSession };
    expect((await ctxForBearer(auth.db, USER, BREWERY)).masquerade).toBeUndefined();
  });
});

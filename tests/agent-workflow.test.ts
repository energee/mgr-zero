import { describe, expect, it } from "vitest";
import "@/lib/commands/all";
import { describeOperation, operationsFor, refuseUnknownFields } from "@/lib/agent/operations";
import { boundToolResult } from "@/lib/chat/agent";
import type { Ctx } from "@/lib/commands/registry";

const ctx = (roles: Ctx["roles"], external = true) => ({
  roles, userId: "person", breweryId: "brewery", agent: external ? { clientId: "test" } : undefined,
} as Ctx);
const order = {
  order: { id: "o", kind: "wholesale", status: "picked", needs_restock: true },
  lines: [{ qty_picked: 3 }], events: [], shipment: null,
};

describe("record-specific guidance", () => {
  it("offers recovery for an unavailable Square menu only to authorized readers", () => {
    const menu = (roles: Ctx["roles"]) => boundToolResult(null, { name: "get_pos_menu", ctx: ctx(roles) }).workflow;
    expect(menu(["warehouse"])).toMatchObject({ state: "unavailable", attention: ["menu_unavailable"] });
    expect(menu(["sales"])).toBeUndefined();
    expect(boundToolResult(null, { name: "get_chat_link_intent", ctx: ctx(["admin"]) }).workflow).toBeUndefined();
  });

  it("keeps the original read, separates put-back from shipment, and never grants a direct write", () => {
    const result = boundToolResult(order, { name: "get_order", ctx: ctx(["warehouse"]) });
    expect(result.data).toBe(order);
    expect(result.workflow?.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ command: "confirm_restock", mode: "propose" }),
      expect.objectContaining({ command: "ship_order", blockedBy: "restock_pending", mode: "blocked" }),
    ]));
  });

  it("does not suggest warehouse commands to sales, but respects a second role", () => {
    const read = (roles: Ctx["roles"]) => boundToolResult(order, { name: "get_order", ctx: ctx(roles) }).workflow;
    expect(read(["sales"])?.attention).toContain("restock_pending");
    expect(JSON.stringify(read(["sales"]))).not.toMatch(/ship_order|confirm_restock/);
    expect(read(["sales", "warehouse"])?.actions?.some(a => a.command === "confirm_restock")).toBe(true);
  });

  it("tells Ask MGR to hand off non-previewable work to the app", () => {
    const result = boundToolResult(order, { name: "get_order", ctx: ctx(["warehouse"], false) });
    expect(result.workflow?.actions).toContainEqual(expect.objectContaining({ mode: "in_app", label: "Put back" }));
    expect(JSON.stringify(result.workflow)).not.toContain("confirm_restock");
  });

  it("summarizes a queue without turning its first record into a proposed write", () => {
    const query = { name: "get_today", ctx: ctx(["warehouse"]) };
    expect(boundToolResult([], query).workflow).toEqual({ state: "nothing_waiting", actions: [] });
    const items = ["pick_due", "restock_due"].map(reason => ({ subjectType: "order", reason }));
    expect(boundToolResult(items, query).workflow).toMatchObject({
      state: "work_due", attention: ["pick_due", "restock_due"],
      actions: [{ mode: "read", command: "get_order" }],
    });
  });

  it("offers only an authorized brew-record read before reconciling pending ingredients", () => {
    const items = [{ subjectType: "brew_record", reason: "ingredients_pending" }];
    for (const roles of [["admin"], ["brewer"], ["sales", "brewer"]] as Ctx["roles"][]) {
      expect(boundToolResult(items, { name: "get_today", ctx: ctx(roles) }).workflow).toMatchObject({
        state: "work_due", attention: ["ingredients_pending"],
        actions: [{ mode: "read", command: "get_brew_record", label: "Review brew record" }],
      });
    }
    for (const roles of [["sales"], ["warehouse"], ["taproom"]] as Ctx["roles"][]) {
      expect(boundToolResult(items, { name: "get_today", ctx: ctx(roles) }).workflow?.actions).toEqual([]);
    }
  });

  it("does not promise approval for a hidden operation or a permission the person lost", () => {
    const read = (command: string, roles: Ctx["roles"]) => boundToolResult({ command, status: "pending" },
      { name: "get_proposal_status", ctx: ctx(roles) }).workflow;
    expect(read("update_staff_role", ["admin"])?.attention).toEqual(["proposal_unavailable"]);
    expect(read("ship_order", ["sales"])?.attention).toEqual(["proposal_role_required"]);
    expect(read("ship_order", ["sales", "warehouse"])?.attention).toEqual(["human_approval_required"]);
  });

  it("distinguishes human consent from a completed proposal", () => {
    const result = boundToolResult({ status: "approved" }, { name: "get_proposal_status", ctx: ctx(["admin"]) });
    expect(result.workflow?.attention).toContain("proposal_outcome_unknown");
    expect(result.workflow?.actions).toMatchObject([{ mode: "read", command: "get_proposal_status" }]);
  });

  it("distinguishes an unwritten recipe, the current copy and an earlier immutable copy", () => {
    const read = (version: number | null, versions: number[]) => boundToolResult({
      recipe: { id: "recipe" }, version: version === null ? null : { version }, versions,
    }, { name: "get_recipe", ctx: ctx(["brewer"]) }).workflow;
    expect(read(null, [])?.actions).toContainEqual(expect.objectContaining({ command: "schedule_batch", mode: "blocked", blockedBy: "recipe_version_required" }));
    expect(read(2, [2, 1])?.actions).toContainEqual(expect.objectContaining({ command: "schedule_batch", mode: "propose" }));
    expect(read(1, [2, 1])?.actions).toEqual([expect.objectContaining({ command: "get_recipe", mode: "read" })]);
    // schedule_batch refuses a recipe that starts from a base, so it is not offered.
    const final = boundToolResult({ recipe: { id: "recipe" }, startsFrom: { id: "base" }, version: { version: 1 }, versions: [1] }, { name: "get_recipe", ctx: ctx(["brewer"]) }).workflow;
    expect(final?.actions?.map(action => action.command)).toEqual(["create_recipe_version"]);
    expect(final?.recovery).toContain("split from a batch of its base");
    expect(read(3, [2, 1])).toBeUndefined();
    expect(read(null, [1])).toBeUndefined();
  });

  it("never interprets a partial result or a hidden provider read", () => {
    const admin = ctx(["admin"]);
    expect(boundToolResult(Array.from({ length: 51 }, () => ({ qty: 4 })), { name: "get_atp", ctx: admin }).workflow).toBeUndefined();
    expect(boundToolResult({ ...order, note: "x".repeat(20_001) }, { name: "get_order", ctx: admin }).workflow).toBeUndefined();
    expect(boundToolResult({ connected: true }, { name: "get_qbo_connection", ctx: admin }).workflow).toBeUndefined();
  });

  it("accepts the top-level fields in every agent-visible example, including union variants", () => {
    const operations = operationsFor(ctx(["admin", "sales", "warehouse", "brewer", "taproom"]));
    for (const { name, inputSchema } of operations) {
      const { example } = describeOperation(operations, name);
      refuseUnknownFields(name, inputSchema, example);
      expect(inputSchema.safeParse(example).success, name).toBe(true);
    }
  });

  it("exposes compensation, never autonomous execution, when describing a write", () => {
    const operations = operationsFor(ctx(["warehouse"]));
    expect(describeOperation(operations, "ship_order")).toMatchObject({ humanApprovalRequired: true, compensation: expect.stringContaining("return_shipment") });
    expect(() => describeOperation(operations, "approve_agent_proposal")).toThrow();
  });
});

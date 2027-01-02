import { describe, expect, it } from "vitest";
import { z } from "zod";
import "@/lib/commands/all";
import { describeOperation, findOperations, operationsFor, refuseUnknownFields } from "@/lib/agent/operations";
import { boundToolResult } from "@/lib/chat/agent";
import type { CommandError, Ctx } from "@/lib/commands/registry";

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

  it("accepts every field in every agent-visible example, including union variants", () => {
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

  it("describes the fields of a list's rows, with their types and which are required", () => {
    const operations = operationsFor(ctx(["admin"]));
    const { input } = describeOperation(operations, "create_order");
    expect(input).toMatchObject({
      required: expect.arrayContaining(["kind", "fromLocationId", "lines"]),
      properties: { lines: { type: "array", items: { properties: { skuId: { type: "string", format: "uuid" }, qty: { type: "number" } }, required: ["skuId", "qty"] } } },
    });
    // A UUID's pattern is 150 characters that say no more than its format.
    expect(JSON.stringify(input)).not.toContain("pattern");
  });
});

describe("finding an operation", () => {
  const operations = operationsFor(ctx(["admin"]));
  it.each([
    ["create an order for a customer", "create_order"],
    ["add a customer", "upsert_customer"],
    ["what is on tap", "list_open_taps"],
    ["add a vendor", "upsert_vendor"],
    ["cancel the order", "cancel_order"],
    ["which invoices are unpaid", "list_invoices"],
    ["add a location", "create_location"],
    ["receive a purchase order", "receive_purchase_order"],
    ["adjust stock", "record_movement"],
    ["production schedule", "list_batches"],
    ["list batches", "list_batches"],
    ["record a loss", "record_cellar_loss"],
  ])("ranks the match for %j among the first 5", (text, name) => {
    expect(findOperations(operations, text).slice(0, 5).map(operation => operation.name)).toContain(name);
  });

  it("matches a plural in a name to the singular", () => {
    expect(findOperations(operations, "batch").map(operation => operation.name)).toContain("list_batches");
  });

  it("returns a short list for a search, every name without one, and nothing for no match", () => {
    expect(findOperations(operations, "order").length).toBe(20);
    expect(findOperations(operations)).toHaveLength(operations.length);
    expect(JSON.stringify(findOperations(operations)).length).toBeLessThan(20_000);
    expect(findOperations(operations, "zzzz")).toEqual([]);
  });
});

describe("refusing fields a schema does not know", () => {
  it("answers a body of junk fields with a short refusal", () => {
    const junk = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`junk${index}`, 1]));
    try {
      refuseUnknownFields("probe", z.object({ id: z.string() }), junk);
      expect.unreachable();
    } catch (error) {
      expect((error as CommandError).issues).toHaveLength(10);
      expect(JSON.stringify(error).length + (error as CommandError).message.length).toBeLessThan(2_000);
    }
  });

  const schema = z.object({
    id: z.string(), note: z.string().nullable().optional(), extra: z.record(z.string(), z.unknown()).optional(),
    lines: z.array(z.object({ sku: z.string(), qty: z.number() })).optional(),
  });
  const refusal = (input: Record<string, unknown>) => {
    try { refuseUnknownFields("save", schema, input); } catch (error) { return error; }
  };

  it("names a misspelled field inside a list, where it sits and what belongs there", () => {
    expect(refusal({ id: "a", lines: [{ sku: "s", qty: 1 }, { sku: "s", quantity: 1 }] })).toMatchObject({
      code: "invalid_input", message: "save has no field lines.1.quantity. Its fields are: sku, qty.",
      issues: [{ path: ["lines", 1, "quantity"], code: "unrecognized_keys" }],
    });
  });

  it("leaves free-form records and wrong types to the schema", () => {
    expect(refusal({ id: "a", extra: { anything: { goes: 1 } } })).toBeUndefined();
    expect(refusal({ id: { not: "text" }, lines: { sku: "s" } })).toBeUndefined();
    expect(refusal({ id: "a", lines: null, note: null })).toBeUndefined();
  });
});

describe("reading past the first rows of a plain list", () => {
  const rows = Array.from({ length: 120 }, (_, id) => ({ id }));
  const query = { name: "list_skus", ctx: ctx(["admin"]) };

  it("reads every row once by following the offset it names", () => {
    const seen: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page = boundToolResult(rows, query, { offset });
      seen.push(...page.data as unknown[]);
      offset = "nextOffset" in page ? page.nextOffset : undefined;
    }
    expect(seen).toEqual(rows);
    expect(boundToolResult(rows, query, { offset: 50 })).toMatchObject({ total: 120, returned: 50, nextOffset: 100, message: "Showing rows 51 to 100 of the 120 this request returned. Pass offset 100 to run_query to read on." });
  });

  it("gives no workflow for the end of a list, which is not the whole queue", () => {
    const end = boundToolResult([{ status: "waiting" }, { status: "waiting" }], { name: "get_today", ctx: ctx(["admin"]) }, { offset: 1 });
    expect(end).toMatchObject({ returned: 1, truncated: false });
    expect(end).not.toHaveProperty("workflow");
  });

  it("says how to step past a row too large to show", () => {
    const rows = [{ id: 1 }, { note: "x".repeat(30_000) }, { id: 3 }];
    expect(boundToolResult(rows, query, { offset: 1 })).toMatchObject({ data: null, nextOffset: 2, message: expect.stringContaining("Pass offset 2") });
    expect(boundToolResult(rows, query, { offset: 2 })).toMatchObject({ data: [{ id: 3 }], truncated: false });
  });

  it("says to drop an offset where the result is not a plain list, instead of returning the start again", () => {
    expect(boundToolResult({ rows: [], nextCursor: null }, query, { offset: 50 })).toMatchObject({ data: null, message: expect.stringContaining("cursor") });
    expect(boundToolResult({ id: "one" }, query, { offset: 50 })).toMatchObject({ data: null, message: expect.stringContaining("without offset") });
  });
});

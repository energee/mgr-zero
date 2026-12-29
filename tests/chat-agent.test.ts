// Ask MGR boundary: the shared read tools, bounded results and preview-only writes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AdmissionError, requireAdmission } from "@/lib/commands/admission";
import { _clearRegistry, CommandError, defineCommand, defineQuery, runCommand, type Ctx } from "@/lib/commands/registry";
import { boundToolResult, createComposerTools } from "@/lib/chat/agent";

vi.mock("@/lib/commands/admission", async (original) => ({
  ...await original<typeof import("@/lib/commands/admission")>(),
  requireAdmission: vi.fn(async () => undefined),
}));

const ctx = { db: null, userId: "actor", breweryId: "brewery", roles: ["admin"] } as unknown as Ctx;
const options = { toolCallId: "call", messages: [], context: undefined, abortSignal: new AbortController().signal };

describe("composer agent tools", () => {
  beforeEach(() => _clearRegistry());

  it("finds, describes and runs any read the caller's role allows", async () => {
    const handler = vi.fn(async () => [{ qty: 7 }]);
    defineQuery({ name: "available", description: "Current availability", input: z.object({ sku: z.string().optional() }), roles: ["admin"], handler });
    defineQuery({ name: "wrong_role", input: z.object({}), roles: ["brewer"], handler });
    defineQuery({ name: "provider_secret", input: z.object({}), roles: ["admin"], agentHidden: true, handler });
    defineCommand({ name: "plain_write", input: z.object({}), roles: ["admin"], handler });
    const tools = createComposerTools(ctx, "conversation");
    expect(Object.keys(tools)).toEqual(["find_operations", "describe_operation", "run_query"]);
    await expect(tools.find_operations.execute!({}, options)).resolves.toEqual([{ name: "available", description: "Current availability", kind: "query" }]);
    await expect(tools.describe_operation.execute!({ name: "available" }, options)).resolves.toMatchObject({ name: "available", example: expect.any(Object) });
    await expect(tools.run_query.execute!({ name: "available" }, options)).resolves.toMatchObject({ data: [{ qty: 7 }], truncated: false });
    expect(handler).toHaveBeenCalledWith(ctx, {});
  });

  it("refuses a misspelled Ask MGR filter without changing ordinary callers", async () => {
    const handler = vi.fn(async () => [{ qty: 7 }]);
    defineQuery({ name: "available", input: z.object({ skuId: z.string().optional() }), roles: ["admin"], handler });
    const input = { sku_id: "skipped" };
    const tools = createComposerTools(ctx, "conversation");
    await expect(tools.run_query.execute!({ name: "available", input }, options)).rejects.toMatchObject({
      code: "invalid_input", message: expect.stringContaining("skuId"), issues: [{ path: ["sku_id"] }],
    });
    expect(handler).not.toHaveBeenCalled();
    await runCommand("available", input, ctx);
    expect(handler).toHaveBeenCalledWith(ctx, {});
  });

  // A person's context has no ctx.agent, so runCommand would run these. run_query is the guard.
  it("will not run a write, a hidden read or another role's read", async () => {
    const handler = vi.fn(async () => null);
    defineQuery({ name: "wrong_role", input: z.object({}), roles: ["brewer"], handler });
    defineQuery({ name: "provider_secret", input: z.object({}), roles: ["admin"], agentHidden: true, handler });
    defineCommand({ name: "plain_write", input: z.object({}), roles: ["admin"], handler });
    const tools = createComposerTools(ctx, "conversation");
    for (const name of ["plain_write", "provider_secret", "wrong_role", "no_such_operation"]) {
      await expect(tools.run_query.execute!({ name }, options)).rejects.toMatchObject({ code: "agent_not_allowed" });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("spends the person's request budget on each read, as MCP does", async () => {
    const handler = vi.fn(async () => []);
    defineQuery({ name: "available", input: z.object({}), roles: ["admin"], handler });
    const tools = createComposerTools(ctx, "conversation");
    vi.mocked(requireAdmission).mockClear();
    await tools.run_query.execute!({ name: "available" }, options);
    expect(requireAdmission).toHaveBeenCalledWith(ctx.db);
    vi.mocked(requireAdmission).mockRejectedValueOnce(new AdmissionError(5));
    await expect(tools.run_query.execute!({ name: "available" }, options)).rejects.toMatchObject({ code: "rate_limited" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("offers an in-app handoff, not a chat write, for a missing location", async () => {
    const handler = vi.fn(async () => ({ hasLocation: false, hasBrand: true }));
    defineQuery({ name: "get_first_run_state", input: z.object({}), roles: ["admin"], handler });
    defineCommand({ name: "create_location", input: z.object({}), roles: ["admin"], handler });
    const tools = createComposerTools(ctx, "conversation");
    const result = await tools.run_query.execute!({ name: "get_first_run_state" }, options);
    expect(result).toMatchObject({ workflow: { actions: [{ mode: "in_app", label: "Add a location" }] } });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("will not run a previewed write as a read", async () => {
    const handler = vi.fn();
    const preview = vi.fn(async () => ({ effects: [], warnings: [], version: {}, previewToken: "preview" }));
    defineCommand({ name: "record_movement", input: z.object({}), roles: ["admin"], requiresConfirmation: true, preview, handler });
    await expect(createComposerTools(ctx, "conversation").run_query.execute!({ name: "record_movement" }, options)).rejects.toMatchObject({ code: "agent_not_allowed" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("turns a previewed write into one canonical proposal without executing it", async () => {
    const handler = vi.fn();
    const preview = vi.fn(async () => ({ effects: [{ label: "Hazy · Cold", qty: "-1" }], warnings: [], version: {}, previewToken: "preview" }));
    defineCommand({ name: "record_movement", description: "Record stock", input: z.object({ qty: z.number() }), roles: ["admin"], requiresConfirmation: true, preview, handler });
    const proposal = vi.fn();
    const tools = createComposerTools(ctx, "conversation", proposal);
    await expect(tools.record_movement.execute!({ qty: -1 }, options)).resolves.toMatchObject({ status: "awaiting_confirmation" });
    expect(handler).not.toHaveBeenCalled();
    expect(proposal).toHaveBeenCalledWith(expect.objectContaining({ name: "record_movement", input: { qty: -1 }, effects: [{ label: "Hazy · Cold", qty: "-1" }] }));
    await expect(tools.record_movement.execute!({ qty: -1 }, options)).resolves.toMatchObject({ error: expect.stringMatching(/pending/i) });
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it("takes the next proposal after a preview refuses one", async () => {
    const preview = vi.fn(async () => ({ effects: [], warnings: [], version: {}, previewToken: "preview" }))
      .mockRejectedValueOnce(new CommandError("Choose an active SKU.", 400, "bad_request"));
    defineCommand({ name: "record_movement", input: z.object({ qty: z.number() }), roles: ["admin"], requiresConfirmation: true, preview, handler: vi.fn() });
    const proposal = vi.fn();
    const tools = createComposerTools(ctx, "conversation", proposal);
    await expect(tools.record_movement.execute!({ qty: 9 }, options)).rejects.toMatchObject({ message: "Choose an active SKU." });
    expect(proposal).not.toHaveBeenCalled();
    await expect(tools.record_movement.execute!({ qty: -1 }, options)).resolves.toMatchObject({ status: "awaiting_confirmation" });
  });

  it("keeps the leading whole records when fewer than 50 fill the character budget", () => {
    const rows = Array.from({ length: 40 }, (_, id) => ({ id, text: "x".repeat(1_000) }));
    const result = boundToolResult(rows);
    expect(result).toMatchObject({ data: rows.slice(0, 19), total: 40, returned: 19, truncated: true });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(20_000);
    expect(boundToolResult([{ text: "x".repeat(19_990) }])).toMatchObject({ data: null, returned: 0, truncated: true });
    expect(JSON.stringify(boundToolResult({ text: "x".repeat(19_950) })).length).toBeLessThanOrEqual(20_000);
  });

  it("continues a shortened history page after the last visible row, even on a numbered last page", () => {
    const created_at = "2026-12-28T23:59:59.123456Z";
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: `${100 - i}`, created_at, note: "x".repeat(1_000) }));
    const result = boundToolResult({ rows, nextCursor: null, total: 140 });
    expect(result).toMatchObject({
      truncated: true, message: expect.stringMatching(/without page/i),
      data: { rows: rows.slice(0, 18), total: 140, nextCursor: `${created_at}~${rows[17].id}` },
    });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(20_000);
  });

  it("caps rows and rejects oversized nested results instead of implying completeness", () => {
    expect(boundToolResult(Array.from({ length: 60 }, (_, id) => ({ id })))).toMatchObject({
      returned: 50, total: 60, truncated: true,
      message: expect.stringMatching(/60 rows returned by this request.*smaller limit.*page 1/i),
    });
    expect(boundToolResult({ content: "x".repeat(25_000) })).toMatchObject({ data: null, truncated: true, message: expect.stringMatching(/narrow/i) });
  });
});

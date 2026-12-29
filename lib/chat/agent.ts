import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { DESCRIBE_OPERATION, describeOperation, FIND_OPERATIONS, findOperations, operationsFor, runModelQuery } from "@/lib/agent/operations";
import { queryWorkflow, WORKFLOW_GUIDE } from "@/lib/agent/workflow";
import { requireAdmission } from "@/lib/commands/admission";
import { historyCursor, type HistoryPage, type HistoryRow } from "@/lib/commands/history";
import { CommandError, previewCommand, type CommandPreview, type Ctx } from "@/lib/commands/registry";

const MAX_ROWS = 50;
const MAX_RESULT_CHARS = 20_000;

function isHistoryPage(value: unknown): value is HistoryPage<HistoryRow> {
  return typeof value === "object" && value !== null && "nextCursor" in value && "rows" in value && Array.isArray(value.rows);
}

export function boundToolResult(data: unknown, query?: { name: string; ctx: Ctx }, reservedChars = 0) {
  const budget = MAX_RESULT_CHARS - reservedChars;
  const observedAt = new Date().toISOString();
  const page = isHistoryPage(data) ? data : null;
  const rows = page ? page.rows : Array.isArray(data) ? data : null;
  if (!rows || rows.length <= MAX_ROWS) {
    const complete = { data, returned: rows?.length, truncated: false, observedAt };
    const size = JSON.stringify(complete).length;
    if (size <= budget) {
      const workflow = query && queryWorkflow(query.ctx, query.name, data);
      // Guidance must not displace readable data or describe a partial queue.
      return { ...complete, ...(workflow && size + ',"workflow":'.length + JSON.stringify(workflow).length <= budget && { workflow }) };
    }
  }
  if (rows) {
    // Measure whole rows first, then allow for the exact cursor, message and JSON wrapper.
    let returned = 0;
    let length = 2; // []
    while (returned < rows.length && returned < MAX_ROWS) {
      length += JSON.stringify(rows[returned]).length + (returned ? 1 : 0);
      if (length > budget) break;
      returned++;
    }
    for (; returned > 0; returned--) {
      const kept = rows.slice(0, returned);
      const result = {
        returned, truncated: true, observedAt, workflow: undefined,
        ...(page ? {
          data: { ...page, rows: kept, nextCursor: historyCursor(page.rows[returned - 1]) },
          message: `Showing the first ${returned} rows. Pass nextCursor as cursor, without page, to read on.`,
        } : {
          data: kept, total: rows.length,
          message: `Showing the first ${returned} of ${rows.length} rows returned by this request. Filter, or use a smaller limit and restart at page 1 if supported.`,
        }),
      };
      if (JSON.stringify(result).length <= budget) return result;
    }
  }
  return { data: null, returned: 0, truncated: true, message: "Narrow the request before trying again.", workflow: undefined };
}

/** What the agent proposes for a previewed command. Distinct from lib/composer/state's
 *  ComposerProposal, the record_movement proposal the Composer panel renders. */
type ChatCommandProposal = CommandPreview & { name: string; input: unknown };

/** Ask MGR's tools: the same read tools MCP offers, plus one tool per previewed write. */
export function createComposerTools(ctx: Ctx, conversationId: string, onProposal?: (proposal: ChatCommandProposal) => void): ToolSet {
  let proposalPending = false;
  const operations = operationsFor(ctx).filter(({ kind, previewable }) => kind === "query" || previewable);
  const writes = operations.filter(({ kind }) => kind === "command");
  return {
    find_operations: tool({
      description: FIND_OPERATIONS,
      inputSchema: z.object({ text: z.string().optional().describe("Words to match, such as 'unpaid invoices'") }),
      execute: async ({ text }) => findOperations(operations, text),
    }),
    describe_operation: tool({
      description: DESCRIBE_OPERATION,
      inputSchema: z.object({ name: z.string().describe("The operation, from find_operations") }),
      execute: async ({ name }) => describeOperation(operations, name),
    }),
    run_query: tool({
      description: `Run one MGR read by name, such as get_today. ${WORKFLOW_GUIDE}`,
      inputSchema: z.object({
        name: z.string().describe("The query to run"),
        input: z.record(z.string(), z.unknown()).optional().describe("The query's input"),
      }),
      execute: async ({ name, input }) => {
        // This context has no ctx.agent, so runCommand would run a write or a hidden read. This list is the guard.
        if (!operations.some(operation => operation.name === name && operation.kind === "query")) {
          throw new CommandError(`Ask MGR cannot run ${name}`, 403, "agent_not_allowed");
        }
        await requireAdmission(ctx.db);
        return boundToolResult(await runModelQuery(ctx, name, input), { name, ctx });
      },
    }),
    ...Object.fromEntries(writes.map((definition) => [definition.name, tool({
      description: definition.description,
      inputSchema: definition.inputSchema,
      execute: async (input) => {
        if (proposalPending) return { error: "A proposal is already pending confirmation." };
        proposalPending = true;
        const result = await previewCommand(definition.name, input, ctx, conversationId).catch(error => {
          proposalPending = false;
          throw error;
        });
        if (!result.valid || !result.allowed || !result.preview) {
          proposalPending = false;
          return { error: result.allowed === false ? "This action is not allowed." : "The proposed action is invalid." };
        }
        const proposal = { name: definition.name, input: result.input, ...result.preview };
        onProposal?.(proposal);
        return { status: "awaiting_confirmation", proposal };
      },
    })])),
  };
}

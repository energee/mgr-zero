import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { DESCRIBE_OPERATION, describeOperation, FIND_OPERATIONS, findOperations, operationsFor, runModelQuery } from "@/lib/agent/operations";
import { queryWorkflow, WORKFLOW_GUIDE } from "@/lib/agent/workflow";
import { requireAdmission } from "@/lib/commands/admission";
import { historyCursor, type HistoryPage, type HistoryRow } from "@/lib/commands/history";
import { CommandError, getCommandDefinition, previewCommand, type CommandPreview, type Ctx } from "@/lib/commands/registry";
import { leafFields } from "@/lib/mgr/api-schema";

const MAX_ROWS = 50;
const MAX_RESULT_CHARS = 20_000;

function isHistoryPage(value: unknown): value is HistoryPage<HistoryRow> {
  return typeof value === "object" && value !== null && "nextCursor" in value && "rows" in value && Array.isArray(value.rows);
}

/** Every tool that runs a query takes this, because boundToolResult tells the model to send it. */
export const rowOffset = z.number().int().nonnegative().optional()
  .describe("Skip this many rows of a plain list, to read on after a shortened result. Use the nextOffset it gave");

/** Fits a query's result in what a model can read, and says how to read the rest. */
export function boundToolResult(data: unknown, query?: { name: string; ctx?: Ctx }, { reservedChars = 0, offset = 0 } = {}) {
  const budget = MAX_RESULT_CHARS - reservedChars;
  const observedAt = new Date().toISOString();
  const page = isHistoryPage(data) ? data : null;
  const list = Array.isArray(data) ? data : null;
  const rows = page?.rows ?? list?.slice(offset);
  if ((!offset || list) && (!rows || rows.length <= MAX_ROWS)) {
    const complete = { data: offset ? rows : data, returned: rows?.length, truncated: false, observedAt };
    const size = JSON.stringify(complete).length;
    if (size <= budget) {
      // Guidance must not displace readable data or describe a partial queue.
      const workflow = !offset && query?.ctx && queryWorkflow(query.ctx, query.name, data);
      return { ...complete, ...(workflow && size + ',"workflow":'.length + JSON.stringify(workflow).length <= budget && { workflow }) };
    }
  }
  // A null cursor can mean either the last page or a query that only takes page numbers.
  const schema = page && query && getCommandDefinition(query.name)?.input;
  const fields = schema && leafFields(schema);
  const numberedOnly = fields?.some(field => field.name === "page") && !fields.some(field => field.name === "cursor");
  if (offset && !list) {
    const hint = numberedOnly ? "use a page number" : page ? "this list pages with cursor" : "this result is not a list";
    return { data: null, returned: 0, truncated: true, workflow: undefined, message: `Ask again without offset: ${hint}.` };
  }
  if (page && numberedOnly) {
    const smallest = { data: { ...page, rows: page.rows.slice(0, 1) }, returned: 1, truncated: false, observedAt };
    return { data: null, returned: 0, truncated: true, workflow: undefined,
      message: JSON.stringify(smallest).length > budget
        ? "Even the smallest page exceeds the tool limit. Read the history in MGR instead."
        : "Restart at page 1 with a smaller limit. Keep that limit as you increase the page number." };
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
          data: kept, total: offset + rows.length, nextOffset: offset + returned,
          message: `Showing rows ${offset + 1} to ${offset + returned} of the ${offset + rows.length} this request returned. Pass offset ${offset + returned} to run_query to read on.`,
        }),
      };
      if (JSON.stringify(result).length <= budget) return result;
    }
    if (list && rows.length) {
      const nextOffset = offset + 1;
      return { data: null, returned: 0, truncated: true, workflow: undefined, nextOffset,
        message: `Row ${nextOffset} is too large to show. Narrow the request before trying again. Pass offset ${nextOffset} to run_query to skip it.` };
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
        offset: rowOffset,
      }),
      execute: async ({ name, input, offset }) => {
        // This context has no ctx.agent, so runCommand would run a write or a hidden read. This list is the guard.
        if (!operations.some(operation => operation.name === name && operation.kind === "query")) {
          throw new CommandError(`Ask MGR cannot run ${name}`, 403, "agent_not_allowed");
        }
        await requireAdmission(ctx.db);
        return boundToolResult(await runModelQuery(ctx, name, input), { name, ctx }, { offset });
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

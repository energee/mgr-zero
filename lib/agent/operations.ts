// lib/agent/operations.ts — what a model can discover in MGR. MCP and Ask MGR both use
// this, so an operation reaches them by being registered, never by being listed here.
import { canRun, CommandError, getCommandDefinition, listTools, runCommand, type Ctx, type OperationCtx } from "@/lib/commands/registry";
import { fieldsOf, leafFields, sampleInput } from "@/lib/mgr/api-schema";
import { fieldMeaning } from "@/lib/mgr/field-vocabulary";

type Operation = ReturnType<typeof listTools>[number];

export const FIND_OPERATIONS = "List what you can read or propose, optionally matching words in the name or description.";
export const DESCRIBE_OPERATION = "Explain one operation: what it does, what each input field means, and an example input.";

/** Discovery and record-specific hints share the same visibility boundary. */
export function visibleOperation(ctx: OperationCtx, tool: { name: string; scope: string; agentHidden?: boolean }) {
  return tool.scope === "tenant" && !tool.agentHidden && canRun(ctx, tool.name)
    && (ctx.breweryId === null || !ctx.roles.includes("customer") || tool.name.startsWith("portal_"));
}

export function operationsFor(ctx: OperationCtx): Operation[] {
  return listTools().filter(tool => visibleOperation(ctx, tool));
}

/** Ordinary clients can send extra fields. A model must know if its filter or proposed change would be dropped. */
export function refuseUnknownFields(name: string, schema: Operation["inputSchema"], input: Record<string, unknown>) {
  const keys = Object.keys(input);
  if (!keys.length) return;
  const known = fieldsOf(schema).map(field => field.name);
  const unknown = keys.filter(key => !known.includes(key));
  if (!unknown.length) return;
  const message = `${name} has no field ${unknown.join(", ")}. Its fields are: ${known.join(", ") || "none"}.`;
  throw new CommandError(message, 400, "invalid_input",
    unknown.map(field => ({ path: [field], code: "unrecognized_keys", message })));
}

/** Only name fields for visible queries. Leave hidden operations and writes to the normal refusal. */
export function runModelQuery(ctx: Ctx, name: string, input: Record<string, unknown> = {}) {
  const definition = getCommandDefinition(name);
  if (definition?.kind === "query" && visibleOperation(ctx, definition)) {
    refuseUnknownFields(name, definition.input, input);
  }
  return runCommand(name, input, ctx);
}

export function findOperations(operations: Operation[], text?: string) {
  const words = text?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  // Not boundToolResult: its row cap is for data, and would hide operations from the model.
  return operations
    .filter(({ name, description }) => words.every(word => `${name} ${description}`.toLowerCase().includes(word)))
    .map(({ name, description, kind }) => ({ name, description, kind }));
}

export function describeOperation(operations: Operation[], name: string) {
  const operation = operations.find(tool => tool.name === name);
  if (!operation) throw new CommandError(`agents cannot run ${name}`, 403, "agent_not_allowed");
  return {
    name,
    description: operation.description,
    fields: fieldsOf(operation.inputSchema),
    meanings: Object.fromEntries(leafFields(operation.inputSchema).map(field => [field.name, fieldMeaning(field)])),
    example: sampleInput(operation.inputSchema),
    ...(operation.kind === "command" && {
      humanApprovalRequired: true,
      compensation: operation.compensation,
      offlineReplay: operation.offlineReplay,
    }),
  };
}

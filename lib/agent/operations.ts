// lib/agent/operations.ts — what a model can discover in MGR. MCP and Ask MGR both use
// this, so an operation reaches them by being registered, never by being listed here.
import { z } from "zod";
import { canRun, CommandError, getCommandDefinition, listTools, runCommand, type Ctx, type OperationCtx } from "@/lib/commands/registry";
import { leafFields, sampleInput } from "@/lib/mgr/api-schema";
import { fieldMeaning } from "@/lib/mgr/field-vocabulary";

type Operation = ReturnType<typeof listTools>[number];

export const FIND_OPERATIONS = "Find what you can read or propose. With words, the 20 closest matches, best first. Without, the name of every operation.";
export const DESCRIBE_OPERATION = "Explain one operation: what it does, its input as JSON Schema, what each field means, and an example input.";

/** Discovery and record-specific hints share the same visibility boundary. */
export function visibleOperation(ctx: OperationCtx, tool: { name: string; scope: string; agentHidden?: boolean }) {
  return tool.scope === "tenant" && !tool.agentHidden && canRun(ctx, tool.name)
    && (ctx.breweryId === null || !ctx.roles.includes("customer") || tool.name.startsWith("portal_"));
}

export function operationsFor(ctx: OperationCtx): Operation[] {
  return listTools().filter(tool => visibleOperation(ctx, tool));
}

const MAX_UNKNOWN_FIELDS = 10;

/** A schema would drop a field it does not know without a word, so a misspelled filter or value would vanish.
 * This refuses them by name instead, at any depth. */
export function refuseUnknownFields(name: string, schema: Operation["inputSchema"], input: unknown) {
  checkFields(name, leafFields(schema).map(leaf => leaf.path), input, []);
}

/** `known` holds the path from here to each value the schema takes; a `*` step stands for each item of a list. */
function checkFields(name: string, known: string[][], value: unknown, at: (string | number)[]) {
  const below = (step: string) => known.filter(([first]) => first === step).map(([, ...rest]) => rest);
  const isList = known.some(([first]) => first === "*");
  // A record's keys are free, and parsing refuses a list or object where the other belongs.
  if (typeof value !== "object" || value === null || known.some(path => path.length === 0) || Array.isArray(value) !== isList) return;
  if (Array.isArray(value)) return value.forEach((item, index) => checkFields(name, below("*"), item, [...at, index]));
  const fields = [...new Set(known.map(([first]) => first))];
  // A few are enough to correct. Naming every one would let a body of junk fields ask for a huge answer.
  const unknown = Object.keys(value).filter(key => !fields.includes(key)).slice(0, MAX_UNKNOWN_FIELDS).map(key => [...at, key]);
  if (unknown.length) {
    const message = `${name} has no field ${unknown.map(path => path.join(".")).join(", ")}. Its fields are: ${fields.join(", ") || "none"}.`;
    throw new CommandError(message, 400, "invalid_input", unknown.map(path => ({ path, code: "unrecognized_keys", message: "unknown field" })));
  }
  for (const [key, child] of Object.entries(value)) checkFields(name, below(key), child, [...at, key]);
}

/** Only name fields for visible queries. Leave hidden operations and writes to the normal refusal. */
export function runModelQuery(ctx: Ctx, name: string, input: Record<string, unknown> = {}) {
  const definition = getCommandDefinition(name);
  if (definition?.kind === "query" && visibleOperation(ctx, definition)) {
    refuseUnknownFields(name, definition.input, input);
  }
  return runCommand(name, input, ctx);
}

const MAX_MATCHES = 20;

/** The distinct words of a text, with plurals made singular so "invoices" matches "invoice". */
function wordsOf(text: string) {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return new Set(words.map(word => word.replace(/ies$/, "y").replace(/(ch|sh|ss|x)es$/, "$1").replace(/(?<!s)s$/, "")));
}

/** Operations that share words with `text`, best first. A word counts for more when few operations
 * use it, so "a" and "the" count for little, and three times as much in the name as in the description. A tie goes to the shorter name. */
export function findOperations(operations: Operation[], text?: string) {
  // Every description together is about 90,000 characters, so the full list is names only.
  if (!text?.trim()) return operations.map(({ name, kind }) => ({ name, kind }));
  const indexed = operations.map(operation => ({ operation, name: wordsOf(operation.name), description: wordsOf(operation.description), score: 0 }));
  for (const word of wordsOf(text)) {
    const matches = indexed.filter(({ name, description }) => name.has(word) || description.has(word));
    const rarity = Math.log(1 + operations.length / matches.length);
    for (const match of matches) match.score += rarity * (match.name.has(word) ? 3 : 1);
  }
  return indexed.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.name.size - b.name.size).slice(0, MAX_MATCHES)
    .map(({ operation: { name, description, kind } }) => ({ name, description, kind }));
}

/** An operation's input as JSON Schema. A field with a format drops its pattern, a long regex that says the same. */
function inputJsonSchema(schema: Operation["inputSchema"]) {
  return z.toJSONSchema(schema, {
    io: "input", unrepresentable: "any",
    override: ({ jsonSchema }) => { if (jsonSchema.format) delete jsonSchema.pattern; },
  });
}

export function describeOperation(operations: Operation[], name: string) {
  const operation = operations.find(tool => tool.name === name);
  if (!operation) throw new CommandError(`agents cannot run ${name}`, 403, "agent_not_allowed");
  return {
    name,
    description: operation.description,
    input: inputJsonSchema(operation.inputSchema),
    meanings: Object.fromEntries(leafFields(operation.inputSchema).map(field => [field.name, fieldMeaning(field)])),
    example: sampleInput(operation.inputSchema),
    ...(operation.kind === "command" && {
      humanApprovalRequired: true,
      compensation: operation.compensation,
      offlineReplay: operation.offlineReplay,
    }),
  };
}

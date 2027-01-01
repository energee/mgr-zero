import type { Database } from "@/lib/supabase/database";
// lib/commands/registry.ts — single source of truth for every operation.
// UI calls these via /api/command; AI chat (plan 1C) exposes the same registry as tools.
import { z, ZodType } from "zod";
import { COUNTRY_CODES, STAFF_ROLES, US_STATE_CODES } from "@/lib/mgr/enums";
import type { SupabaseClient } from "@supabase/supabase-js";
import { breweryDate } from "@/lib/date-format";
import { hasAnyRole, onlyRoles } from "@/lib/mgr/roles";
import { phoneError } from "@/lib/mgr/phone";
import { PG_INT_MAX } from "@/lib/mgr/quantity-input";
import type { InputIssue } from "./field-errors";

export type StaffRole = (typeof STAFF_ROLES)[number];
export { STAFF_ROLES } from "@/lib/mgr/enums";
/** Set when an outside agent's OAuth token made this request; it acts for `userId`. */
type AgentClient = { clientId: string };
type Masquerade = { operatorId: string; expiresAt: string };
export type PreTenantCtx = { db: SupabaseClient<Database>; userId: string; breweryId: null; roles: []; agent?: AgentClient; masquerade?: Masquerade };
export type OperationCtx = Ctx | PreTenantCtx;
export type Ctx = { db: SupabaseClient<Database>; userId: string; breweryId: string; roles: (StaffRole | "customer")[]; customerId?: string; agent?: AgentClient; masquerade?: Masquerade };

/** Distinguishes side-effect-free reads from write operations that require idempotency metadata. */
export type OperationKind = "query" | "command";
export type CommandOrigin = "ui" | "chat";
export type CommandRisk = "mutable" | "append_only" | "immutable" | "filed" | "external" | "destructive_local";
export type CommandIdempotency = "dedupe" | "online_only";
export type CommandAtomicity = "single_row" | "rpc" | "atomic_exempt_csv" | "external_intent";
// `effects` is typed loosely here; lib/composer/state.ts (composerEffect) is the full
// shape of record_movement's effects that the Composer panel validates and renders.
export type CommandPreview = { effects: { label: string; qty?: string }[]; warnings: string[]; version: unknown; previewToken?: string };

/** Correlates one write request with its transport and downstream work. */
export type CommandExecution = {
  requestId: string;
  correlationId: string;
  origin?: CommandOrigin;
  conversationId?: string;
  previewToken?: string;
};

export type PublicError = {
  code: string;
  message: string;
  outcomeUnknown?: true;
  issues?: InputIssue[];
};

export type CommandSuccess<T> = {
  ok: true;
  data: T;
  requestId?: string;
  correlationId: string;
};

export type CommandFailure = {
  ok: false;
  error: PublicError;
  requestId?: string;
  correlationId: string;
};

/** The JSON body accepted by POST /api/command; only commands require requestId. */
export type CommandRequest = {
  breweryId?: string;
  name: string;
  input: unknown;
  requestId?: string;
  expectedContext?: CommandContextExpectation;
  origin?: CommandOrigin;
  conversationId?: string;
  previewToken?: string;
};

export type CommandContextExpectation = {
  actorId: string;
  breweryId?: string;
  customerId?: string;
};

export class CommandError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "bad_request", readonly issues?: InputIssue[]) {
    super(message);
    this.name = "CommandError";
  }
}

/** The provider may have applied the request even when the HTTP conflict is definitive. */
export class UncertainCommandError extends CommandError {
  readonly outcomeUnknown = true;
}

/**
 * Postgres undid one database call to end a deadlock. A command that saved
 * something before that call must report an uncertain outcome instead (#2822).
 */
export class DeadlockError extends CommandError {
  constructor() { super("Someone else was saving a related record at the same moment, so this was not saved. Try again.", 409, "conflict"); }
}

// Awaits a Supabase query and turns its { data, error } into data-or-throw,
// so handlers don't each repeat `if (error) throw new CommandError(...)`.
// This is the one place database errors become public: see rpcError.
export async function unwrap<T>(query: PromiseLike<{ data: T; error: { message: string; code?: string; details?: string } | null }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw rpcError(error);
  return data;
}

type Orderable = {
  order(column: string, options?: { ascending?: boolean }): Orderable;
  limit(count: number): { maybeSingle(): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> };
};

/** The newest row by `column`, or null. The id breaks ties so two rows written
 *  in the same instant (or brewed on the same day) never flip the answer
 *  between reads. Every "latest of" read goes through here for that reason. */
export function latestOf<T>(query: Orderable, column: string): Promise<T | null> {
  return unwrap(query.order(column, { ascending: false }).order("id").limit(1).maybeSingle()) as Promise<T | null>;
}

/** unwrap for a list read; supabase-js without generated types cannot say what the rows are, so the caller names T. */
export const rows = <T,>(q: Parameters<typeof unwrap>[0]) => unwrap(q) as unknown as Promise<T[]>;

// PostgREST returns at most max_rows (1000) rows per request and says nothing
// when it stops, so a list read that can pass 1000 rows pages through
// completeRows, PAGE_SIZE rows at a time.
export const PAGE_SIZE = 500;
type CountedPage<T> = PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null; count: number | null }>;

/** Every row of a paged read. `page(start, last)` returns the page after the
 *  `start` rows loaded so far, with the filtered total as `count`: an offset
 *  read is `.range(start, start + PAGE_SIZE - 1)` of a fully ordered query with
 *  `count: "exact"`; a keyset read starts after `last` and passes `key`, which
 *  must strictly increase in JS string order (uuid keys, not collated names or
 *  enums). Throws 409 "`name` changed while loading" when the count moves, a
 *  page comes up short or overshoots, or a key goes backwards.
 *  The exact count adds one count(*) over the filtered set per page: the price
 *  of refusing a silently capped list. A list written to while it loads (the
 *  pick sheet during picking) can return 409 and the reader reloads; an offset
 *  read whose total stays equal while a row moves across a page boundary is
 *  not detected, which a keyset read on a unique key avoids (#759). */
export async function completeRows<T>(name: string, page: (start: number, last: NoInfer<T> | undefined) => CountedPage<T>, key?: (row: NoInfer<T>) => string): Promise<T[]> {
  const rows: T[] = [];
  let total: number | undefined;
  do {
    const result = await page(rows.length, rows.at(-1));
    const next = await unwrap(Promise.resolve(result));
    const backwards = key && next?.some((row, index) => {
      const previous = index === 0 ? rows.at(-1) : next[index - 1];
      return previous !== undefined && key(row) <= key(previous);
    });
    if (result.count === null || (total !== undefined && result.count !== total) || !next || backwards
      || rows.length + next.length > result.count || (!next.length && rows.length < result.count)) {
      throw new CommandError(`${name} changed while loading. Reload and try again.`, 409, "conflict");
    }
    total = result.count;
    rows.push(...next);
  } while (rows.length < total);
  return rows;
}

/** One `.in()` read split into groups of `size` ids, read in parallel and
 *  concatenated in order: a few hundred uuids in one filter can pass the
 *  gateway's URL limit. */
export async function inChunks<T>(ids: string[], read: (chunk: string[]) => PromiseLike<T[]>, size = 100): Promise<T[]> {
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += size) chunks.push(ids.slice(start, start + size));
  return (await Promise.all(chunks.map(chunk => read(chunk)))).flat() as T[];
}

/** Today (YYYY-MM-DD) in the brewery's own timezone, not the server's UTC day: what a date field defaults to. */
export async function breweryToday(ctx: Ctx): Promise<string> {
  const { timezone } = (await unwrap(ctx.db.from("staff_brewery").select("timezone").eq("id", ctx.breweryId).single())) as { timezone: string };
  return breweryDate(timezone);
}

/** A calendar date, also rendered as date (YYYY-MM-DD) in the API reference. */
export const isoDate = z.string().date();

// A command's invalid_input message reaches the form or API caller as is, so a
// number bound without its own message reads as an instruction with the limit
// ("Enter a number no greater than 9,999,999,999.99.") instead of zod's
// "Too big: expected number to be <=9999999999.99" (#1482). Returning
// undefined keeps zod's text for every other issue.
const limit = (n: number | bigint) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
z.config({
  customError: (issue) => {
    if (issue.origin !== "number") return undefined;
    if (issue.code === "too_big") return `Enter a number ${issue.inclusive ? "no greater than" : "less than"} ${limit(issue.maximum)}.`;
    if (issue.code === "too_small") return `Enter a number ${issue.inclusive ? "of at least" : "greater than"} ${limit(issue.minimum)}.`;
  },
});

/** `expected` for a command that replaces a whole record: its saved columns as the caller last read them.
 *  The RPC refuses the save when one of them has changed since (private.refuse_outdated_save). */
export const expectedColumns = (columns: readonly string[]) => z.partialRecord(z.enum(columns), z.union([z.string(), z.number()]).nullable());

/** Whole cents stored in an int column: never negative, never past PG_INT_MAX. */
export const cents = z.number().int().nonnegative().max(PG_INT_MAX);

/** A purchase price in cents, stored in a numeric column checked to four decimals: labels priced per thousand
 *  cost 8.25 cents each. The toFixed check also refuses binary float noise (0.1 + 0.2) the column would reject. */
export const priceCents = z.number().nonnegative().max(PG_INT_MAX)
  .refine((n) => Number(n.toFixed(4)) === n, "Enter cents with at most four decimal places.");

/** A real two-letter US state code (US_STATE_CODES), for customers.state, ship_tos.state and the registry tables. */
export const stateCode = z.string().refine((s) => (US_STATE_CODES as readonly string[]).includes(s), "a US state code, such as PA");

/** An ISO 3166-1 alpha-2 country code (COUNTRY_CODES), for customers.country and ship_tos.country. */
export const countryCode = z.string().refine((s) => (COUNTRY_CODES as readonly string[]).includes(s), "a two-letter country code, such as JP");

/** A phone number: 7 to 15 digits once spaces, dots, dashes and parentheses are dropped, with an optional leading +. "" means none. */
export const phone = z.string().trim().refine(
  (s) => !phoneError(s), "a phone number, such as (503) 555-0142",
);

// Maps a Supabase/PostgREST error to the public CommandError envelope. P0001 is
// `raise exception` without an errcode, i.e. the domain rules our own RPCs
// raise, so its message is the user-facing one. 23505 (unique violation) is a
// 409; one on a name or label key also carries a `name` or `label` issue, so a
// form shows it under that field (#1488, #1487). 23503 (foreign key) means the
// input names a deleted record, or a delete hit one still in use (#2692). 40P01
// (deadlock) is a 409, since Postgres rolled the write back (#2822); fix the lock
// order that caused it (.agents/ARCHITECTURE.md, Schema conventions). 22003
// (numeric out of range) and 22023 (invalid parameter) are 400s.
// These use fixed messages: raw text may name constraints, types or internal
// arguments, so it is only logged (#422, #427, #1306). Anything unlisted is logged
// here and surfaces as a generic 500 so raw Postgres text never reaches a
// client (security audit A2); detail pages turn not_found into the not-found
// route (lib/mgr/not-found.ts).
function rpcError(error: { message: string; code?: string; details?: string }): CommandError {
  switch (error.code) {
    case "42501":
      console.error("database error 42501:", error.message);
      return new CommandError("permission denied", 403, "permission_denied");
    // Scoped reads raise MG404 for both absent and other-tenant identities.
    case "MG404": return new CommandError(error.message, 404, "not_found");
    case "MG409": return new CommandError(error.message, 409, "conflict");
    case "MGC01": return new CommandError(error.message, 409, "duplicate_channel_name");
    // A reviewed plan (packaging close) changed underneath the form: nothing
    // was written, so the client may drop its retained request.
    case "MG412": return new CommandError(error.message, 409, "stale_plan");
    case "23505":
      console.error("database error 23505:", error.message);
      return uniqueViolation(error.details);
    case "23503":
      console.error("database error 23503:", error.message);
      return foreignKeyViolation(error.details);
    case "40P01":
      console.error("database error 40P01:", error.message);
      return new DeadlockError();
    case "22003":
      console.error("database error 22003:", error.message);
      return new CommandError("A number is out of range.");
    case "22023":
      console.error("database error 22023:", error.message);
      return new CommandError("An input value is invalid.", 400, "invalid_input");
    case "PGRST116": return new CommandError("record not found", 404, "not_found");
    case "P0001": return new CommandError(error.message);
    default:
      console.error(`database error ${error.code ?? "unknown"}:`, error.message);
      return new CommandError("database error", 500, "db_error");
  }
}

const NAME_TAKEN = "That name is already used. Choose a different name.";
const LABEL_TAKEN = "That label is already used. Choose a different label.";

// Postgres details read "Key (brewery_id, name)=(…) already exists." (or
// btrim(name) for formats, lower(btrim(label)) for ship-tos). Only the key's
// column list is read; the values are never echoed.
function uniqueViolation(details = ""): CommandError {
  const columns = /^Key \((.*)\)=\(/.exec(details)?.[1] ?? "";
  if (/\bname\b/.test(columns)) return new CommandError(NAME_TAKEN, 409, "conflict", [{ path: ["name"], code: "duplicate", message: NAME_TAKEN }]);
  if (/\blabel\b/.test(columns)) return new CommandError(LABEL_TAKEN, 409, "conflict", [{ path: ["label"], code: "duplicate", message: LABEL_TAKEN }]);
  return new CommandError("That already exists. Use a different name or value.", 409, "conflict");
}

// Postgres uses one code for both directions, and only the details say which:
// "… is not present in table …" or "… is still referenced from table …".
function foreignKeyViolation(details = ""): CommandError {
  if (details.includes("is not present in table")) return new CommandError("Something this uses no longer exists. Reload the page and choose again.", 404, "not_found");
  if (details.includes("is still referenced from table")) return new CommandError("This is still in use, so it cannot be deleted.", 409, "conflict");
  return new CommandError("A record this uses was changed or removed. Reload the page and try again.", 409, "conflict");
}

type DefinitionBase<In> = {
  name: string;
  description?: string;
  input: ZodType<In>;
  roles: readonly StaffRole[] | "customer" | "any";
  requiresConfirmation?: boolean;
  /** Keeps an operation from every model, whatever the person's roles allow. */
  agentHidden?: boolean;
};

export type CommandDefinition<In, Out> = DefinitionBase<In> & {
  kind: "command";
  risk?: CommandRisk;
  /**
   * One plain sentence: which command reverses this one, or why it cannot be undone.
   * Optional so test fixtures can skip it; tests/command-undo.test.ts requires it on
   * every registered command.
   */
  compensation?: string | null;
  idempotency?: CommandIdempotency;
  offlineReplay?: boolean;
  atomicity?: CommandAtomicity;
  preview?: (ctx: Ctx, input: In, conversationId: string) => Promise<CommandPreview>;
  handler: (ctx: Ctx, input: In, execution: CommandExecution) => Promise<Out>;
};

export type QueryDefinition<In, Out> = DefinitionBase<In> & {
  kind: "query";
  handler: (ctx: Ctx, input: In) => Promise<Out>;
};

type CommandDefinitionInput<In, Out> = Omit<CommandDefinition<In, Out>, "kind">;
type QueryDefinitionInput<In, Out> = Omit<QueryDefinition<In, Out>, "kind">;

export type CommandDefinitionMetadata = Pick<
  CommandDefinition<unknown, unknown> | QueryDefinition<unknown, unknown>,
  "name" | "description" | "input" | "roles" | "requiresConfirmation" | "agentHidden" | "kind"
> & {
  scope: "tenant" | "pretenant";
  risk?: CommandRisk;
  compensation?: string | null;
  idempotency?: CommandIdempotency;
  offlineReplay: boolean;
  atomicity?: CommandAtomicity;
  preview?: (ctx: Ctx, input: unknown, conversationId: string) => Promise<CommandPreview>;
};

type StoredDefinition = CommandDefinitionMetadata & {
  execute: (ctx: OperationCtx, input: unknown, execution?: CommandExecution) => Promise<unknown>;
};

const registry = new Map<string, StoredDefinition>();

function requireUnusedName(name: string) {
  if (registry.has(name) && process.env.NODE_ENV !== "development") throw new CommandError(`duplicate command: ${name}`, 400, "duplicate_command");
}

function assertTenantCtx(ctx: OperationCtx): asserts ctx is Ctx {
  if (ctx.breweryId === null) throw new CommandError("brewery context required", 403, "permission_denied");
}

export function defineCommand<In, Out>(input: CommandDefinitionInput<In, Out>): CommandDefinition<In, Out> {
  requireUnusedName(input.name);
  if (input.preview && input.requiresConfirmation !== true) throw new CommandError("previewed commands require confirmation", 400, "invalid_command_metadata");
  if (input.offlineReplay && input.idempotency !== "dedupe") throw new CommandError("offline replay requires durable dedupe", 400, "invalid_command_metadata");
  const definition: CommandDefinition<In, Out> = {
    risk: "mutable", compensation: null, idempotency: "online_only", offlineReplay: false, atomicity: "rpc",
    ...input, kind: "command",
  };
  registry.set(definition.name, {
    ...definition,
    offlineReplay: definition.offlineReplay ?? false,
    preview: definition.preview as StoredDefinition["preview"],
    scope: "tenant",
    execute: (ctx, parsed, execution) => {
      assertTenantCtx(ctx);
      const typedInput = parsed as In; // Parsed by this definition's Zod schema immediately before execution.
      if (!execution) throw new CommandError("command execution metadata is required", 500, "missing_execution");
      return definition.handler(ctx, typedInput, execution);
    },
  });
  return definition;
}

export function defineQuery<In, Out>(input: QueryDefinitionInput<In, Out>): QueryDefinition<In, Out> {
  requireUnusedName(input.name);
  const definition: QueryDefinition<In, Out> = { ...input, kind: "query" };
  registry.set(definition.name, {
    ...definition,
    offlineReplay: false,
    scope: "tenant",
    execute: (ctx, parsed) => {
      assertTenantCtx(ctx);
      const typedInput = parsed as In; // Parsed by this definition's Zod schema immediately before execution.
      return definition.handler(ctx, typedInput);
    },
  });
  return definition;
}

/** Registers an authenticated operation that runs only without a tenant; the kind picks command or query metadata. */
function registerPreTenant(kind: "command" | "query", definition: { name: string; description: string; input: ZodType<unknown> }, run: (ctx: PreTenantCtx, parsed: unknown, execution?: CommandExecution) => Promise<unknown>) {
  requireUnusedName(definition.name);
  registry.set(definition.name, {
    ...definition, kind, scope: "pretenant", roles: "any", offlineReplay: false,
    execute: (ctx, parsed, execution) => {
      if (ctx.breweryId !== null) throw new CommandError("pre-tenant context required", 403, "permission_denied");
      return run(ctx, parsed, execution);
    },
  });
}

/** Authenticated commands that do not require an existing membership. */
export function definePreTenantCommand<In, Out>(definition: {
  name: "provision_brewery" | "accept_account_invitation";
  description: string;
  compensation?: string;
  input: ZodType<In>;
  handler: (ctx: PreTenantCtx, input: In, execution: CommandExecution) => Promise<Out>;
}) {
  registerPreTenant("command", definition, (ctx, parsed, execution) => {
    if (!execution) throw new CommandError("command execution metadata is required", 500, "missing_execution");
    return definition.handler(ctx, parsed as In, execution);
  });
}

/** Authenticated reads that do not require an existing membership. */
export function definePreTenantQuery<In, Out>(definition: {
  name: "list_my_invitations" | "list_my_agent_breweries";
  description: string;
  input: ZodType<In>;
  handler: (ctx: PreTenantCtx, input: In) => Promise<Out>;
}) {
  registerPreTenant("query", definition, (ctx, parsed) => definition.handler(ctx, parsed as In));
}

/** Returns registration metadata without parsing input or invoking the operation handler. */
export function getCommandDefinition(name: string): CommandDefinitionMetadata | undefined {
  const definition = registry.get(name);
  if (!definition) return undefined;
  return {
    name: definition.name,
    description: definition.description,
    input: definition.input,
    roles: definition.roles,
    requiresConfirmation: definition.requiresConfirmation,
    agentHidden: definition.agentHidden,
    risk: definition.risk,
    compensation: definition.compensation,
    idempotency: definition.idempotency,
    offlineReplay: definition.offlineReplay,
    atomicity: definition.atomicity,
    preview: definition.preview,
    kind: definition.kind,
    scope: definition.scope,
  };
}

function createExecution(): CommandExecution {
  return { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID(), origin: "ui" };
}

// Operational reads and writes retain the selected user's permissions. Access,
// credentials, consent, and external identity changes require the real session.
const MASQUERADE_BLOCKED_COMMANDS: Partial<Record<string, true>> = {
  invite_staff: true,
  invite_customer_user: true,
  resend_staff_invite: true,
  resend_customer_invite: true,
  update_staff_role: true,
  revoke_staff: true,
  revoke_customer_user: true,
  resend_account_invitation: true,
  revoke_account_invitation: true,
  connect_qbo: true,
  disconnect_qbo: true,
  connect_square: true,
  disconnect_square: true,
  begin_chat_installation: true,
  begin_chat_reauthorization: true,
  disable_chat_installation: true,
  disconnect_chat_installation: true,
  set_slack_bot_settings: true,
  set_brewery_typesafe_key: true,
  set_brewery_suggestions_enabled: true,
  set_brewery_agents_enabled: true,
  approve_agent_proposal: true,
  decline_agent_proposal: true,
  consume_chat_link_proof: true,
  unlink_chat_user: true,
  set_notification_destination: true,
};

function masqueradeIsLive(ctx: OperationCtx): boolean {
  return !ctx.masquerade || (ctx.masquerade.operatorId !== ctx.userId
    && Date.parse(ctx.masquerade.expiresAt) > Date.now());
}

export const masqueradeEnded = () => new CommandError("Switch user session ended or changed. Reload before trying again.", 409, "context_changed");

/**
 * Whether `ctx`'s roles may run `name` at all — the same check runCommand makes,
 * for a handler that composes optional reads (the Work landing skips the areas
 * its caller may not open) instead of refusing outright. One rule, one place.
 */
export function canRun(ctx: OperationCtx, name: string): boolean {
  const def = registry.get(name);
  if (!def || !masqueradeIsLive(ctx)) return false;
  if (ctx.masquerade && def.kind === "command"
    && (def.scope === "pretenant" || MASQUERADE_BLOCKED_COMMANDS[name] === true)) return false;
  if (def.scope === "pretenant") return ctx.breweryId === null;
  if (ctx.breweryId === null) return false;
  if (def.roles === "any") return true;
  // A portal context is never a staff context, even if a malformed caller mixes roles.
  if (ctx.roles.includes("customer")) return def.roles === "customer" && onlyRoles(ctx.roles, ["customer"]);
  return Array.isArray(def.roles) && hasAnyRole(ctx.roles, def.roles);
}

/** Canonicalizes one candidate with its registered schema and preview hook without invoking its write handler. */
export async function previewCommand(name: string, rawInput: unknown, ctx: Ctx, conversationId: string) {
  const def = registry.get(name);
  if (!def || def.kind !== "command" || !def.preview) return { valid: false, allowed: false, preview: null };
  if (!canRun(ctx, name)) return { valid: true, allowed: false, preview: null };
  const parsed = def.input.safeParse(rawInput);
  if (!parsed.success) return { valid: false, allowed: true, preview: null, errors: parsed.error.issues.map((issue) => issue.message) };
  return { valid: true, allowed: true, name, input: parsed.data, preview: await def.preview(ctx, parsed.data, conversationId) };
}

/** Validates input against an operation's schema, and names each failing field. */
export function parseInput(schema: ZodType<unknown>, rawInput: unknown) {
  const parsed = schema.safeParse(rawInput);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map(issue => ({ path: issue.path.map(part => typeof part === "number" ? part : String(part)), code: issue.code, message: issue.message }));
  throw new CommandError(issues.map(issue => issue.message).join("; "), 400, "invalid_input", issues);
}

// Output is unknown: a string name cannot carry the handler's type; callers narrow.
export async function runCommand(name: string, rawInput: unknown, ctx: OperationCtx, execution?: CommandExecution): Promise<unknown> {
  const def = registry.get(name);
  if (!def) throw new CommandError(`unknown command: ${name}`, 404, "unknown_command");
  if (!masqueradeIsLive(ctx)) throw masqueradeEnded();
  if (ctx.agent && (def.kind !== "query" || def.agentHidden)) throw new CommandError(`agents cannot run ${name}`, 403, "agent_not_allowed");
  const allowed = canRun(ctx, name);
  if (!allowed) throw new CommandError(`permission denied: ${name} requires ${JSON.stringify(def.roles)}`, 403, "permission_denied");
  const input = parseInput(def.input, rawInput);
  const commandExecution = def.kind === "command" ? execution ?? createExecution() : undefined;
  if (commandExecution?.origin === "chat" && (!def.preview || !def.requiresConfirmation
    || !commandExecution.previewToken || !commandExecution.conversationId)) {
    throw new CommandError("chat commands require a confirmed preview", 400, "preview_required");
  }
  if (ctx.masquerade && commandExecution) {
    // A live, identity-switched database session must record the attempt before
    // the handler can reach a provider, service boundary, or mutation RPC.
    const audited = await unwrap(ctx.db.rpc("audit_masquerade_command", {
      p_name: name, p_request_id: commandExecution.requestId, p_brewery: ctx.breweryId,
    }));
    if (audited !== true || !masqueradeIsLive(ctx)) throw masqueradeEnded();
  }
  try {
    return await def.execute(ctx, input, commandExecution);
  } catch (e: unknown) {
    if (e instanceof CommandError) throw e;
    console.error(`handler error in ${name}:`, e);
    throw e;
  }
}

export function listTools() {
  // inputSchema is a Zod object for same-process use (API clients see the schema structure)
  return [...registry.values()].map(d => ({
    name: d.name,
    description: d.description ?? "",
    inputSchema: d.input,
    kind: d.kind,
    scope: d.scope,
    requiresConfirmation: !!d.requiresConfirmation,
    previewable: !!d.preview,
    agentHidden: !!d.agentHidden,
    risk: d.risk,
    compensation: d.compensation,
    idempotency: d.idempotency,
    offlineReplay: d.offlineReplay,
    atomicity: d.atomicity,
  }));
}

export function _clearRegistry() { registry.clear(); } // tests only

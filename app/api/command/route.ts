import { isUuid } from "@/lib/uuid";
// app/api/command/route.ts — the typed HTTP command/query endpoint.
// Commands require client-provided UUID request IDs; queries only receive a
// server-generated correlation ID. Unexpected errors are returned as a generic
// 500; database errors are sanitized in registry.ts (unwrap). Every 5xx logs one
// line under its correlation ID, which the client shows as the Reference.
// Every response carries Server-Timing for the stages that ran: auth (session
// or bearer context), admission and command (#1490). The rate-limit check runs
// while auth reads the membership, so those two overlap.
import { NextResponse } from "next/server";
import { AdmissionError, requireAdmission } from "@/lib/commands/admission";
import { refuseUnknownFields } from "@/lib/agent/operations";
import { bearerCaller, routeCaller } from "@/lib/commands/context";
import {
  type CommandContextExpectation,
  type CommandExecution,
  type CommandFailure,
  type CommandRequest,
  type CommandSuccess,
  CommandError,
  UncertainCommandError,
  canRun,
  getCommandDefinition,
  runCommand,
} from "@/lib/commands/registry";
import { z } from "zod";
import "@/lib/commands/all"; // side-effect: registers every command
import { MAX_COMMAND_BODY_BYTES } from "@/lib/commands/request-limits";
import { readBoundedJson } from "@/lib/request-json";
import { serverTiming, timeStage, type Stages } from "@/lib/server-timing";

export const maxDuration = 300;

// null = no Authorization header (use the cookie session); "" = a header that
// is present but malformed, which must fail closed as 401 rather than fall
// back to cookies — keep the null/"" distinction.
function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const [scheme, token, extra] = header.split(" ");
  if (scheme.toLowerCase() !== "bearer" || !token || extra) return "";
  return token;
}

function isCommandRequest(body: unknown): body is CommandRequest {
  return typeof body === "object"
    && body !== null
    && (("breweryId" in body && typeof body.breweryId === "string")
      || (!("breweryId" in body) && "name" in body && typeof body.name === "string"
        && getCommandDefinition(body.name)?.scope === "pretenant"))
    && "name" in body
    && typeof body.name === "string"
    && "input" in body;
}

const expectedContextSchema = z.object({
  actorId: z.uuid(),
  breweryId: z.uuid().optional(),
  customerId: z.uuid().optional(),
}).strict();

const provenanceSchema = z.object({
  origin: z.enum(["ui", "chat"]).default("ui"),
  conversationId: z.uuid().optional(),
  previewToken: z.uuid().optional(),
}).refine((value) => value.origin === "chat"
  ? Boolean(value.conversationId && value.previewToken)
  : !value.conversationId && !value.previewToken, {
  message: "chat commands require a confirmed preview",
});


export async function POST(req: Request) {
  const correlationId = crypto.randomUUID();
  const stages: Stages = {};
  let requestId: string | undefined;
  let commandName: string | undefined;

  try {
    const body: unknown = await readBoundedJson(req, MAX_COMMAND_BODY_BYTES);
    if (!isCommandRequest(body)) {
      throw new CommandError("invalid command request", 400, "invalid_request");
    }
    requestId = typeof body.requestId === "string" ? body.requestId : undefined;
    let expectedContext: CommandContextExpectation | undefined;
    if ("expectedContext" in body) {
      const parsed = expectedContextSchema.safeParse(body.expectedContext);
      if (!parsed.success) throw new CommandError("invalid expected context", 400, "invalid_request");
      expectedContext = parsed.data;
    }

    const definition = getCommandDefinition(body.name);
    if (!definition) {
      throw new CommandError(`unknown command: ${body.name}`, 404, "unknown_command");
    }
    commandName = definition.name;
    let execution: CommandExecution | undefined;
    if (definition.kind === "command") {
      if (!isUuid(requestId)) {
        throw new CommandError("requestId must be a UUID for commands", 400, "invalid_request_id");
      }
      const provenance = provenanceSchema.safeParse({
        origin: "origin" in body ? body.origin : undefined,
        conversationId: "conversationId" in body ? body.conversationId : undefined,
        previewToken: "previewToken" in body ? body.previewToken : undefined,
      });
      if (!provenance.success) throw new CommandError("chat commands require a confirmed preview", 400, "preview_required");
      execution = { requestId, correlationId, ...provenance.data };
    }

    if (definition.scope === "pretenant" && body.breweryId !== undefined) {
      throw new CommandError("omit breweryId for this command", 400, "invalid_request");
    }
    const token = bearerToken(req);
    // Verified before any brewery is read, so a request with no valid session
    // or token costs no membership read and no rate-limit slot.
    const caller = token === null
      ? routeCaller(body.breweryId, expectedContext)
      : bearerCaller(body.breweryId, token, expectedContext);
    // The membership read and the rate-limit check do not need each other's
    // answer, so one wait covers both (docs/plans/hosted-latency.md). Both
    // settle before either refusal is thrown. A membership refusal wins, as it
    // did when it ran first, and that refused request still spends its slot.
    const [context, admitted] = await Promise.allSettled([
      timeStage(stages, "auth", async () => (await caller).context()),
      // COLA image reads admit only cache misses, inside the authorized handler.
      // Serving stored thumbnails must not exhaust the user's command budget.
      body.name === "get_cola_image" ? undefined : caller.then(({ db }) => timeStage(stages, "admission", () => requireAdmission(db))),
    ]);
    if (context.status === "rejected") throw context.reason;
    if (admitted.status === "rejected") throw admitted.reason;
    const ctx = context.value;
    // An integration learns of a misspelled field here, before a write saves without it. MGR's own
    // pages use the cookie session: their forms may send more than a command reads.
    // A caller who may not run this is left to runCommand, whose refusal says so.
    const mayRun = canRun(ctx, definition.name) && !(ctx.agent && definition.kind === "command");
    if (token !== null && mayRun) refuseUnknownFields(definition.name, definition.input, body.input);
    const response: CommandSuccess<unknown> = {
      ok: true,
      data: await timeStage(stages, "command", () => runCommand(body.name, body.input, ctx, execution)),
      ...(execution ? { requestId: execution.requestId } : {}),
      correlationId,
    };
    return NextResponse.json(response, { headers: { "Server-Timing": serverTiming(stages) } });
  } catch (e: unknown) {
    const error = e instanceof CommandError ? e : new CommandError("internal error", 500, "internal_error");
    // Only fixed names, codes and IDs are logged: a message can quote what someone typed.
    // `cause` is the Postgres or Node error code of an exception that is not a CommandError.
    if (error.status >= 500) console.error(JSON.stringify({
      event: "command_failed", command: commandName, correlationId,
      requestId: isUuid(requestId) ? requestId : undefined, code: error.code, status: error.status,
      error: e instanceof Error ? e.name : typeof e,
      cause: e === error ? undefined : (e as { code?: string } | null)?.code,
    }));
    const response: CommandFailure = {
      ok: false,
      error: {
        code: error.code, message: error.message, ...(error.issues ? { issues: error.issues } : {}),
        ...(error instanceof UncertainCommandError && { outcomeUnknown: error.outcomeUnknown }),
      },
      ...(requestId === undefined ? {} : { requestId }),
      correlationId,
    };
    return NextResponse.json(response, {
      status: error.status,
      headers: {
        "Server-Timing": serverTiming(stages),
        ...(error instanceof AdmissionError ? { "Retry-After": String(error.retryAfter) } : {}),
      },
    });
  }
}

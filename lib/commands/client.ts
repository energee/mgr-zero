// lib/commands/client.ts — the one way client components mutate anything.
// Callers may retain a request ID for an unchanged failed submission; ordinary
// three-argument calls still generate one UUID per invocation.
import type { CommandContextExpectation, CommandOrigin, PublicError } from "./registry";
import type { InputIssue } from "./field-errors";
import { canRetireCommandFailure } from "./failure";

export const COMMAND_DATA_CHANGED = "mgr-command-data-changed";
function notifyDataChanged(breweryId: string) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(COMMAND_DATA_CHANGED, { detail: { breweryId } }));
}

export class CommandResponseError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly issues?: InputIssue[], readonly outcomeUnknown?: true) { super(message); }
}

/** No usable answer came back. A write may still have been saved, so this never says that it failed. */
const NO_ANSWER = "MGR did not answer. Check your connection, then try again.";

export type CommandFailureDetail = {
  message: string;
  kind: "definitive" | "unknown";
  status?: number;
  code?: string;
  issues?: InputIssue[];
};

export function classifyCommandFailure(error: unknown, resumed = false): CommandFailureDetail {
  const value = error as { message?: unknown; status?: unknown; code?: unknown } | null;
  const status = typeof value?.status === "number" ? value.status : undefined;
  const code = typeof value?.code === "string" ? value.code : undefined;
  // A rejection that is not an Error (a thrown string or bare object) has no
  // safe text of its own; show customer copy, never the internal command name (#762).
  const message = error instanceof Error ? error.message : "The request did not finish. Try again.";
  const definitive = !(error instanceof CommandResponseError && error.outcomeUnknown) && canRetireCommandFailure(status ?? 0, resumed, code);
  return { message, kind: definitive ? "definitive" : "unknown", ...(status === undefined ? {} : { status }), ...(code ? { code } : {}), ...(error instanceof CommandResponseError && error.issues ? { issues: error.issues } : {}) };
}

/** A server failure names the correlation ID its log line carries, worded as RouteErrorView words a page's. */
function withReference(message: string, status: number, correlationId?: string) {
  return status >= 500 && correlationId ? `${message.replace(/\.$/, "")}. Reference: ${correlationId}` : message;
}

export type CommandProvenance = { origin: Exclude<CommandOrigin, "chat"> }
  | { origin: "chat"; conversationId: string; previewToken: string };

export async function command(breweryId: string, name: string, input: unknown, requestId: string = crypto.randomUUID(), expectedContext?: CommandContextExpectation, provenance?: CommandProvenance, signal?: AbortSignal) {
  const res = await fetch("/api/command", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ breweryId, name, input, requestId, ...(expectedContext ? { expectedContext } : {}), ...provenance }),
  }).catch(error => {
    if (!signal) notifyDataChanged(breweryId);
    if (signal?.aborted) throw error; // The caller stopped the request, so nobody waits for a message.
    // The browser's own text, such as "Failed to fetch", is for programmers.
    throw new Error(NO_ANSWER, { cause: error });
  });
  const json = await res.json().catch(() => null) as { ok?: boolean; data?: unknown; requestId?: string; correlationId?: string; error?: Partial<PublicError> } | null;
  // Successful query envelopes omit requestId. Unknown outcomes may have
  // committed, so invalidate on failures too; never automatically retry writes.
  const validStatus = res.status >= 200 && res.status < 300;
  if ((!signal && (!json?.ok || !validStatus)) || (validStatus && json?.ok && json.requestId)) notifyDataChanged(breweryId);
  // Proxies and gateways can answer with HTML or an empty body; only trust the envelope.
  // A lapsed session answers 401: the sign-in page says the session expired and returns here; queued writes are Program 15.
  // ponytail: the transport navigates because no shell-level session handler exists yet; a typed
  // SessionExpired the app shell catches is the upgrade path once one does
  if (res.status === 401) {
    const signIn = new URL(location.pathname.startsWith("/portal") ? "/portal/login" : "/login", location.origin);
    signIn.search = String(new URLSearchParams({ error: "expired", next: location.pathname + location.search }));
    location.assign(signIn.href);
    throw new CommandResponseError("session expired", 401);
  }
  if (typeof json?.ok !== "boolean" || json.ok && !validStatus) throw new Error(`${NO_ANSWER} (${res.status})`);
  if (!json.ok) throw new CommandResponseError(withReference(json.error?.message ?? `request failed (${res.status})`, res.status, json.correlationId), res.status, json.error?.code, json.error?.issues, json.error?.outcomeUnknown);
  return json.data;
}

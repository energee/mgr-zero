// lib/commands/use-command-form.ts — the two client-side command lifecycles.
// useCommandAction is the primitive: run one command, hold busy/error (rendered
// by CommandFormMessage as role="alert"), refresh on success unless the
// caller opts out. useCommandForm
// adds the open/close and reset a mutation form needs (rendered in
// components/mgr/command-form.tsx), and hands back its `run` so a sheet's
// secondary verb (Remove, Delete, Clear) shares the one error slot that closing
// clears (#447). Its `setError` lets a form clear a refusal when the field it
// names is edited (#1492). It ignores a close while its command is in flight, so
// no sheet needs its own guard. Forms own only their fields and how to build the command input.
"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { useBrewery, useCommandContext } from "@/lib/brewery-provider";
import { beginRecovery, finishRecovery, inFlightRequests, readRecoveries, RECOVERY_CHANGED, type RecoveryAttempt } from "./recovery";
import { classifyCommandFailure, command, type CommandFailureDetail, type CommandProvenance } from "./client";
import { inputErrorPresentation, type FieldErrors } from "./field-errors";

/** Options for useCommandAction's run; see the comment on run. */
export type CommandRunOptions = { requestId?: string; refresh?: boolean; target?: string; durable?: boolean; owner?: RecoveryAttempt["owner"]; provenance?: CommandProvenance; onSent?: (requestId: string) => void; onFailure?: (failure: CommandFailureDetail) => void };
export type CommandAction = {
  busy: boolean;
  succeeded: string | null;
  error: string | null;
  failure: CommandFailureDetail | null;
  fieldErrors: FieldErrors;
  setError: Dispatch<SetStateAction<string | null>>;
  run: (name: string, input: unknown, onSuccess?: (data: unknown) => void, options?: CommandRunOptions) => Promise<boolean>;
  pending: RecoveryAttempt | null | undefined;
  blocked: boolean;
};

export function useCommandAction(actionTarget?: string, validationFields: readonly string[] = []): CommandAction {
  const breweryId = useBrewery();
  const expectedContext = useCommandContext();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<CommandFailureDetail | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  // What this form is sending now; it is busy while anything remains.
  const sending = useRef<string[]>([]);
  const [succeeded, setSucceeded] = useState<string | null>(null);
  const clearFailure: Dispatch<SetStateAction<string | null>> = useCallback(next => {
    setError(next);
    setFailure(null);
    setFieldErrors({});
  }, []);
  // Targeted irreversible actions share one lock across competing commands.
  // Undefined means storage has not been checked yet: `blocked` holds meanwhile, and only a
  // found `pending` says an earlier request is saved, so a form's note reads `pending`.
  const [recovery, setRecovery] = useState<{ context: typeof expectedContext; target: string; attempt: RecoveryAttempt | null }>();
  // This instance's own first send is not an earlier unresolved request; other instances on the target still see it.
  const ownSend = useRef<string | null>(null);
  useEffect(() => {
    if (actionTarget === undefined) return;
    let hadPending = false;
    const refresh = () => {
      try {
        const attempt = readRecoveries(sessionStorage, expectedContext).find(row => row.target === actionTarget && row.requestId !== ownSend.current) ?? null;
        setRecovery({ context: expectedContext, target: actionTarget, attempt });
        if (hadPending && !attempt) {
          setError(null); setFailure(null);
          router.refresh();
        }
        hadPending = attempt !== null;
      } catch (cause) {
        setRecovery(undefined);
        setError(cause instanceof Error ? cause.message : "Saved requests could not be read.");
      }
    };
    refresh();
    window.addEventListener(RECOVERY_CHANGED, refresh);
    return () => window.removeEventListener(RECOVERY_CHANGED, refresh);
  }, [actionTarget, expectedContext, router]);
  const pending = recovery?.context === expectedContext && recovery.target === actionTarget ? recovery.attempt : undefined;
  const blocked = actionTarget !== undefined && pending !== null;

  // Resolves true on success, so a caller that navigates away can wait for it.
  // `refresh: false` skips the post-success router.refresh() for a caller that
  // must keep its client state on screen (the Confirm order review, whose
  // server page redirects once the order is no longer submitted). `target`
  // names the row a per-row caller acts on, so an unresolved request blocks
  // only that row (see recoveryKey); leave it out everywhere else. A caller
  // passes `requestId` only to start a deliberate new exact attempt, and reads
  // the id actually sent (it may be a resumed saved attempt) from `onSent`.
  // `durable: false` skips the saved request for a read or a one-time secret.
  // `owner` marks a saved request that its own screen recovers (see recovery.ts).
  async function run(name: string, input: unknown, onSuccess?: (data: unknown) => void, { requestId, refresh = true, target = actionTarget, durable = true, owner, provenance, onSent, onFailure }: CommandRunOptions = {}) {
    // A double tap repeats a write whose answer is still coming, so it says nothing. A changed one still reports it was not sent.
    const send = JSON.stringify([name, target, input]);
    if (durable && sending.current.includes(send)) return false;
    sending.current.push(send);
    setBusy(true);
    setError(null);
    setFailure(null);
    setFieldErrors({});
    setSucceeded(null);
    let saved: ReturnType<typeof beginRecovery> | undefined;
    try {
      if (durable) saved = beginRecovery(sessionStorage, expectedContext, location.pathname, name, input, { requestId, target, owner, provenance, exclusiveTarget: actionTarget !== undefined });
      const sent = saved?.attempt ?? { name, input, requestId: requestId ?? crypto.randomUUID(), expectedContext, provenance };
      inFlightRequests.add(sent.requestId);
      if (saved && !saved.resumed) ownSend.current = sent.requestId;
      let data: unknown;
      try {
        if (saved && typeof window !== "undefined") window.dispatchEvent(new Event(RECOVERY_CHANGED));
        onSent?.(sent.requestId);
        data = await command(sent.expectedContext.breweryId ?? breweryId, sent.name, sent.input, sent.requestId, sent.expectedContext, sent.provenance);
      } finally { inFlightRequests.delete(sent.requestId); ownSend.current = null; }
      if (saved) finishRecovery(sessionStorage, saved.attempt);
      onSuccess?.(data);
      if (refresh) router.refresh();
      setSucceeded(sent.name);
      return true;
    } catch (err) {
      let detail = classifyCommandFailure(err, saved?.resumed);
      try {
        if (saved && detail.kind === "definitive") finishRecovery(sessionStorage, saved.attempt);
        else if (saved && typeof window !== "undefined") window.dispatchEvent(new Event(RECOVERY_CHANGED)); // finishRecovery already notifies.
      } catch (cause) {
        detail = { kind: "unknown", message: cause instanceof Error ? cause.message : "The saved request could not be updated." };
      }
      setFailure(detail);
      // A refusal on retry says nothing about the original write. Do not
      // invite edits to fields that must stay frozen until recovery.
      const presentation = saved?.resumed
        ? { error: `${detail.message} The original result is still unknown. Check the record before starting over.`, fieldErrors: {} }
        : inputErrorPresentation(detail, validationFields);
      setFieldErrors(presentation.fieldErrors);
      setError(presentation.error);
      onFailure?.(detail);
      return false;
    } finally {
      sending.current.splice(sending.current.indexOf(send), 1);
      setBusy(sending.current.length > 0);
    }
  }

  return { busy, succeeded, error, failure, fieldErrors, setError: clearFailure, run, pending, blocked };
}

/** One state object per sheet: initial values come from the row being edited (or blanks); reset restores them; patch sets several fields at once. */
export function useFields<T extends Record<string, string>>(initial: T) {
  const [v, setV] = useState(initial);
  const set = (k: keyof T) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const patch = (p: Partial<T>) => setV((s) => ({ ...s, ...p }));
  return { v, set, patch, reset: () => setV(initial) };
}

/** An optional field is sent only when filled. */
export const orUndef = (s: string) => s || undefined;

/**
 * reset runs on open as well as on close: an edit sheet's fields are seeded
 * from props, and only the render after a save's router.refresh() has the
 * saved values, so reseeding on close alone reopened the pre-save values and a
 * second Save reverted the edit (#441). reset must therefore restore the same
 * values the fields' useState starts from. defaultOpen opens on mount without
 * a reset, for a sheet prefilled from outside (a chat handoff, a deep link).
 */
export function useCommandForm(name: string, opts: { build: () => unknown; reset: () => void; onSuccess?: (data: unknown) => void; defaultOpen?: boolean; target?: string; validationFields?: readonly string[] }) {
  // A target locks the row across commands: a sheet that sends one of two commands (Cellar transfer) cannot
  // send the other while the first one's outcome is unknown.
  const { error, failure, fieldErrors, setError, run: runAction } = useCommandAction(opts.target, opts.validationFields);
  const [open, setOpenState] = useState(opts.defaultOpen ?? false);
  // The command in flight: `submitting` is the form's own verb, `busy` any.
  const [running, setRunning] = useState<string | null>(null);
  // A ref, not `running`: a close arriving in the same render as the send must already see it.
  const inFlight = useRef(false);

  /** Runs a secondary verb (Remove, Delete, Clear) in this sheet's error slot; options as in useCommandAction's run. */
  async function run(command: string, input: unknown, onSuccess?: (data: unknown) => void, options?: CommandRunOptions) {
    if (inFlight.current) return false;
    setRunning(command);
    inFlight.current = true;
    // The command has answered once onSuccess runs, so a callback that closes the sheet is let through.
    const settled = (data: unknown) => { inFlight.current = false; onSuccess?.(data); };
    try { return await runAction(command, input, settled, options); } finally { inFlight.current = false; setRunning(null); }
  }

  /** Opens or closes the sheet, resetting its fields and error. A close while a
   *  command is in flight is ignored: closing would wipe the fields and hide a
   *  refusal that lands afterwards. */
  function setOpen(next: boolean) {
    if (!next && inFlight.current) return;
    setOpenState(next);
    opts.reset();
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // A sheet is a form in a dialog portal; React bubbles its submit through
    // the tree, so an enclosing page form must never see it.
    e.stopPropagation();
    await run(name, opts.build(), data => { opts.onSuccess?.(data); setOpen(false); }, { target: opts.target });
  }

  return { open, setOpen, error, setError, failure, fieldErrors, submitting: running === name, busy: running !== null, submit, run };
}

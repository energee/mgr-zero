"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useCommandContext } from "@/lib/brewery-provider";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { discardRecovery, inFlightRequests, readRecoveries, RECOVERY_CHANGED, type RecoveryAttempt } from "@/lib/commands/recovery";
import { CommandRecoveryView } from "./views/command-recovery";
import { brandDraftKey, clearSavedBrand } from "@/lib/mgr/brand-draft";

export function CommandRecovery() {
  const context = useCommandContext();
  const router = useRouter();
  const [rows, setRows] = useState<RecoveryAttempt[]>([]);
  const { busy, error, setError, run } = useCommandAction();
  useEffect(() => {
    const refresh = () => {
      try { setRows(readRecoveries(sessionStorage, context).filter(row => !row.owner && !inFlightRequests.has(row.requestId))); setError(null); }
      catch (cause) { setError(cause instanceof Error ? cause.message : "Saved requests could not be read."); }
    };
    refresh(); window.addEventListener(RECOVERY_CHANGED, refresh);
    return () => window.removeEventListener(RECOVERY_CHANGED, refresh);
  }, [context, setError]);
  async function retry(requestId: string) {
    // Re-read scoped storage: a stale rendered row is never authority to replay,
    // and run would otherwise save and send it as a new request.
    let attempt: RecoveryAttempt | undefined;
    try { attempt = readRecoveries(sessionStorage, context).find(row => row.requestId === requestId); }
    catch (cause) { return setError(cause instanceof Error ? cause.message : "Saved requests could not be read."); }
    if (!attempt || attempt.owner) return setError("This request is no longer pending in this account.");
    // run resumes the saved attempt (same key and request id) and clears it on
    // success. The original form's callback may be gone, so reload to drop its
    // stale field state too.
    await run(attempt.name, attempt.input, () => {
      if (attempt.name === "upsert_brand" && !attempt.target) {
        try { clearSavedBrand(sessionStorage, brandDraftKey(context), attempt.input); }
        catch { setError("The brand was saved, but this tab could not clear its draft. Reload and check the brand before starting over."); return; }
      }
      location.reload();
    }, { requestId: attempt.requestId, target: attempt.target, provenance: attempt.provenance, refresh: false });
  }
  // Discard only after the user has checked the result: nothing is sent, and
  // the same record accepts a new submit again. The request may have run, so
  // refresh: browser Back would otherwise show pages from before it.
  function discard(requestId: string) {
    setError(null);
    try {
      const attempt = readRecoveries(sessionStorage, context).find(row => row.requestId === requestId);
      if (!attempt || attempt.owner) return setError("This request is no longer pending in this account.");
      if (!discardRecovery(sessionStorage, context, requestId)) return setError("This request is no longer pending in this account.");
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The saved request could not be discarded."); }
  }
  return <CommandRecoveryView rows={rows} busy={busy} error={error} onRetry={retry} onDiscard={discard} />;
}

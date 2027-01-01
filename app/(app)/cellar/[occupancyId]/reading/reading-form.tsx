// app/(app)/cellar/[occupancyId]/reading/reading-form.tsx — CommandForm for
// record_fermentation_reading: temperature always, gravity and pH optional
// (a quick temp check is a legitimate reading on its own). Gravity is typed in
// the reader's own unit (`unit`, resolved once by the page from
// get_gravity_unit) and converted to the stored degrees Plato on submit —
// record_fermentation_reading only ever receives Plato. Unreadable input is
// refused here rather than dropped: parseGravity answers INVALID_GRAVITY, the
// field says so and Save stays disabled, so a mistyped gravity cannot save a
// reading that silently has none.
// Every way out replaces this address (#2808): left in history, Back would reopen
// a finished sheet blank, ready to save a second reading.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useCommandContext } from "@/lib/brewery-provider";
import { CommandForm } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { FermentationReadingActionsView, FermentationReadingView, READING_PIN, type FermentationReadingIdentity, type FermentationReadingValues } from "@/components/mgr/views/fermentation-reading";
import { command } from "@/lib/commands/client";
import { readingRecoveryActions } from "@/lib/composer/offline-policy";
import {
  createReadingAttempt,
  discardOutbox,
  outboxDiscardConfirmation,
  readOutbox,
  readOutboxAttempt,
  sendOutboxAttempt,
  storeOutboxAttempt,
  visibleOutbox,
  type OutboxAttempt,
} from "@/lib/composer/outbox";
import { formatGravity, type GravityUnit } from "@/lib/mgr/gravity-unit";
import { readingTimeError, readingValidation } from "@/lib/mgr/fermentation-reading-view";
import type { StaffRole } from "@/lib/commands/registry";
import { dateTimeInput, dateTimeInputInstant } from "@/lib/date-format";

export function ReadingForm({ occupancyId, identity, unit, timeZone, startedAt, roles, prior, priorAt, overdueSince, openByDefault = false, returnHref, nextHref }: {
  occupancyId: string;
  identity: FermentationReadingIdentity;
  unit: GravityUnit;
  timeZone: string;
  /** When the tank took this beer. */
  startedAt: string;
  roles: readonly StaffRole[];
  prior?: Partial<Pick<FermentationReadingValues, "tempF" | "gravity" | "ph">>;
  priorAt?: string;
  overdueSince?: string | null;
  openByDefault?: boolean;
  returnHref?: string;
  /** The next occupied tank's reading sheet; given, the footer offers Save and next tank (#1508). */
  nextHref?: string;
}) {
  const router = useRouter();
  const expectedContext = useCommandContext();
  const scope = { actorId: expectedContext.actorId, breweryId: expectedContext.breweryId ?? "", roles } as const;
  // Effects key on the role members, not the array a server refresh recreates.
  const rolesKey = roles.toSorted().join(",");
  const [open, setOpenState] = useState(openByDefault);
  const [tempF, setTempF] = useState("");
  const [gravity, setGravity] = useState("");
  const [ph, setPh] = useState("");
  const [note, setNote] = useState("");
  const [observedAt, setObservedAt] = useState("");
  const [observationInstant, setObservationInstant] = useState<string>();
  const [attempt, setAttemptState] = useState<OutboxAttempt | null>(null);
  const currentAttempt = useRef<OutboxAttempt | null>(null);
  const inFlight = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set from the submit button that sent the form: Save and next tank goes on to nextHref once the reading is sent.
  const goNext = useRef(false);
  const values = { observedAt, tempF, gravity, ph, note };
  const timeError = readingTimeError(observedAt, { timeZone, startedAt, instant: observationInstant });
  const validation = readingValidation(values, unit, timeError);
  const initializeObservation = useCallback(() => {
    const instant = new Date().toISOString();
    setObservedAt(dateTimeInput(instant, timeZone));
    setObservationInstant(instant);
  }, [timeZone]);

  useEffect(() => {
    if (openByDefault && !observedAt) queueMicrotask(() => initializeObservation());
  }, [openByDefault, observedAt, initializeObservation]);

  useEffect(() => {
    const fixId = new URLSearchParams(location.search).get("fixReading");
    if (!fixId) return;
    try {
      const original = visibleOutbox(readOutbox(localStorage), scope).find((entry) => entry.id === fixId && entry.input.occupancyId === occupancyId);
      if (!original || !readingRecoveryActions(original.state, roles).fixable) {
        queueMicrotask(() => setError("This saved reading is no longer available to fix. Check Pending readings and the tank history."));
        return;
      }
      queueMicrotask(() => {
        setTempF(String(original.input.tempF));
        setGravity(original.input.gravityPlato == null ? "" : formatGravity(original.input.gravityPlato, unit));
        setPh(original.input.ph == null ? "" : String(original.input.ph));
        setNote(original.input.note ?? "");
        setObservedAt(dateTimeInput(original.input.at, timeZone));
        setObservationInstant(original.input.at);
        setNotice("Check tank history before saving a new reading. The original stays in Pending readings until you discard it.");
        setOpenState(true);
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Offline outbox could not be read.";
      queueMicrotask(() => setError(message));
    }
  // The page is keyed to this signed-in scope; role changes remount it through the server layout.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [occupancyId, expectedContext.actorId, expectedContext.breweryId, rolesKey, timeZone]);

  const setAttempt = useCallback((next: OutboxAttempt | null) => {
    currentAttempt.current = next;
    setAttemptState(next);
  }, []);

  const reset = useCallback(() => {
    setTempF(""); setGravity(""); setPh(""); setNote(""); setObservedAt("");
    setObservationInstant(undefined);
    setAttempt(null); setError(null); setNotice(null);
  }, [setAttempt]);

  function setOpen(next: boolean) {
    if (inFlight.current) return;
    setOpenState(next);
    if (next && !observedAt) initializeObservation();
    if (!next) {
      reset();
      if (returnHref) router.replace(returnHref);
    }
  }

  useEffect(() => {
    if (!attempt) return;
    function reconcileAttempt() {
      if (inFlight.current) return;
      try {
        const current = readOutboxAttempt(localStorage, attempt!.id);
        if (current) { setAttempt(current); return; }
        setOpenState(false);
        reset();
        const href = goNext.current && nextHref ? nextHref : returnHref;
        if (href) router.replace(href);
        router.refresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Offline outbox could not be read.");
      }
    }
    const onStorage = (event: StorageEvent) => { if (event.storageArea === localStorage) reconcileAttempt(); };
    addEventListener("mgr-outbox-change", reconcileAttempt);
    addEventListener("storage", onStorage);
    return () => {
      removeEventListener("mgr-outbox-change", reconcileAttempt);
      removeEventListener("storage", onStorage);
    };
  }, [attempt, nextHref, reset, returnHref, router, setAttempt]);

  async function deliver(entry: OutboxAttempt) {
    setSubmitting(true); setError(null);
    try {
      const result = await sendOutboxAttempt(localStorage, entry.id, scope, command);
      if (result.status === "sent") {
        const href = goNext.current && nextHref ? nextHref : returnHref;
        setOpenState(false);
        reset();
        if (href) router.replace(href);
        router.refresh();
        return;
      }
      setAttempt(result.entry ?? entry);
      setError(result.entry?.lastError ?? (result.status === "permission_changed"
        ? "Your current role cannot send this reading."
        : "The reading response could not be confirmed. Retry uses the exact saved request."));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The reading response could not be confirmed."); }
    finally { setSubmitting(false); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (inFlight.current || (!currentAttempt.current && !validation.measurements)) return;
    inFlight.current = true;
    // Retry sends the saved reading, so it keeps the choice made when that reading was saved.
    if (!currentAttempt.current) goNext.current = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "next";
    setError(null); setNotice(null);
    try {
      if (currentAttempt.current) { await deliver(currentAttempt.current); return; }
      const next = createReadingAttempt(scope, {
        occupancyId,
        at: dateTimeInputInstant(observedAt, timeZone, observationInstant),
        ...validation.measurements!,
        note: note || undefined,
      }, `Record fermentation reading · ${identity.vessel}`);
      // Persistence is the gate: fetch is unreachable if this throws.
      storeOutboxAttempt(localStorage, next);
      setAttempt(next);
      if (navigator.onLine) await deliver(next);
      else setNotice("Reading saved to the outbox with this observation time. It will send when this account is back online.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Reading could not be saved to the outbox."); }
    finally { inFlight.current = false; }
  }

  function startFix() {
    if (inFlight.current) return;
    setAttempt(null);
    setError(null);
    setNotice("Review the fields and save a fresh request. The original attempt remains in the outbox.");
  }

  function discardAttempt() {
    if (inFlight.current || !attempt) return;
    const confirmation = outboxDiscardConfirmation([attempt]);
    if (!confirm(confirmation)) return;
    goNext.current = false; // A discarded reading ends the round here.
    try { discardOutbox(localStorage, scope, [attempt.id], confirmation); reset(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The queued reading was not discarded."); }
  }

  const recovery = attempt ? { state: attempt.state, discardLabel: `${identity.vessel} reading` } : undefined;
  const formId = "fermentation-reading-form";
  return (
    <CommandForm
      open={open}
      onOpenChange={setOpen}
      title="Reading"
      footer={E.pin(<FermentationReadingActionsView formId={formId} values={values} unit={unit} timeError={timeError} recovery={recovery} roles={roles} busy={submitting} next={Boolean(nextHref)} onFix={startFix} onDiscard={discardAttempt} />, READING_PIN)}
    >
      <FermentationReadingView
        formId={formId}
        values={values}
        identity={identity}
        unit={unit}
        timeZone={timeZone}
        prior={prior}
        priorAt={priorAt}
        overdueSince={overdueSince}
        timeError={timeError}
        locked={attempt !== null}
        busy={submitting}
        error={error}
        notice={notice}
        onChange={(field, value) => {
          if (field === "observedAt") setObservedAt(value);
          else if (field === "tempF") setTempF(value);
          else if (field === "gravity") setGravity(value);
          else if (field === "ph") setPh(value);
          else setNote(value);
        }}
        onSubmit={submit}
      />
    </CommandForm>
  );
}

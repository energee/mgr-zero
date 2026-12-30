"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import { useCommandContext } from "@/lib/brewery-provider";
import { ComposerPanelView } from "@/components/mgr/views/composer-panel";
import { OfflineOutboxView } from "@/components/mgr/views/composer";
import { ComposerLoadBoundary, ComposerUnavailableView } from "@/components/mgr/composer-load-boundary";
import { Button } from "@/components/ui/button";
import { command } from "@/lib/commands/client";
import { discardOutbox, dismissOutboxQuarantine, flushOutbox, outboxDiscardConfirmation, outboxQuarantineNotice, readingOutboxRow, readOutbox, sendOutboxAttempt, visibleOutbox, type OutboxAttempt } from "@/lib/composer/outbox";
import type { StaffRole } from "@/lib/commands/registry";
import { useIsMobile } from "@/hooks/use-mobile";

const ComposerConversation = lazy(() => import("@/components/mgr/composer-conversation"));

export const isComposerShortcut = (event: { key?: string; metaKey?: boolean; ctrlKey?: boolean }) =>
  event.key?.toLowerCase() === "k" && Boolean(event.metaKey || event.ctrlKey);

export function Composer({ roles, timeZone, chatConfigured, askMgr }: { roles: readonly StaffRole[]; timeZone: string; chatConfigured: boolean; askMgr: boolean }) {
  const expectedContext = useCommandContext();
  const breweryId = expectedContext.breweryId ?? "";
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [outboxOpen, setOutboxOpen] = useState(false);
  const [outboxBusy, setOutboxBusy] = useState(false);
  const [outboxEntries, setOutboxEntries] = useState<OutboxAttempt[]>([]);
  // Why the outbox list may be incomplete: set-aside entries or a read failure.
  const [outboxNotice, setOutboxNotice] = useState<string | null>(null);

  function changeOpen(nextOpen: boolean) {
    if (nextOpen) {
      setHasOpened(true);
      if (!isMobile) setFocusRequest((request) => request + 1);
    }
    setOpen(nextOpen);
  }

  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (!isComposerShortcut(event)) return;
      event.preventDefault();
      setHasOpened(true);
      setOpen(true);
      setFocusRequest((request) => request + 1);
    };
    addEventListener("keydown", focus); return () => removeEventListener("keydown", focus);
  }, []);

  function refreshOutbox() {
    const scope = { actorId: expectedContext.actorId, breweryId, roles };
    try {
      setOutboxEntries(visibleOutbox(readOutbox(localStorage), scope));
      setOutboxNotice(outboxQuarantineNotice(localStorage));
    } catch (cause) {
      setOutboxNotice(cause instanceof Error ? cause.message : "Offline outbox could not be read.");
    }
  }

  function dismissNotice() {
    try { dismissOutboxQuarantine(localStorage); refreshOutbox(); }
    catch (cause) { setOutboxNotice(cause instanceof Error ? cause.message : "The outbox notice could not be dismissed."); }
  }

  // A server refresh passes a new roles array with the same members; key the
  // effect on the members so it does not re-flush the outbox on every refresh.
  const rolesKey = roles.toSorted().join(",");
  useEffect(() => {
    const scope = { actorId: expectedContext.actorId, breweryId, roles };
    // Reading the outbox must never throw out of this effect: the Composer sits
    // in the staff layout, so an escape here errors every staff page (#463).
    const flush = async () => {
      if (!navigator.onLine) return;
      setOutboxBusy(true);
      try {
        await flushOutbox(localStorage, scope, command);
        refreshOutbox();
      } catch (cause) {
        refreshOutbox();
        setOutboxNotice(cause instanceof Error ? cause.message : "Offline outbox could not be sent.");
      } finally {
        setOutboxBusy(false);
      }
    };
    const onStorage = (event: StorageEvent) => { if (event.storageArea === localStorage) refreshOutbox(); };
    addEventListener("online", flush); addEventListener("mgr-outbox-change", refreshOutbox); addEventListener("storage", onStorage);
    // Do not start a replay for a scope React has already unmounted.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      refreshOutbox();
      void flush();
    });
    return () => {
      active = false;
      removeEventListener("online", flush);
      removeEventListener("mgr-outbox-change", refreshOutbox);
      removeEventListener("storage", onStorage);
    };
  }, [breweryId, expectedContext.actorId, rolesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function retryOutbox(id?: string) {
    const scope = { actorId: expectedContext.actorId, breweryId, roles }; setOutboxBusy(true);
    try {
      if (id) await sendOutboxAttempt(localStorage, id, scope, command);
      else await flushOutbox(localStorage, scope, command);
      refreshOutbox();
    } catch (cause) {
      refreshOutbox();
      setOutboxNotice(cause instanceof Error ? cause.message : "Offline outbox could not be sent.");
    } finally { setOutboxBusy(false); }
  }

  function discardEntries(ids: string[]) {
    const scope = { actorId: expectedContext.actorId, breweryId, roles };
    const confirmation = outboxDiscardConfirmation(outboxEntries.filter((entry) => ids.includes(entry.id)));
    if (!confirm(confirmation)) return;
    try { discardOutbox(localStorage, scope, ids, confirmation); refreshOutbox(); }
    catch (cause) { setOutboxNotice(cause instanceof Error ? cause.message : "The saved reading could not be discarded."); }
  }

  const outbox = outboxOpen && <>
    <OfflineOutboxView notice={outboxNotice ?? undefined} onDismissNotice={dismissNotice}
      rows={outboxEntries.map(entry => readingOutboxRow(entry, roles))} busy={outboxBusy}
      onRetry={id => void retryOutbox(id)} onRetryAll={() => void retryOutbox()}
      onDiscard={id => discardEntries([id])} onDiscardAll={() => discardEntries(outboxEntries.map(entry => entry.id))}
      onFix={() => changeOpen(false)} />
    <Button type="button" variant="ghost" className="self-start" onClick={() => setOutboxOpen(false)}>Close outbox</Button>
  </>;

  // Pending readings shows only with something in it: a saved reading, or a
  // notice about one set aside or an outbox that could not be read (#1512).
  const openOutbox = outboxEntries.length > 0 || outboxNotice !== null ? () => setOutboxOpen(true) : undefined;

  // Ask MGR is super-admin only (/api/chat refuses others). Everyone keeps the
  // outbox flush above, and the panel shows while saved readings wait.
  if (!askMgr && !openOutbox) return null;

  return <ComposerPanelView open={open} onOpenChange={changeOpen}>
    {/* Keep a started conversation mounted when closed: drafts and streams survive. */}
    {hasOpened && <ComposerLoadBoundary fallback={<ComposerUnavailableView failed outboxCount={outboxEntries.length} onOutbox={openOutbox}>{outbox}</ComposerUnavailableView>}>
      <Suspense fallback={<ComposerUnavailableView outboxCount={outboxEntries.length} onOutbox={openOutbox}>{outbox}</ComposerUnavailableView>}>
        <ComposerConversation timeZone={timeZone} chatConfigured={chatConfigured && askMgr} open={open} onOpenChange={changeOpen} focusRequest={focusRequest} outboxCount={outboxEntries.length} onOutbox={openOutbox}>{outbox}</ComposerConversation>
      </Suspense>
    </ComposerLoadBoundary>}
  </ComposerPanelView>;
}

"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useBrewery, useCommandContext } from "@/lib/brewery-provider";
import { BatchCompletionView, type BatchCompletionPreview } from "@/components/mgr/views/batch-completion";
import { classifyCommandFailure, command } from "@/lib/commands/client";
import { batchCompletionState } from "@/lib/mgr/production-workflow";
import {
  canCloseBatchCompletion,
  isCurrentBatchCompletionReview,
  type BatchCompletionPhase,
} from "@/lib/mgr/batch-completion-state";

type Batch = { id: string; label: string };

export function BatchCompletionForm({ batches }: { batches: Batch[] }) {
  const breweryId = useBrewery();
  const expectedContext = useRef(useCommandContext());
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // The list as the dialog opened: the refresh on save drops the completed batch, and its receipt still names it.
  const [listed, setListed] = useState(batches);
  const [batchId, setBatchId] = useState("");
  const [preview, setPreview] = useState<BatchCompletionPreview | null>(null);
  const [confirmInTank, setConfirmInTank] = useState(false);
  // Null until a day is picked; until then the sheet shows the preview's today.
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [phase, setPhase] = useState<BatchCompletionPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const inFlight = useRef(false);
  const reviewSequence = useRef(0);
  const selectedBatchId = useRef("");
  const emptiedOn = pickedDay ?? preview?.today ?? "";

  async function review(id: string) {
    if (inFlight.current || phase === "unknown" || phase === "saved") return;
    const startedReview = ++reviewSequence.current;
    // Reviewing the same batch again after a refusal keeps the day already picked.
    if (id !== selectedBatchId.current) setPickedDay(null);
    selectedBatchId.current = id;
    setBatchId(id);
    setPreview(null);
    setConfirmInTank(false);
    setError(null);
    setPhase(id ? "loading" : "idle");
    if (!id) return;
    try {
      const next = await command(breweryId, "get_batch_completion_preview", { batchId: id }) as BatchCompletionPreview;
      if (!isCurrentBatchCompletionReview(startedReview, reviewSequence.current, id, selectedBatchId.current)) return;
      setPreview(next);
      setPhase("ready");
    } catch (cause) {
      if (startedReview !== reviewSequence.current) return;
      setError(cause instanceof Error ? cause.message : "Could not review this batch");
      setPhase("idle");
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (inFlight.current || (phase !== "ready" && phase !== "unknown") || !preview || preview.batchId !== batchId || batchCompletionState(preview, confirmInTank) !== "ready") return;
    inFlight.current = true;
    const reviewedBatchId = preview.batchId;
    const retrying = phase === "unknown";
    if (!requestId.current) requestId.current = crypto.randomUUID();
    setError(null);
    setPhase("submitting");
    try {
      setPreview(await command(breweryId, "complete_batch", {
        batchId: reviewedBatchId,
        completedOn: emptiedOn,
        // Bind the acknowledgement to the exact volume reviewed; the server refuses if tanks changed.
        ...(confirmInTank && preview.inTankRequiresConfirmation ? { confirmInTankBbl: preview.inTankBbl } : {}),
      }, requestId.current, expectedContext.current) as BatchCompletionPreview);
      requestId.current = null;
      setPhase("saved");
      router.refresh();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not complete this batch";
      setError(message);
      if (classifyCommandFailure(cause, retrying).kind === "definitive") {
        requestId.current = null;
        setPreview(null);
        setConfirmInTank(false);
        setPhase("idle");
      } else {
        setPhase("unknown");
      }
    } finally {
      inFlight.current = false;
    }
  }

  function changeOpen(next: boolean) {
    if (!next && (inFlight.current || !canCloseBatchCompletion(phase))) return;
    setOpen(next);
    if (next) { setListed(batches); return; }
    reviewSequence.current += 1;
    selectedBatchId.current = "";
    setConfirmInTank(false);
    setPickedDay(null);
    setBatchId(""); setPreview(null); setError(null); setPhase("idle"); requestId.current = null;
  }

  return <BatchCompletionView batches={open ? listed : batches} open={open} onOpenChange={changeOpen}
    batchId={batchId} preview={preview} phase={phase} error={error}
    confirmInTank={confirmInTank} onConfirmInTank={setConfirmInTank}
    emptiedOn={emptiedOn} onEmptiedOn={setPickedDay}
    onReview={review} onSubmit={submit} />;
}

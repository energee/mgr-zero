// Staff effect adapter for the shared editor; all writes reuse update_draft_order.
// Changes not saved yet are kept in this tab (lib/mgr/order-draft.ts) and come back after a reload (#2757).
"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { useKeptChecked } from "@/components/mgr/kept-entries";
import { EditDraftOrderView, type EditDraftOrderModel } from "@/components/mgr/views/edit-draft-order";
import { useCommandContext } from "@/lib/brewery-provider";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { editDraftKey, readEditDraft, writeEditDraft, type EditDraftFields } from "@/lib/mgr/order-draft";

const RESTORED = "Restored the changes you had not saved.";
const CHANGED = "This draft changed since you edited it, so your unsaved changes were not restored.";
const NOT_RESTORED = "The changes you had not saved could not be restored. Enter them again.";
const NOT_KEPT = "Your changes could not be kept in this tab. They are lost if you leave the page before saving.";

export function EditDraftForm({ orderId, expectedLines, model }: {
  orderId: string;
  /** Line id to quantity as this page read them. Every draft save gives the lines new ids, so an older page's save is refused. */
  expectedLines: Record<string, number>;
  model: EditDraftOrderModel;
}) {
  const router = useRouter();
  const action = useCommandAction();
  const key = editDraftKey(useCommandContext(), orderId);
  const checked = useKeptChecked();
  // Fixed when the page loads: a later refresh must not vouch for changes typed over the older draft.
  const [saved] = useState((): EditDraftFields => ({
    shipToId: model.shipToId, requestedShipDate: model.requestedShipDate, poNumber: model.poNumber, pickup: model.pickup, lines: model.lines,
  }));
  // Fixed too, so that a refresh cannot send older changes under the newer lines' ids.
  const [openedLines] = useState(expectedLines);
  const [fields, setFields] = useState(saved);
  const [notice, setNotice] = useState<string | null>(null);
  // The server drew this page without the tab's storage, so the kept changes come in after it loads.
  useEffect(() => {
    function restore() {
      try {
        const kept = readEditDraft(sessionStorage.getItem(key), saved);
        if (kept === "saved" || kept === "changed") {
          sessionStorage.removeItem(key);
          if (kept === "changed") setNotice(CHANGED);
        } else if (kept) {
          setFields(kept);
          setNotice(RESTORED);
        }
      } catch { setNotice(NOT_RESTORED); }
    }
    if (checked) restore();
  }, [key, saved, checked]);
  function change(next: EditDraftFields) {
    setFields(next);
    try {
      // Cleared first: a write that fails must not leave older changes to come back.
      sessionStorage.removeItem(key);
      // A form put back to the saved draft has nothing to restore.
      if (JSON.stringify(next) !== JSON.stringify(saved)) writeEditDraft(sessionStorage, key, saved, next);
      if (notice === NOT_KEPT) setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  }
  function startOver() {
    sessionStorage.removeItem(key);
    setFields(saved);
    setNotice(null);
    action.setError(null);
  }
  // `busy` clears before the order page opens. Until then the lines here are the replaced ones, so a second save would be refused.
  return <EditDraftOrderView model={model} busy={action.busy || action.succeeded !== null} error={action.error}
    fields={fields} onChange={change} notice={notice && <DraftNotice onStartOver={notice === RESTORED ? startOver : undefined} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice>}
    onSave={changes => { void action.run("update_draft_order", { orderId, expectedLines: openedLines, ...changes }, () => {
      sessionStorage.removeItem(key);
      router.push(`/orders/${orderId}`);
    }, { target: orderId }); }} />;
}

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

export function EditDraftForm({ orderId, model }: { orderId: string; model: EditDraftOrderModel }) {
  const router = useRouter();
  const action = useCommandAction();
  const key = editDraftKey(useCommandContext(), orderId);
  const checked = useKeptChecked();
  // Fixed when the page loads: a later refresh must not vouch for changes typed over the older draft.
  const [saved] = useState((): EditDraftFields => ({
    shipToId: model.shipToId, requestedShipDate: model.requestedShipDate, poNumber: model.poNumber, pickup: model.pickup, lines: model.lines,
  }));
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
  return <EditDraftOrderView model={model} busy={action.busy} error={action.error}
    fields={fields} onChange={change} notice={notice && <DraftNotice onStartOver={notice === RESTORED ? startOver : undefined} whileTyping={notice === NOT_KEPT}>{notice}</DraftNotice>}
    onSave={changes => { void action.run("update_draft_order", { orderId, ...changes }, () => {
      sessionStorage.removeItem(key);
      router.push(`/orders/${orderId}`);
    }, { target: orderId }); }} />;
}

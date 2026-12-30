// Staff effect adapter for the shared editor; all writes reuse update_draft_order.
"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { EditDraftOrderView, type EditDraftOrderModel } from "@/components/mgr/views/edit-draft-order";
import { QueryFeedback } from "@/components/mgr/query-feedback";
import { useCommandQuery } from "@/components/mgr/query-provider";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function EditDraftForm({ orderId, expectedLines, timeZone, model }: {
  orderId: string;
  /** Line id to quantity as this page read them. Every draft save gives the lines new ids, so an older page's save is refused. */
  expectedLines: Record<string, number>;
  timeZone: string;
  model: EditDraftOrderModel;
}) {
  const router = useRouter();
  const action = useCommandAction();
  // Stock is read once, as the page opens, and again only on Try again; a disabled query never reads on its own. A read
  // refused because the session ended or the role changed leaves this page, which would lose what was typed here.
  const stock = useCommandQuery<{ sku_id: string; qty: number }[]>("get_atp", {}, false);
  const { refetch } = stock;
  // Also true again when a save finishing in this tab cancelled the opening read (subscribeToCommandChanges).
  const unread = !stock.isFetchedAfterMount && stock.fetchStatus === "idle";
  useEffect(() => { if (unread) void refetch(); }, [unread, refetch]);
  // `busy` clears before the order page opens. Until then the lines here are the replaced ones, so a second save would be refused.
  return <EditDraftOrderView model={model} atp={stock.data}
    feedback={<QueryFeedback timeZone={timeZone} showCheckedAt={false} error={stock.error} paused={stock.isPaused} updatedAt={stock.dataUpdatedAt} retry={() => void refetch()} />}
    busy={action.busy || action.succeeded !== null} error={action.error}
    onSave={changes => { void action.run("update_draft_order", { orderId, expectedLines, ...changes }, () => {
      router.push(`/orders/${orderId}`);
    }, { target: orderId }); }} />;
}

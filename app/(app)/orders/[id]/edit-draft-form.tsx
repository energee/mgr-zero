// Staff effect adapter for the shared editor; all writes reuse update_draft_order.
"use client";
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
  // Read in the browser, as New order does: stock only informs the seller, so a slow or failed read holds up neither the page nor a save.
  const stock = useCommandQuery<{ sku_id: string; qty: number }[]>("get_atp", {});
  // `busy` clears before the order page opens. Until then the lines here are the replaced ones, so a second save would be refused.
  return <EditDraftOrderView model={model} atp={stock.data}
    feedback={<QueryFeedback timeZone={timeZone} showCheckedAt={false} error={stock.error} paused={stock.isPaused} updatedAt={stock.dataUpdatedAt} retry={() => void stock.refetch()} />}
    busy={action.busy || action.succeeded !== null} error={action.error}
    onSave={changes => { void action.run("update_draft_order", { orderId, expectedLines, ...changes }, () => {
      router.push(`/orders/${orderId}`);
    }, { target: orderId }); }} />;
}

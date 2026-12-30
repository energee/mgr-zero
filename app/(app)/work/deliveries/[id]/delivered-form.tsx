// Live command adapter for the shared delivery/refusal and leave-for-later controls.
"use client";

import { DeliveryOutcomeForm } from "@/components/mgr/views/confirm-delivery";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useCommandContext } from "@/lib/brewery-provider";
import { deliveryDraftKey, initialDeliveryDraft, type ConfirmDeliveryLineView } from "@/lib/mgr/confirm-delivery-view";
import { useCommandAction } from "@/lib/commands/use-command-form";

/** `signers`: who signed earlier deliveries to this ship-to, newest first (get_delivery_stop). */
type Props = {
  routeId: string; deliveryId: string; lines: ConfirmDeliveryLineView[]; transfer: boolean; signers: string[];
  heading: string; document: string; invoicedAtShip: boolean;
};

/**
 * Both verbs save their request under the stop's id, so an unresolved request
 * locks this stop's two actions and no other stop. A refused request saves
 * nothing: its message and the typed quantities stay on screen. Either verb
 * returns the driver to the route, where the next open stop is Next (#1505).
 * The newest earlier signer is a suggestion, not a name entered by this driver.
 */
export function DeliveredForm({ routeId, deliveryId, lines, transfer, signers, heading, document, invoicedAtShip }: Props) {
  const router = useRouter();
  const key = deliveryDraftKey(useCommandContext(), deliveryId);
  const { busy, pending, error, failure, run } = useCommandAction(deliveryId);
  function toRoute() {
    try { sessionStorage.removeItem(key); }
    catch { toast.error("The stop was saved, but this tab could not clear its entries."); }
    router.push(`/routes/${routeId}`);
  }
  return <DeliveryOutcomeForm key={key} draftKey={key} heading={heading} invoicedAtShip={invoicedAtShip}
    lines={lines} transfer={transfer} busy={busy} blocked={Boolean(pending) || failure?.kind === "unknown"} error={error}
    initial={initialDeliveryDraft()} receivedSuggestions={signers}
    onSubmit={(input) => void run("confirm_delivery", { deliveryId, ...input }, toRoute, { refresh: false })}
    onLeave={() => run("leave_delivery_for_later", { routeId, deliveryId }, () => {
      toast.success(`${document} left for a later route`);
      toRoute();
    }, { refresh: false })} />;
}

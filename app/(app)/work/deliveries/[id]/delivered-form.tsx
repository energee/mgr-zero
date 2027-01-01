// Live command adapter for the shared delivery/refusal and leave-for-later controls.
"use client";

import { E } from "@/components/mgr/e";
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

/** What this tab recorded for each stop it closed. Next.js keeps a page in the browser's history as it was first drawn,
 *  so Back can show a stop from before it was closed, even without a connection. A closed stop never opens again. */
const closed = new Map<string, string>();

/**
 * Both verbs save their request under the stop's id, so an unresolved request
 * locks this stop's two actions and no other stop. A refused request saves
 * nothing: its message and the typed quantities stay on screen. Either verb
 * returns the driver to the route, where the next open stop is Next (#1505).
 * The route replaces the stop in the browser's history, so Back skips it (#2776).
 * The newest earlier signer is a suggestion, not a name entered by this driver.
 */
export function DeliveredForm({ routeId, deliveryId, lines, transfer, signers, heading, document, invoicedAtShip }: Props) {
  const router = useRouter();
  const key = deliveryDraftKey(useCommandContext(), deliveryId);
  const { busy, pending, error, failure, run } = useCommandAction(deliveryId);
  const recorded = closed.get(key);
  if (recorded) return E.status(recorded, "ok");

  function toRoute(message: string) {
    closed.set(key, message);
    try { sessionStorage.removeItem(key); }
    catch { toast.error("The stop was saved, but this tab could not clear its entries."); }
    router.replace(`/routes/${routeId}`);
  }
  return <DeliveryOutcomeForm key={key} draftKey={key} heading={heading} invoicedAtShip={invoicedAtShip}
    lines={lines} transfer={transfer} busy={busy} blocked={Boolean(pending) || failure?.kind === "unknown"} error={error}
    initial={initialDeliveryDraft()} receivedSuggestions={signers}
    onSubmit={(input) => void run("confirm_delivery", { deliveryId, ...input }, () => toRoute("You recorded this stop"), { refresh: false })}
    onLeave={() => run("leave_delivery_for_later", { routeId, deliveryId }, () => {
      toast.success(`${document} left for a later route`);
      toRoute("You left this stop for a later route");
    }, { refresh: false })} />;
}

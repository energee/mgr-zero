// Live command adapter for the shared delivery/refusal and leave-for-later controls.
"use client";

import { DeliveryOutcomeForm } from "@/components/mgr/views/confirm-delivery";
import { useRouter } from "next/navigation";
import { useCommandAction } from "@/lib/commands/use-command-form";

/** `signers`: who signed earlier deliveries to this ship-to, newest first (get_delivery_stop). */
type Props = { routeId: string; deliveryId: string; lines: { key: string; title: string; qty: string }[]; transfer: boolean; signers: string[] };

/**
 * Both verbs save their request under the stop's id, so an unresolved request
 * locks this stop's two actions and no other stop. A refused request saves
 * nothing: its message and the typed quantities stay on screen. Either verb
 * returns the driver to the route, where the next open stop is Next (#1505).
 * Received by starts as the newest earlier signer and suggests the rest.
 */
export function DeliveredForm({ routeId, deliveryId, lines, transfer, signers }: Props) {
  const router = useRouter();
  const { busy, pending, error, failure, run } = useCommandAction(deliveryId);
  const toRoute = () => router.push(`/routes/${routeId}`);
  return <DeliveryOutcomeForm lines={lines} transfer={transfer} busy={busy} blocked={Boolean(pending) || failure?.kind === "unknown"} error={error}
    initialSignedBy={signers[0]} receivedSuggestions={signers}
    onSubmit={(input) => void run("confirm_delivery", { deliveryId, ...input }, toRoute, { refresh: false })}
    onLeave={() => void run("leave_delivery_for_later", { routeId, deliveryId }, toRoute, { refresh: false })} />;
}

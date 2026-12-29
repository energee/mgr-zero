"use client";

// Discard draft on the buyer's order page (#2533). It also drops this tab's unanswered save or submit of that
// draft: the order is cancelled, so the request can no longer apply, and the cart would stay locked on it.
import { DeleteCommandButton } from "@/app/(app)/delete-command-button";
import { DiscardDraftControl } from "@/components/mgr/views/discard-draft";
import { forgetPortalAttempt, type PortalScope } from "@/lib/portal-cart";

export function DiscardDraft({ orderId, name, scope }: { orderId: string; name: string; scope: PortalScope }) {
  return <DeleteCommandButton control={DiscardDraftControl} command="portal_discard_draft" input={{ orderId }} name={name} redirect={`/portal/orders/${orderId}`}
    onDeleted={() => forgetPortalAttempt(() => sessionStorage, scope, orderId)} />;
}

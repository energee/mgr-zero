"use client";

// Renders nothing. On the page of an order that was cancelled while still a draft, it clears what this browser kept for
// that draft (#2533). The page does this rather than the Discard draft button, so it also covers a discard by a
// coworker, in another tab, by the brewery, or finished with Retry saved request.
import { useEffect } from "react";
import { forgetPortalDraft, type PortalScope } from "@/lib/portal-cart";

export function ForgetDiscardedDraft({ orderId, scope }: { orderId: string; scope: PortalScope }) {
  useEffect(() => forgetPortalDraft(() => sessionStorage, () => localStorage, scope, orderId), [scope, orderId]);
  return null;
}

// components/mgr/pending-invitations.tsx — the line both shells and No brewery yet draw while an
// invitation waits for the signed-in person, who may not sign in again before it expires (#2767).
import { E } from "@/components/mgr/e";
import { plural } from "@/lib/mgr/plural";

export function PendingInvitations({ count }: { count: number }) {
  if (count === 0) return null;
  return E.nav(count === 1 ? "You have an invitation" : `You have ${plural(count, "invitation")}`, "Review and accept", "", undefined, "/invitations");
}

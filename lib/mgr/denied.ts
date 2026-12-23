// lib/mgr/denied.ts — the Permission denied screen's two pure halves (screen
// record Permission denied). Navigation hides what a role may not open, but a
// bookmarked URL still lands on the page, so an admin-only page checks the
// role and sends the visitor to deniedHref() with what was refused and the
// roles that would satisfy it. deniedCopy() is what that page then prints.
import { permissionDeniedWorkflow } from "./administration-workflow";
import { sentenceCase, staffRolesLabel } from "./labels";

export type Denied = { resource: string; roles: readonly string[]; needs: readonly string[] };

/** The three lines the Permission denied screen prints. */
export function deniedCopy({ resource, roles, needs }: Denied) {
  const list = needs.length ? needs.map(sentenceCase).join(" or ") : "Another role";
  return {
    note: `You do not have access to ${resource}.`,
    signedInAs: staffRolesLabel(roles),
    needs: list,
    hint: permissionDeniedWorkflow(needs).recovery,
  };
}

export const deniedHref = (resource: string, needs: readonly string[]) => `/denied?for=${encodeURIComponent(resource)}&needs=${encodeURIComponent(needs.join(","))}`;

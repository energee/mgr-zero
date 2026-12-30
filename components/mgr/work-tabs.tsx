// components/mgr/work-tabs.tsx — where each Work chip goes for a role
// (workHrefsFor, read by views/work-kind-tabs.tsx). Server pages
// and the client Orders list both call it, so it holds no code for one side only.
import { navFor, STAFF_NAV } from "@/lib/mgr/nav";
import type { StaffRole } from "@/lib/commands/registry";
import { WORK_HREFS } from "@/lib/mgr/work-view";

/** Each Work chip the role may open, keyed by chip identity, with its page. */
export function workHrefsFor(roles: readonly StaffRole[]) {
  const work = navFor(STAFF_NAV, roles).find(item => item.href === "/work");
  return Object.fromEntries(Object.entries(WORK_HREFS).filter(([, href]) => href === work?.href || work?.children?.some(item => item.href === href)));
}

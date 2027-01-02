// lib/mgr/record-empties-link.ts — Record empties on a finished delivery stop
// (#2529): the link to its customer's keg balance, and that page's way back.
import { canRun, type Ctx } from "@/lib/commands/registry";

/** The customer's keg balance, coming back to `from`. A transfer stop has no customer. The page needs
 *  get_keg_fleet: Sales may read the balance for a return, but the keg pages stay closed to Sales. */
export function recordEmptiesHref(ctx: Ctx, customerId: string | null | undefined, from: string) {
  if (customerId && canRun(ctx, "get_keg_fleet")) return `/kegs/customers/${customerId}?from=${from}`;
}

/** Customer keg balance's way back: the delivery stop or route that opened it (`?from=`), else Keg fleet (the view's own label).
 *  Only those app paths are accepted, so the link cannot send anyone off-site. */
export function kegBalanceBack(from: string | string[] | undefined): { backTo?: string; backHref: string } {
  if (typeof from === "string") {
    if (/^\/work\/deliveries\/[0-9a-f-]{36}$/.test(from)) return { backTo: "Delivery stop", backHref: from };
    if (/^\/routes\/[0-9a-f-]{36}$/.test(from)) return { backTo: "Delivery route", backHref: from };
  }
  return { backHref: "/kegs" };
}

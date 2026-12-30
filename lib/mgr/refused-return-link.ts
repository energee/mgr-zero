import { canRun, type Ctx } from "@/lib/commands/registry";

/** The refusal projection decides whether stock recovery still needs a credit. */
export function refusedReturnHref(ctx: Ctx, deliveryId: string, needsCredit: boolean | null | undefined) {
  if (needsCredit == null) return;
  const command = needsCredit ? "return_shipment" : "check_in_refused_return";
  if (canRun(ctx, command)) return `/work/deliveries/${deliveryId}/return`;
}

import { canRun, type Ctx } from "@/lib/commands/registry";

/** Billed refusals need a credit; deferred ones only need a stock check-in. */
export function refusedReturnHref(ctx: Ctx, deliveryId: string, timing: "now" | "on_delivery" | null | undefined) {
  if (!timing) return;
  const command = timing === "now" ? "return_shipment" : "check_in_refused_return";
  if (canRun(ctx, command)) return `/work/deliveries/${deliveryId}/return`;
}

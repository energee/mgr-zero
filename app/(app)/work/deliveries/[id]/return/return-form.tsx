"use client";
import { RefusedReturnFormView, type RefusedReturnModel } from "@/components/mgr/views/refused-return";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { fromTicks, toTicks } from "@/lib/mgr/quantity-input";

export function RefusedReturnForm({ deliveryId, routeId, model }: { deliveryId: string; routeId: string; model: RefusedReturnModel }) {
  const router = useRouter();
  const { busy, succeeded, pending, error, run } = useCommandAction(deliveryId);
  return <RefusedReturnFormView model={model} busy={busy || succeeded === "check_in_refused_return"} blocked={Boolean(pending)} error={error}
    onSubmit={(input) => run("check_in_refused_return", { deliveryId, ...input }, () => {
      let ticks = 0;
      for (const line of input.lines) for (const source of line.sources) ticks += toTicks(source.qty);
      toast.success(`Checked in ${fromTicks(ticks)}`);
      // Back must not reopen a form prefilled with the quantity just put into stock.
      router.replace(`/routes/${routeId}`);
    })} />;
}

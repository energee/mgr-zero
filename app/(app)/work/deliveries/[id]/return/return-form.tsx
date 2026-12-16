"use client";
import { RefusedReturnFormView, type RefusedReturnModel } from "@/components/mgr/views/refused-return";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function RefusedReturnForm({ deliveryId, model }: { deliveryId: string; model: RefusedReturnModel }) {
  const { busy, pending, error, run } = useCommandAction(deliveryId);
  return <RefusedReturnFormView model={model} busy={busy} blocked={Boolean(pending)} error={error}
    onSubmit={(input) => run("check_in_refused_return", { deliveryId, ...input })} />;
}

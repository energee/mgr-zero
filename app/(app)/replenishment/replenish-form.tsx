"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { ReplenishmentView } from "@/components/mgr/views/replenishment";
import { useCommandContext } from "@/lib/brewery-provider";
import { readRecoveries, RECOVERY_CHANGED } from "@/lib/commands/recovery";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { replenishmentLines, replenishmentShortage, replenishReason } from "@/lib/replenishment-form";
import type { ReplenishmentViewModel } from "@/lib/mgr/replenishment-view";
import { QuantityForm, ReleaseAllocationForm } from "./quantity-form";

export function ReplenishForm({ model, skus, workHrefs }: {
  model: ReplenishmentViewModel;
  skus: { id: string; name: string; active: boolean }[];
  workHrefs: Record<string, string>;
}) {
  const [fromLocationId, setFromLocationId] = useState(model.sources[0]?.id ?? "");
  const [qtys, setQtys] = useState<Record<string, string>>({});
  // Only untouched rows follow refreshed suggestions. Blank and zero are deliberate edits.
  const quantities = Object.fromEntries(model.suggestions.map(s => [s.skuId, qtys[s.skuId] ?? String(s.suggested)]));
  const router = useRouter();
  const lines = replenishmentLines(model.suggestions, quantities);
  const form = useCommandForm("create_replenishment_order", {
    build: () => ({ fromLocationId, toLocationId: model.locationId, lines }),
    reset: () => setQtys({}),
    onSuccess: data => toast.success("Replenishment order created", {
      description: shortage?.atSource ? `Confirmed. Short at ${source?.name}.` : "Confirmed and ready to pick.",
      action: { label: "Open order", onClick: () => router.push(`/orders/${(data as { order_id: string }).order_id}`) },
    }),
  });
  // A discarded request may have committed. Don't offer its quantities as a new order.
  const context = useCommandContext();
  const { failure, setError } = form;
  useEffect(() => {
    if (failure?.kind !== "unknown") return;
    function pendingId() {
      try {
        return readRecoveries(sessionStorage, context).find(row =>
          row.name === "create_replenishment_order" && (row.input as { toLocationId: string }).toLocationId === model.locationId)?.requestId;
      } catch (error) {
        setError(error instanceof Error ? error.message : "Saved requests could not be read.");
        return null;
      }
    }
    const sent = pendingId();
    if (!sent) return;
    function refresh() {
      const pending = pendingId();
      if (pending === null || pending === sent) return;
      setQtys({});
      setError(null);
    }
    window.addEventListener(RECOVERY_CHANGED, refresh);
    return () => window.removeEventListener(RECOVERY_CHANGED, refresh);
  }, [context, failure, model.locationId, setError]);

  const parValues = Object.fromEntries(model.suggestions.map(s => [s.skuId, s.par]));
  const standingValues = Object.fromEntries(model.allocations.map(a => [a.skuId, a.qty]));
  const source = model.sources.find(s => s.id === fromLocationId);
  const shortage = replenishmentShortage(lines, model.suggestions, model.stock, source);

  return <ReplenishmentView
    model={model}
    workHrefs={workHrefs}
    fromLocationId={fromLocationId}
    qtys={quantities}
    onSource={setFromLocationId}
    onQuantity={(skuId, qty) => setQtys(prev => ({ ...prev, [skuId]: qty }))}
    onSubmit={form.submit}
    quantityActions={model.canEdit && model.locationId ? <>
      <QuantityForm key={`par-${JSON.stringify(parValues)}`} locationId={model.locationId} locationName={model.locationName ?? ""} skus={skus} kind="par" values={parValues} />
      <QuantityForm key={`standing-${JSON.stringify(standingValues)}`} locationId={model.locationId} locationName={model.locationName ?? ""} skus={skus} kind="standing" values={standingValues} />
    </> : null}
    releaseAction={allocation => model.canEdit ? <ReleaseAllocationForm allocationId={allocation.id} sku={allocation.sku} qty={allocation.qty} /> : null}
    shortage={shortage?.note}
    feedback={<CommandFormMessage error={form.error} />}
    submitAction={E.pin(E.submit("Create replenishment order", {
      submitting: form.submitting,
      reason: replenishReason(fromLocationId, lines),
      busy: "Creating…",
    }))}
  />;
}

// Unsaved New PO entries, private to the actor, brewery and browser tab.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import { onlyActiveContract, prefillCost, type PoContract } from "./new-po-view";

const poDraft = z.object({
  vendorId: z.string(), expectedOn: z.string(),
  lines: z.array(z.object({ materialId: z.string(), qty: z.string(), cost: z.string(), lot: z.string(), prefilledCost: z.string().optional(), contractId: z.string().nullable().optional() })).min(1),
});
export type PoDraft = z.infer<typeof poDraft>;
const keptPoDraft = poDraft.extend({ sent: z.string().optional() });
export type KeptPoDraft = z.infer<typeof keptPoDraft>;

export function poDraftKey(context: CommandContextExpectation) {
  return `mgr:new-po:${context.actorId}:${context.breweryId}`;
}

/** Revalidate choices and auto-filled prices against today's options. A typed
 * price stays; an old prefill follows the current contract or clears with it.
 * `sent` ties an unanswered save to the shared exact-request recovery ledger. */
export function readPoDraft(saved: string | null, vendors: { id: string }[], materials: { id: string; label?: boolean; purchase_unit_cost_cents: number | null }[], contracts: PoContract[], today: string): KeptPoDraft | null {
  if (saved === null) return null;
  const kept = keptPoDraft.parse(JSON.parse(saved));
  // An unanswered request is frozen as sent; its recovery owns any retry.
  if (kept.sent !== undefined) return kept;
  const vendorId = vendors.some(vendor => vendor.id === kept.vendorId) ? kept.vendorId : "";
  return {
    ...kept, vendorId,
    lines: kept.lines.map(line => {
      const material = materials.find(material => material.id === line.materialId);
      if (!material) return { ...line, materialId: "", cost: "", lot: "", prefilledCost: "" };
      const current = prefillCost(onlyActiveContract(contracts, vendorId, material.id, today)?.unit_cost_cents, material);
      return { ...line, cost: line.prefilledCost !== undefined && line.cost === line.prefilledCost ? current : line.cost, prefilledCost: current };
    }),
  };
}

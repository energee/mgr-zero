// Unsaved New PO entries, private to the actor, brewery and browser tab.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const poDraft = z.object({
  vendorId: z.string(), expectedOn: z.string(),
  lines: z.array(z.object({ materialId: z.string(), qty: z.string(), cost: z.string(), lot: z.string() })).min(1),
});
export type PoDraft = z.infer<typeof poDraft>;

export function poDraftKey(context: CommandContextExpectation) {
  return `mgr:new-po:${context.actorId}:${context.breweryId}`;
}

/** Unavailable choices come back blank, never silently replaced. A removed
 * material also loses its price and expected lot. Malformed storage reaches the form. */
export function readPoDraft(saved: string | null, vendors: { id: string }[], materials: { id: string }[]): PoDraft | null {
  if (saved === null) return null;
  const kept = poDraft.parse(JSON.parse(saved));
  return {
    ...kept,
    vendorId: vendors.some(vendor => vendor.id === kept.vendorId) ? kept.vendorId : "",
    lines: kept.lines.map(line => materials.some(material => material.id === line.materialId)
      ? line : { ...line, materialId: "", cost: "", lot: "" }),
  };
}

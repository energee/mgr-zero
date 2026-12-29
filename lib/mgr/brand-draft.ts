import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const fields = z.object({
  name: z.string(), alias: z.string(), style: z.string(), abv: z.string(),
  description: z.string(), category: z.string(), priceGroupId: z.string(), hops: z.string(),
});

export function brandDraftKey(context: CommandContextExpectation) {
  return `mgr:new-brand:${context.actorId}:${context.breweryId}`;
}

/** Keep partially typed values, but never save a reference to a group that was removed. */
export function readBrandDraft(saved: string | null, groups: { id: string }[]) {
  if (saved === null) return null;
  const draft = fields.parse(JSON.parse(saved));
  if (!groups.some(group => group.id === draft.priceGroupId)) draft.priceGroupId = "";
  return draft;
}

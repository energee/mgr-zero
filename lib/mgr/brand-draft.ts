import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const fields = z.object({
  name: z.string(), alias: z.string(), style: z.string(), abv: z.string(),
  description: z.string(), category: z.string(), priceGroupId: z.string(), hops: z.string(),
});

export function brandDraftKey(context: CommandContextExpectation) {
  return `mgr:new-brand:${context.actorId}:${context.breweryId}`;
}

/** Compare the same normalized fields the command sends, including a partially typed ABV. */
export function brandInput(f: z.infer<typeof fields>) {
  return {
    name: f.name, alias: f.alias.trim() || undefined, style: f.style || undefined, abv: f.abv ? Number(f.abv) : undefined,
    description: f.description || undefined, category: f.category || undefined, priceGroupId: f.priceGroupId || undefined, hops: f.hops || undefined,
  };
}

/** A retry can finish on another page, after the user has started a different brand. */
export function clearSavedBrand(storage: Storage, key: string, input: unknown) {
  const saved = storage.getItem(key);
  if (saved === null) return;
  const draft = fields.parse(JSON.parse(saved));
  if (JSON.stringify(brandInput(draft)) === JSON.stringify(input)) storage.removeItem(key);
}

export function readBrandDraft(saved: string | null, groups: { id: string }[], categories: string[]) {
  if (saved === null) return null;
  const draft = fields.parse(JSON.parse(saved));
  if (!groups.some(group => group.id === draft.priceGroupId)) draft.priceGroupId = "";
  if (!categories.includes(draft.category)) draft.category = "";
  return draft;
}

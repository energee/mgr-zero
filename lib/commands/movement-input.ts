// lib/commands/movement-input.ts — the input schema of the record_movement
// command. It registers no command, so the Composer panel (a client bundle)
// can validate a proposal against it without pulling in the inventory
// commands (tests/boundary.test.ts). inventory.ts and preview.ts use it too.
import { z } from "zod";
import { US_STATE_CODES } from "@/lib/mgr/enums";

export const movementInput = z.object({
  lotId: z.string().uuid().optional().describe("The finished-goods lot of this stock; omit for stock with no lot"),
  skuId: z.string().uuid(), locationId: z.string().uuid(), binId: z.string().uuid(),
  qty: z.number().min(-9_999_999_999.99).max(9_999_999_999.99).refine(n => n !== 0, "qty cannot be 0").describe("Signed change in units of the SKU: positive adds stock, negative removes it"), // numeric(12,2)
  // Order-owned sale/transfer movements stay behind their atomic workflows. The Record movement form lists these in this order.
  type: z.enum(["opening_balance", "production_in", "adjustment", "depletion",
                "destruction", "loss", "sample", "festival_removal", "return_in"]).describe("The kind of movement; it decides the sign of qty and which other fields apply"),
  saleChannelId: z.string().uuid().optional(),
  destState: z.enum(US_STATE_CODES).optional(),
  note: z.string().optional(),
  countedOn: z.string().date().optional().describe("For an adjustment only: the brewery-local day of the count; left out means today. Not in the future, not before the books opened and after the end of every filed report period; a negative qty also needs that stock on hand that day and every day since"),
});
export type MovementInput = z.infer<typeof movementInput>;
export type MovementKind = MovementInput["type"];

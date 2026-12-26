// app/(app)/planning/draft-button.tsx — a Planning vendor group's verb: one
// draft PO for that vendor's buyable gaps (draft_purchase_order_from_requirements,
// which drafts one PO per resolved vendor; a group holds one vendor, #1516). It opens the
// order it drafted, or the list if the answer is not exactly one.
"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function DraftButton({ materialIds }: { materialIds: string[] }) {
  const { busy, succeeded, error, run } = useCommandAction();
  const router = useRouter();
  // `busy` clears before the page it opens has loaded; `succeeded` keeps the button off so a second click drafts nothing.
  if (materialIds.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <CommandFormMessage error={error} />
      <Button className="w-full md:w-fit md:self-end" disabled={busy || succeeded !== null} onClick={() => run("draft_purchase_order_from_requirements", { materialIds }, data => {
        const { purchaseOrderIds } = data as { purchaseOrderIds: string[] };
        router.push(purchaseOrderIds.length === 1 ? `/purchase-orders/${purchaseOrderIds[0]}` : "/purchase-orders");
      })}>
        Create purchase order
      </Button>
    </div>
  );
}

// app/(app)/packaging/label-order-button.tsx — Create label order on a Labels
// row of the Packaging page: draft_label_order for that canning date, then the
// new draft PO. A refusal (no label vendor, already drafted, nothing to order,
// a label bought in packs) shows in the row. Each date saves its request under
// its own recovery target, so an unresolved order on one date never blocks
// another date's button (see recoveryKey).
"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandAction } from "@/lib/commands/use-command-form";

/** `title` is the row's date as shown ("Wed, Dec 23"); it completes the button's accessible name. */
export function LabelOrderButton({ plannedOn, title, late }: { plannedOn: string; title: string; late: boolean }) {
  const router = useRouter();
  const { busy, error, run } = useCommandAction();
  // `busy` clears before the push to the new PO finishes; `done` keeps the button off so a second click drafts nothing.
  const [done, setDone] = useState(false);
  const create = () => run("draft_label_order", { plannedOn }, data => {
    setDone(true);
    router.push(`/purchase-orders/${(data as { purchaseOrderId: string }).purchaseOrderId}`);
  }, { target: `label-order:${plannedOn}` });
  return (
    <div className="flex flex-col items-end gap-1">
      {E.act(busy ? "Creating…" : <>Create label order<span className="sr-only"> for {title}</span></>, late ? "attention" : "primary", undefined, create, busy || done)}
      <CommandFormMessage error={error} />
    </div>
  );
}

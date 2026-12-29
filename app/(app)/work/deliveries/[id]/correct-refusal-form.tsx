// Correct a refusal: an Admin says how much of the beer a driver marked refused
// was really delivered. Shown on a finished stop while that beer is outstanding.
"use client";

import { Fragment, useState } from "react";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { refusalCorrectionState, type ConfirmDeliveryLineView } from "@/lib/mgr/confirm-delivery-view";

/** `lines`: each line with refused beer still outstanding, `qty` that amount. */
export function CorrectRefusalForm({ deliveryId, billedAtShip, lines }: { deliveryId: string; billedAtShip: boolean; lines: ConfirmDeliveryLineView[] }) {
  const [delivered, setDelivered] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const draft = refusalCorrectionState(lines, delivered, reason);
  const form = useCommandForm("correct_refused_delivery", {
    build: () => ({ deliveryId, reason, lines: draft.corrected }),
    reset: () => { setDelivered({}); setReason(""); },
    target: deliveryId, // an unanswered correction blocks another on this stop only
  });
  return <CommandForm open={form.open} onOpenChange={form.setOpen} title="Correct a refusal" trigger={E.btn("Correct a refusal", "g")}>
    <form onSubmit={form.submit} className="flex flex-col gap-3">
      {E.note(`${billedAtShip ? "The invoice already charges for this beer and does not change." : "The customer is billed for this beer on the stop's invoice."} This cannot be undone.`)}
      <fieldset disabled={form.submitting} className="flex min-w-0 flex-col gap-3">
        {draft.rows.map((line) => <Fragment key={line.key}>
          {E.edit(`${line.title} · delivered`, line.value, "number", undefined, {
            id: `delivered-${line.key}`, min: 0, max: Number(line.qty), step: 0.01, error: line.error, note: `${line.qty} refused, still outstanding`,
            onChange: (value) => setDelivered({ ...delivered, [line.key]: value }),
          })}
        </Fragment>)}
        {E.edit("Reason", reason, "text", undefined, { id: "correct-refusal-reason", required: true, maxLength: 500, onChange: setReason })}
      </fieldset>
      <CommandFormMessage error={form.error} />
      {E.pin(<IrreversibleSubmit label="Record correction" reason={draft.reason} submitting={form.submitting} />)}
    </form>
  </CommandForm>;
}

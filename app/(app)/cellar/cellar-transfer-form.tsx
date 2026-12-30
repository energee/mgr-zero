"use client";
import { useId, useState } from "react";
import { E } from "@/components/mgr/e";
import { ButtonGroup } from "@/components/ui/button-group";
import { Button } from "@/components/ui/button";
import { CellarLossMenu } from "./cellar-loss-menu";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { CellarTransferView, CellarTransferFooter } from "@/components/mgr/views/cellar-transfer";
import { onlyOccupancy, transferReason, transferSubmission, type CellarTransferViewModel, type TransferFields, type TransferOccupancy, type TransferVessel } from "@/lib/mgr/cellar-transfer-view";
import { useCommandForm } from "@/lib/commands/use-command-form";

/** `disabled` is the map's actionsOff: no tank holds beer, and the map's note says why (#1115).
 *  `fromId` scopes the sheet to its tank; otherwise it starts on the only open tank.
 *  `plannedBatches` are the unstarted plans an empty destination tank may start (toBatchId), and `brands`
 *  the brands a new batch may take (split_batch), and `recipes` (list_recipes) name the recipe it takes (splitRecipe). `today` is the brewery's date, the default and latest transfer day.
 *  `addVesselHref` links to Add vessel when the source is the only vessel; null for a role that cannot add one. */
export function CellarTransferForm({ occupancies, vessels, plannedBatches, brands, recipes, today, addVesselHref, disabled, fromId = onlyOccupancy(occupancies) }: { occupancies: TransferOccupancy[]; vessels: TransferVessel[]; plannedBatches: CellarTransferViewModel["plannedBatches"]; brands: CellarTransferViewModel["brands"]; recipes: CellarTransferViewModel["recipes"]; today: string; addVesselHref: string | null; disabled?: boolean; fromId?: string }) {
  const formId = useId();
  const transferFromId = occupancies.some(o => o.occupancy_id === fromId && o.bbl > 0) ? fromId : "";
  const empty = { fromId: transferFromId, toId: "", volume: "", loss: "", keepBbl: null, toBatchId: "", newBrandId: "", on: today };
  const [fields, setFields] = useState<TransferFields>(empty);
  const model = { ...fields, occupancies, vessels, plannedBatches, brands, recipes, today, addVesselHref };
  const submission = transferSubmission(model);
  const reason = transferReason(model);
  const form = useCommandForm(submission.command, {
    build: () => submission.input,
    // One lock for both commands, so a changed resubmit cannot move the same beer twice.
    target: "cellar-transfer",
    reset: () => setFields(empty),
  });
  const sources = occupancies.filter(o => o.bbl >= 0 && (!fromId || o.occupancy_id === fromId));
  const transfer = <CommandForm open={form.open} onOpenChange={form.setOpen} title="Cellar transfer" trigger={<Button type="button" variant="outline" disabled={disabled} className="flex-1">Transfer</Button>} footer={E.pin(<CellarTransferFooter formId={formId} submitting={form.submitting} reason={reason} />)}>
    <form id={formId} onKeyDown={stopEnterSubmit} onSubmit={event => { if (reason || form.submitting) { event.preventDefault(); return; } void form.submit(event); }} className="flex flex-col gap-3">
      <CellarTransferView model={model} onChange={patch => setFields(current => ({ ...current, ...patch }))} submitting={form.submitting} footer={null} messages={<CommandFormMessage error={form.error} />} />
    </form>
  </CommandForm>;
  return <ButtonGroup aria-label="Transfer actions" className="w-full md:w-fit">
    {transfer}
    {sources.length > 0 && <CellarLossMenu sources={sources} today={today} />}
  </ButtonGroup>;
}

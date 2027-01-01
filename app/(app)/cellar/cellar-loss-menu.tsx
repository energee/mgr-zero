"use client";

import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { DropdownMenu } from "radix-ui";
import { useId, useRef, useState } from "react";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { Icon } from "@/components/mgr/icon";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { Button } from "@/components/ui/button";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { occupancyIdentity, type TransferOccupancy } from "@/lib/mgr/cellar-transfer-view";
import { CellarReleaseForm } from "./cellar-release-form";

export function CellarLossMenu({ sources, today }: { sources: TransferOccupancy[]; today: string }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  // Freeze the reviewed balance. A refresh must never increase an acknowledged loss.
  const [source, setSource] = useState<TransferOccupancy | null>(null);
  const [releaseSource, setReleaseSource] = useState<TransferOccupancy | null>(null);
  const releaseGroups = Map.groupBy(sources, tank => tank.bbl === 0 ? "Counted and empty" : "Free a tank, count packages later");
  const lossSources = sources.filter(tank => tank.bbl > 0 && tank.has_transfer_out);
  const [lostOn, setLostOn] = useState(today);
  const [confirmed, setConfirmed] = useState(false);
  const form = useCommandForm("record_cellar_loss", {
    target: "cellar-transfer",
    build: () => ({ occupancyId: source!.occupancy_id, confirmInTankBbl: source!.bbl, lostOn }),
    reset: () => { setLostOn(today); setConfirmed(false); },
  });
  const reason = !lostOn || lostOn > today ? "Choose a loss date no later than today." : !confirmed ? "Confirm the tank is empty." : null;
  return <>
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button ref={trigger} type="button" variant="outline" size="icon" aria-label="More transfer actions"><Icon icon={ArrowDown01Icon} /></Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} onCloseAutoFocus={event => { if (form.open || releaseSource) event.preventDefault(); }}
          className="z-50 max-h-(--radix-dropdown-menu-content-available-height) max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
          {[...releaseGroups].map(([label, tanks]) => <DropdownMenu.Group key={label}>
            <DropdownMenu.Label className="px-2 py-1 text-xs text-muted-foreground">{label}</DropdownMenu.Label>
            {tanks.map(tank => <DropdownMenu.Item key={tank.occupancy_id} asChild onSelect={() => {
              trigger.current?.focus();
              setReleaseSource(tank);
            }}>
              <Button type="button" variant="ghost" className="h-auto w-full justify-start whitespace-normal text-left">
                {tank.vessel_name} · {occupancyIdentity(tank)} · {tank.bbl === 0 ? "Free tank" : `${tank.bbl} bbl`}
              </Button>
            </DropdownMenu.Item>)}
          </DropdownMenu.Group>)}
          {lossSources.length > 0 && <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 py-1 text-xs text-muted-foreground">Record what is left as loss</DropdownMenu.Label>
            {lossSources.map(tank => <DropdownMenu.Item key={tank.occupancy_id} asChild onSelect={() => {
              trigger.current?.focus();
              setSource(tank);
              form.setOpen(true);
            }}>
              <Button type="button" variant="ghost" className="h-auto w-full justify-start whitespace-normal text-left">
                {tank.vessel_name} · {occupancyIdentity(tank)} · {tank.bbl} bbl
              </Button>
            </DropdownMenu.Item>)}
          </DropdownMenu.Group>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    {releaseSource && <CellarReleaseForm source={releaseSource} today={today} onClose={() => {
      setReleaseSource(null);
      trigger.current?.focus();
    }} />}
    {source && <CommandForm open={form.open} onOpenChange={form.setOpen} title="Record what is left as loss"
      footer={E.pin(<IrreversibleSubmit formId={formId} label={`Record ${source.bbl} bbl as loss`} reason={reason} submitting={form.submitting} />)}>
      <form id={formId} onSubmit={event => {
        if (reason || form.submitting) { event.preventDefault(); return; }
        void form.submit(event);
      }}>
        <fieldset className="flex flex-col gap-3" disabled={form.submitting}>
          {E.fld(source.vessel_name ?? "Source tank", occupancyIdentity(source))}
          <p>This cannot be undone. Do not count packaged beer as loss.</p>
          {E.edit("Lost on", lostOn, "date", undefined, { max: today, required: true, onChange: day => { setLostOn(day); setConfirmed(false); } })}
          <label className="flex items-center justify-between gap-3">
            {source.vessel_name} is empty. All {source.bbl} bbl were lost.
            {E.sw(confirmed, `Confirm ${source.bbl} bbl lost from ${source.vessel_name}`, setConfirmed, form.submitting)}
          </label>
        </fieldset>
        <CommandFormMessage error={form.error} />
      </form>
    </CommandForm>}
  </>;
}

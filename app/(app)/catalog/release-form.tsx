// app/(app)/catalog/release-form.tsx — live portal release sheets (admin and
// sales). ReleaseForm is Release for ordering (release_sku) on a Planning or
// Batches batch row, or Release on a Brand page SKU row; EditReleaseForm
// (update_release) and WithdrawRelease (withdraw_release) act on an unwithdrawn
// release's row under its SKU on the Brand page.
// The drawings are components/mgr/views/release.tsx.
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { E } from "@/components/mgr/e";
import { CommandForm, CommandFormFooter, CommandFormMessage, editTrigger } from "@/components/mgr/command-form";
import { EditReleaseView, ReleaseView } from "@/components/mgr/views/release";
import { ConfirmDeleteControl } from "@/components/mgr/views/confirm-delete";
import { useCommandAction, useCommandForm } from "@/lib/commands/use-command-form";
import { bbl, releaseCommand, releaseRowView, updateReleaseCommand, type ReleaseForm as Form, type ReleaseRow } from "@/lib/mgr/release-view";

/** `forms` are the sources to choose from (batchReleaseForms gives one, skuReleaseForms several); the first is the default.
 *  The trigger reads `triggerLabel`: Release on a Brand page SKU row, Release for ordering on Planning and Batches.
 *  Its accessible name is the form's `title`, which starts with those words and names the batch or package. */
export function ReleaseForm({ title, forms, triggerLabel = "Release for ordering" }: { title: string; forms: Form[]; triggerLabel?: string }) {
  const [form, setForm] = useState(forms[0]);
  const reset = () => setForm(forms[0]);
  const command = releaseCommand(form);
  const sheet = useCommandForm(command.name, { build: () => command.input, reset });
  const line = (index: number, change: Partial<Form["lines"][number]>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) }));
  return (
    <CommandForm open={sheet.open} onOpenChange={sheet.setOpen} title={title} trigger={<Button variant="outline" size="sm" aria-label={title}>{triggerLabel}</Button>}>
      <form onSubmit={(event) => { if (command.reason) { event.preventDefault(); return; } void sheet.submit(event); }} className="flex flex-col gap-4">
        <ReleaseView form={form} sources={forms}
          controls={{
            source: (key) => setForm(forms.find((f) => f.key === key) ?? forms[0]),
            include: (index, include) => line(index, { include }),
            qty: (index, qty) => line(index, { qty }),
            wholesaleBbl: (wholesaleBbl) => setForm((f) => ({ ...f, wholesaleBbl })),
            shipsFrom: (shipsFrom) => setForm((f) => ({ ...f, shipsFrom })),
            ordersCloseOn: (ordersCloseOn) => setForm((f) => ({ ...f, ordersCloseOn })),
          }}
          messages={<CommandFormMessage error={sheet.error} />}
          footer={<CommandFormFooter>{E.submit("Release for ordering", { submitting: sheet.submitting, reason: command.reason })}</CommandFormFooter>} />
      </form>
    </CommandForm>
  );
}

export function EditReleaseForm({ release, today }: { release: ReleaseRow; today: string }) {
  // A release with a pool edits the batch's barrels too; its quantity is blank when the package has no limit of its own.
  const saved = { qty: release.qty == null ? "" : String(release.qty), ordersCloseOn: release.orders_close_on ?? "", wholesaleBbl: release.pool_bbl == null ? undefined : bbl(release.pool_bbl) };
  const [qty, setQty] = useState(saved.qty);
  const [ordersCloseOn, setOrdersCloseOn] = useState(saved.ordersCloseOn);
  const [wholesaleBbl, setWholesaleBbl] = useState(saved.wholesaleBbl);
  const reset = () => { setQty(saved.qty); setOrdersCloseOn(saved.ordersCloseOn); setWholesaleBbl(saved.wholesaleBbl); };
  const command = updateReleaseCommand(release, qty, ordersCloseOn, today, wholesaleBbl);
  // Releases of one batch share its pool, so an unanswered edit of one holds the others. The prefix keeps this
  // apart from Record brew day, which locks on the bare batch id.
  const sheet = useCommandForm(command.name, { build: () => command.input, reset, target: release.batch_id ? `batch-releases:${release.batch_id}` : release.id });
  return (
    <CommandForm open={sheet.open} onOpenChange={sheet.setOpen} title={`Edit release · ${release.sku_name}`} trigger={editTrigger(`${releaseRowView(release).title} · ${release.sku_name}`)}>
      <form onSubmit={(event) => { if (command.reason) { event.preventDefault(); return; } void sheet.submit(event); }} className="flex flex-col gap-4">
        <EditReleaseView qty={qty} ordersCloseOn={ordersCloseOn} confirmed={release.confirmed}
          pool={wholesaleBbl === undefined ? undefined : { wholesaleBbl, plannedBbl: release.planned_bbl }}
          controls={{ qty: setQty, ordersCloseOn: setOrdersCloseOn, wholesaleBbl: setWholesaleBbl }}
          messages={<CommandFormMessage error={sheet.error} />}
          footer={<CommandFormFooter>{E.submit("Save release", { submitting: sheet.submitting, reason: command.reason })}</CommandFormFooter>} />
      </form>
    </CommandForm>
  );
}

export function WithdrawRelease({ release }: { release: ReleaseRow }) {
  const { busy, error, run } = useCommandAction();
  return <ConfirmDeleteControl title="Withdraw release" triggerLabel="Withdraw" size="sm" busy={busy} error={error} busyLabel="Withdrawing…" dismissLabel="Keep release"
    name={`Withdraw this release of ${release.sku_name}?`}
    warning="Buyers can no longer order from it. Orders already submitted stay; handle them at Confirm order."
    onDelete={() => run("withdraw_release", { releaseId: release.id })} />;
}

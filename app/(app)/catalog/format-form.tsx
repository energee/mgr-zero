"use client";

import { useId, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { FormatFooter, FormatView } from "@/components/mgr/views/format";
import { E } from "@/components/mgr/e";
import { submitReason } from "@/lib/mgr/submit-reason";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { validFormatRows } from "@/lib/format-edit-rules";
import { formatCommandInput, formatControls, formatNameError, formatSizing, toFormatViewProps, type FormatSnapshot, type FormatViewModel } from "@/lib/mgr/format-view";

/** `takenNames`: the other packaged formats' names, so Create is withheld for one already used.
 *  `canSetPalletFit`: the caller is Admin, the only role that sets a pallet fit; a composed
 *  format is created without one (create_composed_format takes none) and gets it on edit. */
export function FormatForm({ format, materials, contents, deleteAction, canCompose = false, componentOptions = [], takenNames = [], canSetPalletFit = false }: { format?: FormatSnapshot["format"]; materials?: ReactNode; contents?: ReactNode; deleteAction?: ReactNode; canCompose?: boolean; componentOptions?: { id: string; name: string }[]; takenNames?: readonly string[]; canSetPalletFit?: boolean } = {}) {
  const router = useRouter();
  const formId = useId();
  const initial = toFormatViewProps({ format: format ? { ...format, composed: format.composed || canCompose } : { id: "new", name: "", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: null } });
  const [model, setModel] = useState(initial);
  const [components, setComponents] = useState([{ id: "", qty: "1" }]);
  const patch = (next: Partial<FormatViewModel>) => setModel(previous => ({ ...previous, ...next }));
  const sizing = formatSizing(model);
  const creatingComposed = !format && model.composed;
  const taken = formatNameError(sizing.name, takenNames);
  const valid = !taken && sizing.valid && (!creatingComposed || validFormatRows(components, componentOptions.map(option => option.id), false));
  const form = useCommandForm(creatingComposed ? "create_composed_format" : "upsert_format", {
    target: format?.id,
    validationFields: ["name"],
    build: () => creatingComposed ? { name: sizing.name, packageType: model.packageType, components: components.map(row => ({ childFormatId: row.id, qty: Number(row.qty) })) } : formatCommandInput(model, format),
    reset: () => { setModel(initial); setComponents([{ id: "", qty: "1" }]); },
    onSuccess: data => { if (!format) router.push(`/catalog/formats/${(data as { id: string }).id}`); },
  });
  const controls = formatControls(model, patch);
  return <CommandForm open={form.open} onOpenChange={next => { if (!form.submitting) form.setOpen(next); }} title={format ? "Edit format" : "New format"} trigger={<Button variant="outline" size="sm">{format ? "Edit format" : "New format"}</Button>}
    // Pinned under the scrolling body, so Save and Delete stay in reach of a long form.
    footer={<FormatFooter deleteAction={deleteAction} save={E.submit(format ? "Save format" : "Create format", { form: formId, submitting: form.submitting, disabled: !valid, reason: taken ? submitReason(["a name no other format uses"]) : null })} />}>
    <FormatView formId={formId} model={model} controls={controls} editing={Boolean(format)} canSetPalletFit={canSetPalletFit && !creatingComposed} canCompose={!format || canCompose} materials={materials} contents={contents}
      componentOptions={componentOptions} componentRows={components} onComponentRowsChange={setComponents}
      onSubmit={event => { if (!valid) { event.preventDefault(); return; } void form.submit(event); }}
      nameError={taken ?? form.fieldErrors.name}
      messages={<CommandFormMessage error={form.error} />}
      footer={null}
    />
  </CommandForm>;
}

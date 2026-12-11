// components/mgr/views/proposal.tsx — one change an agent proposed: what it does,
// its fields by name, how to undo it, and the person's decision. ProposalCard is
// that change alone; the Changes to approve list shows one card per waiting change.
// A person may edit a field's value in place before approving (ProposalEditing).
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { DirectionIcon } from "@/components/mgr/icon";
import type { ProposalViewModel } from "@/lib/mgr/proposal-view";

/** A changed field reads "old, arrow, new", the old one struck through; a screen reader hears "was … now …".
 *  A field an edit leaves as it is says so. */
function fieldDisplay({ value, was, unchanged }: ProposalViewModel["rows"][number]) {
  const changed = was !== undefined;
  return <span className="inline-flex flex-wrap items-baseline gap-1.5">
    {changed && <>
      <span className="text-muted-foreground line-through"><span className="sr-only">was </span>{was}</span>
      <DirectionIcon label={null} />
    </>}
    <span className={changed ? "font-medium text-foreground" : undefined}>{changed && <span className="sr-only">now </span>}{value}</span>
    {unchanged && <span className="text-muted-foreground">· unchanged</span>}
  </span>;
}

/** While a person edits the card, `values` holds each editable field's text, keyed by field. */
export type ProposalEditing = { values: Record<string, string>; change: (field: string, text: string) => void };

function fieldInput(row: ProposalViewModel["rows"][number], { values, change }: ProposalEditing, edit: NonNullable<ProposalViewModel["rows"][number]["edit"]>) {
  return <div className="py-2">{E.edit(edit.kind === "money" ? `${row.label} ($)` : row.label, values[row.field] ?? edit.text, "text", undefined, {
    onChange: text => change(row.field, text), inputMode: edit.kind === "text" ? undefined : "decimal",
    // The struck-through old value would vanish with the row, so it stays under the field.
    note: row.was === undefined ? undefined : <span className="text-sm text-muted-foreground">Was {row.was}</span>,
  })}</div>;
}

/** `title` replaces the description row, so the list can link it to the change's own page. With `editing`,
 *  each field the person may change is an input in its row's place; the rest still read as proposed. */
export function ProposalCard({ model, actions, title, editing }: { model: ProposalViewModel; actions?: ReactNode; title?: ReactNode; editing?: ProposalEditing }) {
  return <>
    {title ?? E.row(model.description, `Proposed by ${model.agentName}`)}
    {model.note && E.note(model.note.text, model.note.role)}
    {model.rows.map(row => <div key={row.field}>{editing && row.edit ? fieldInput(row, editing, row.edit) : E.row(row.label, fieldDisplay(row))}</div>)}
    {E.row("If this is wrong", model.undo)}
    {model.canDecide && (actions ?? E.btns(model.canEdit
      ? [["Approve", "p"], ["Edit", "g"], ["Decline", "g"]]
      : [["Approve", "p"], ["Decline", "g"]], "c3"))}
  </>;
}

/** `decide` is the live card, with its decision and editing. The inventory frame leaves it out, and so does
 *  the page of a change that is already decided, which passes false. */
export function ProposalView({ model, decide, backHref }: { model: ProposalViewModel; decide?: ReactNode; backHref?: string }) {
  return <>
    {E.back("Changes to approve", "Review change", undefined, backHref)}
    {decide || <ProposalCard model={model} />}
  </>;
}

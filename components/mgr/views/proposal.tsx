// components/mgr/views/proposal.tsx — one change an agent proposed: what it does,
// its fields by name, how to undo it, and the person's decision. ProposalCard is
// that change alone; the Changes to approve list shows one card per waiting or recently expired change.
// A person may edit a field's value in place before approving (ProposalEditing).
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { DirectionIcon } from "@/components/mgr/icon";
import type { ComparedValue, ProposalViewModel } from "@/lib/mgr/proposal-view";

type Row = ProposalViewModel["rows"][number];

/** A changed value reads "old, arrow, new", the old one struck through; a screen reader hears "was … now …".
 *  A value an edit leaves as it is says so. */
function comparedDisplay({ value, was, unchanged }: ComparedValue) {
  const changed = was !== undefined;
  if (!changed && !unchanged) return value;
  return <span className="inline-flex flex-wrap items-baseline gap-1.5">
    {changed && <>
      <span className="text-muted-foreground line-through"><span className="sr-only">was </span>{was}</span>
      <DirectionIcon label={null} />
    </>}
    <span className={changed ? "font-medium text-foreground" : undefined}>{changed && <span className="sr-only">now </span>}{value}</span>
    {unchanged && <span className="text-muted-foreground">· unchanged</span>}
  </span>;
}

/** A list item's fields read one to a line, each after its own label. */
function fieldDisplay({ value, was, unchanged }: Row) {
  if (typeof value === "string") return comparedDisplay({ value, was, unchanged });
  return value.map(field => <span key={field.label} className="block"><span className="font-medium text-foreground">{field.label}</span> {comparedDisplay(field)}</span>);
}

/** While a person edits the card, `values` holds each editable field's text, keyed by field. */
export type ProposalEditing = { values: Record<string, string>; change: (field: string, text: string) => void };

function fieldInput(row: Row, edit: NonNullable<Row["edit"]>, { values, change }: ProposalEditing) {
  return <div className="py-2">{E.edit(edit.kind === "money" ? `${row.label} ($)` : row.label, values[row.field] ?? edit.text, "text", undefined, {
    onChange: text => change(row.field, text), inputMode: edit.kind === "text" ? undefined : "decimal",
    // The struck-through old value would vanish with the row, so it stays under the field.
    note: row.was === undefined ? undefined : <span className="text-sm text-muted-foreground">Was {row.was}</span>,
  })}</div>;
}

/** Who proposed the change and when: "From Claude · Dec 11, 2026, 3:14 PM". `lead` is "From" or "Proposed by". */
export const proposalSource = (lead: string, { agentName, proposed }: ProposalViewModel) =>
  proposed ? `${lead} ${agentName} · ${proposed}` : `${lead} ${agentName}`;

/** `title` replaces the description row, so the list can link it to the change's own page. With `editing`,
 *  each field the person may change is an input in its row's place; the rest still read as proposed. */
export function ProposalCard({ model, actions, title, editing }: { model: ProposalViewModel; actions?: ReactNode; title?: ReactNode; editing?: ProposalEditing }) {
  let decisions = actions;
  if (model.canDecide && decisions === undefined) {
    const buttons: Parameters<typeof E.btns>[0] = [];
    if (model.canApprove) buttons.push(["Approve", "p"]);
    if (model.canEdit) buttons.push(["Edit", "g"]);
    buttons.push(["Decline", "g"]);
    decisions = E.btns(buttons, "c3");
  }
  return <>
    {title ?? E.row(model.description, proposalSource("Proposed by", model))}
    {model.requesterName && E.row("Requested by", model.requesterName)}
    {model.slackThreadHref && E.row("Conversation", <a href={model.slackThreadHref} target="_blank" rel="noopener noreferrer" className="underline">View Slack thread</a>)}
    {model.note && E.note(model.note.text, model.note.role)}
    {/* A row clips long text by default; nothing a person is approving may be hidden. */}
    {model.rows.map(row => <div key={row.field} className="[&_[data-slot=item-description]]:line-clamp-none [&_[data-slot=item-title]]:line-clamp-none">{editing && row.edit ? fieldInput(row, row.edit, editing) : E.row(row.label, fieldDisplay(row))}</div>)}
    {E.row("If this is wrong", model.undo)}
    {model.canDecide && decisions}
  </>;
}

/** `decide` is the live card, with its decision and editing. Pass false for a change that has already been decided. */
export function ProposalView({ model, decide, backHref }: { model: ProposalViewModel; decide?: ReactNode; backHref?: string }) {
  return <>
    {E.back("Changes to approve", "Review change", undefined, backHref)}
    {decide || <ProposalCard model={model} />}
  </>;
}

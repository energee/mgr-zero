// components/mgr/views/proposal.tsx — one change an agent proposed: what it does,
// its fields by name, how to undo it, and the person's decision. ProposalCard is
// that change alone; the Changes to approve list shows one card per waiting or recently expired change.
// A person may edit a field's value in place before approving (ProposalEditing).
import Link from "next/link";
import type { ReactNode } from "react";
import { E, ROW_LINK_COVER } from "@/components/mgr/e";
import { CommandFormFooter } from "@/components/mgr/command-form";
import { DirectionIcon, type IconSvgElement } from "@/components/mgr/icon";
import { timezoneLabel } from "@/lib/mgr/labels";
import type { ComparedValue, ProposalViewModel } from "@/lib/mgr/proposal-view";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";

type Row = ProposalViewModel["rows"][number];

/** Keep the proposed amount next to the item. On a narrow card its previous value sits below it. */
function comparison(was: string, next: ReactNode) {
  return <span className="inline-flex max-w-full flex-col-reverse items-end @sm:flex-row @sm:flex-wrap @sm:items-center @sm:justify-end @sm:gap-x-2">
    <span className="min-w-0 text-xs font-normal text-muted-foreground @sm:text-sm @sm:line-through">
      <span className="@sm:sr-only">was </span>{was}
    </span>
    {next}
  </span>;
}

function comparedDisplay({ value, was, unchanged }: ComparedValue) {
  if (unchanged) return <>{value} <span className="text-xs font-normal text-muted-foreground">· unchanged</span></>;
  if (was === undefined) return value;
  return comparison(was, <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-primary">
    <span className="hidden @sm:inline-flex"><DirectionIcon label={null} /></span>
    <span className="sr-only">now </span>{value}
  </span>);
}

/** Keep each value opposite its own label, including text that looks like another field. */
function fieldDisplay({ field, label, group, value, was, unchanged, quantity, removed }: Row) {
  if (typeof value === "string") return E.fld(label, comparedDisplay({ value, was, unchanged }));
  const amount = removed ? comparison(removed, E.status("Removed", "w")) : quantity && comparedDisplay(quantity);
  // Named quantities read on their own. Keep directional headings like “To ship” and “Refused” visible.
  const implicitGroup = group && quantity && (field.startsWith("outputs[") || field.startsWith("lines["));
  return <>
    {group && <div className={implicitGroup ? "sr-only" : undefined}>{E.ttl(group)}</div>}
    <div className="[&>dl>dd]:max-w-[55%] [&>dl>dd]:shrink-0 [&>dl>dd]:font-semibold">
      {amount ? E.fld(<span className="font-medium text-foreground">{label}</span>, amount) : <p className="py-1 text-sm font-medium">{label}</p>}
      {value.map(field => <div key={field.label} className="ps-3 [&>dl]:pt-0">{E.fld(field.label, comparedDisplay(field))}</div>)}
    </div>
  </>;
}

/** While a person edits the card, `values` holds each editable field's text, keyed by field. */
export type ProposalEditing = { values: Record<string, string>; change: (field: string, text: string) => void };

function fieldInput(row: Row, edit: NonNullable<Row["edit"]>, { values, change }: ProposalEditing) {
  const value = values[row.field] ?? edit.text;
  const onChange = (text: string) => change(row.field, text);
  let input;
  if (edit.kind === "date") {
    input = E.edit(row.label, value, "date", undefined, { onChange, required: true });
  } else if (edit.kind === "datetime") {
    input = E.edit(`${row.label} (brewery time)`, value, "datetime-local", undefined, {
      onChange, step: "1", required: true, help: timezoneLabel(edit.timeZone),
    });
  } else {
    const unit = edit.kind === "money" ? "$" : edit.unit;
    input = E.edit(unit && unit !== row.label ? `${row.label} (${unit})` : row.label, value, "text", undefined, {
      onChange, inputMode: edit.kind === "text" ? undefined : "decimal",
    });
  }
  return <div className="flex flex-col gap-1 py-1.5">
    {input}
    {value !== edit.text && typeof row.value === "string" && <span className="text-sm text-muted-foreground">Proposed: {row.value}</span>}
    {row.was !== undefined && <span className="text-sm text-muted-foreground">Was {row.was}</span>}
  </div>;
}

/** The review and the original Slack thread are separate link targets. */
export function proposalHeading({ title, subject, requesterName, agentName, proposed, slackThreadHref }: ProposalViewModel, list?: { href?: string; icon?: IconSvgElement }) {
  const heading = <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
    {subject && <span className="text-sm leading-snug font-medium text-primary">{title}</span>}
    <span className="text-base leading-snug font-semibold text-balance">{subject ?? title}</span>
  </span>;
  const thread = slackThreadHref && <a href={slackThreadHref} target="_blank" rel="noopener noreferrer"
    aria-label={`View Slack thread for ${subject ?? title}`} className="relative -my-1 inline-block py-1 text-primary underline underline-offset-2">Slack</a>;
  const source = <span className="block text-xs text-balance">
    {requesterName ?? `${list ? "From" : "Proposed by"} ${agentName}`}
    {requesterName ? <> via {thread || "Slack"}</> : thread && <> · {thread}</>}
    {proposed && ` · ${proposed}`}
  </span>;
  if (!list) return <>{E.group(heading)}{E.polite(source)}</>;
  if (!thread || !list.href) return E.nav(heading, source, "", list.icon, list.href);
  const review = <Link href={list.href} prefetch={rowLinkPrefetch(list.href)} className={ROW_LINK_COVER}>{heading}</Link>;
  return E.nav(review, source, "", list.icon);
}

/** The list supplies a linked `title` to open the change's own page. With `editing`,
 *  each field the person may change is an input in its row's place; the rest still read as proposed. */
export function ProposalCard({ model, actions, title, editing, feedback }: {
  model: ProposalViewModel; title?: ReactNode; editing?: ProposalEditing; feedback?: ReactNode;
  actions?: { disabled: boolean; approve: () => void; edit: () => void; cancel: () => void; decline: () => void };
}) {
  const { note } = model;
  const kind = (base: "p" | "g" | "ghost") => actions?.disabled ? `${base} disabled` as const : base;
  const verb = (action: string) => title ? E.verb(action, model.subject ?? model.title) : action;
  return <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card px-4 pb-2 wrap-anywhere text-card-foreground">
    <header className="[&>h2]:mt-2 [&_[data-row]]:pt-2 [&_[data-row]]:pb-0 [&_[data-slot=item-content]]:gap-0.5 [&_[data-slot=item-description]]:line-clamp-none [&_[data-slot=item-title]]:line-clamp-none">
      {title ?? proposalHeading(model)}
    </header>
    {note && (note.role === "status" ? <div role="status">{E.status(note.text, note.tone)}</div> : E.note(note.text, note.role))}
    {model.rows.length > 0 && <div className="@container divide-y divide-border/60 rounded-lg bg-background/40 px-3 py-0.5 tabular-nums [&_dd]:min-w-0 [&_dd]:font-medium [&_dl]:py-1 [&_h2]:mt-1">
      {model.rows.map(row => <div key={row.field}>
        {editing && row.edit ? fieldInput(row, row.edit, editing) : fieldDisplay(row)}
      </div>)}
    </div>}
    {(model.description || model.undo) && <div className="text-sm leading-snug text-pretty">
      {model.description && <p className="font-medium">{model.description}</p>}
      {model.undo && <p className="text-muted-foreground">{model.undo}</p>}
    </div>}
    {model.canDecide && <CommandFormFooter className="flex-row flex-wrap items-center justify-end pt-0 *:min-h-10 *:w-auto! *:px-4 md:*:min-h-9 [&>button:first-child:not(:last-child)]:me-auto">
      {editing
        ? E.btn(verb("Cancel"), kind("g"), undefined, actions?.cancel)
        : <>
          {E.btn(verb("Decline"), kind(model.canApprove ? "ghost" : "g"), undefined, actions?.decline)}
          {model.canEdit && E.btn(verb("Edit"), kind("g"), undefined, actions?.edit)}
        </>}
      {model.canApprove && E.btn(verb(editing ? "Approve my version" : "Approve"), kind("p"), undefined, actions?.approve)}
    </CommandFormFooter>}
    {feedback}
  </div>;
}

/** `decide` is the live card, with its decision and editing. Pass false for a change that has already been decided. */
export function ProposalView({ model, decide, backHref }: { model: ProposalViewModel; decide?: ReactNode; backHref?: string }) {
  return <div className="flex w-full max-w-2xl flex-col gap-3">
    {E.back("Changes to approve", "Review change", undefined, backHref)}
    {decide || <ProposalCard model={model} />}
  </div>;
}

// lib/mgr/proposal-view.ts — what a person sees when approving an agent's proposed
// change. Pure: the pages supply the proposal, its labelled fields and the agent's name.
import { sentenceCase } from "@/lib/mgr/labels";
import { isIdField } from "@/lib/mgr/field-vocabulary";
import { dollarsInput, money, optionalMoneyError, toCents } from "@/lib/mgr/money";
import { isNumber } from "@/lib/mgr/quantity-input";
import type { ProposalRow } from "@/lib/mgr/proposal-labels";

const CLOSED_NOTES: Record<string, string> = {
  expired: "This request has expired. Ask your agent to propose it again.",
  declined: "You declined this change.",
  committed: "Approved and saved.",
  approved: "This change was approved, but its result is unknown. Check the record before trying again.",
};

function fieldLabel(field: string) {
  const words = field.replace(/\[(\d+)\]/g, (_, index: string) => ` ${Number(index) + 1} `).replace(/[._]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase();
  // An edit's own id names the record being edited.
  if (words === "id") return "Editing";
  // The value shows as dollars, so "cents" would mislabel it.
  return sentenceCase(words.replace(/ (id|cents)$/, ""));
}

function fieldValue(value: unknown, unit?: string) {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  // "cents" and "cents per bbl": money is stored in cents and read in dollars.
  if (typeof value === "number" && unit?.startsWith("cents")) return `${money(value)}${unit.slice("cents".length)}`;
  return unit ? `${String(value)} ${unit}` : String(value);
}

/** A top-level field is one of the input's own keys; a nested one sits inside a list or object. */
const isTopLevel = (field: string) => !field.includes(".") && !field.includes("[");

/** How a person may change a field before approving: a top-level text, number or dollars value. A record
 *  (its value is a name), a nested field, an empty one or a yes/no is approved as proposed or declined. */
function fieldEdit({ field, value, unit }: ProposalRow): FieldEdit | undefined {
  if (!isTopLevel(field) || isIdField(field)) return undefined;
  if (typeof value === "string") return value === "" ? undefined : { kind: "text", text: value };
  if (typeof value !== "number") return undefined;
  return unit?.startsWith("cents") ? { kind: "money", text: dollarsInput(value) } : { kind: "number", text: String(value) };
}

/** On an edit (`editing`), a field the change sets to something else says what it was, and one it leaves as it is is
 *  `unchanged`. A field with no before is neither: the note names it. A new record's rows carry neither. */
function fieldRow(row: ProposalRow) {
  const { field, value, unit, before } = row;
  const now = fieldValue(value, unit);
  const edit = fieldEdit(row);
  const base = { field, label: fieldLabel(field), value: now, ...(edit && { edit }) };
  if (before === undefined) return base;
  const was = fieldValue(before, unit);
  return { ...base, ...(was === now ? { unchanged: true as const } : { was }) };
}

/** An edit's fields whose current value MGR could not read, so the card cannot say whether they change.
 *  Only top-level fields: a nested one has no column of its own to read. */
function uncompared(rows: ProposalRow[]) {
  if (!rows.some(row => "before" in row)) return [];
  return rows.filter(row => row.field !== "id" && isTopLevel(row.field) && !("before" in row)).map(row => fieldLabel(row.field));
}

/** `text` is what the field's input starts with; a money field is typed in dollars. */
export type FieldEdit = { kind: "text" | "number" | "money"; text: string };

export type ProposalViewModel = {
  agentName: string;
  description: string;
  undo: string;
  /** `field` is the row's place in the input, which also keys it: two fields can share a label. */
  rows: { field: string; label: string; value: string; was?: string; unchanged?: true; edit?: FieldEdit }[];
  canDecide: boolean;
  /** Some field can be changed before approving. */
  canEdit: boolean;
  note: { text: string; role: "note" | "alert" } | null;
};

function noteFor(status: string, failure: string | null, hasWarning: boolean, unread: string[], edited: boolean, unrecognised: boolean): ProposalViewModel["note"] {
  if (status === "failed") return { text: `This change was not saved. ${failure}${edited ? " It ran with your changes." : ""}`, role: "alert" };
  if (status === "committed" && edited) return { text: "Approved with your changes and saved.", role: "note" };
  if (status !== "pending") return { text: CLOSED_NOTES[status], role: "note" };
  if (unrecognised) return { text: "MGR does not recognise this change, so it cannot run. Decline it.", role: "alert" };
  if (hasWarning) return { text: "Some records could not be named. Check them before you approve.", role: "alert" };
  return unread.length ? { text: `MGR could not read what ${unread.join(", ")} ${unread.length === 1 ? "is" : "are"} now. Check ${unread.length === 1 ? "it" : "them"} before you approve.`, role: "note" } : null;
}

/** `edited` says the person changed values before approving, so `rows` hold their version.
 *  `unrecognised` says the change names a command MGR no longer has, so it has no rows and cannot run. */
export function toProposalViewProps({ agentName, description, undo, status, failure, rows, edited = false, unrecognised = false }: {
  agentName: string; description: string; undo: string; status: string; failure: string | null; rows: ProposalRow[]; edited?: boolean; unrecognised?: boolean;
}): ProposalViewModel {
  const viewRows = rows.map(fieldRow);
  return {
    agentName, description,
    // compensation text is written for agents, so it names commands like delete_bin.
    undo: undo.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, name => name.replaceAll("_", " ")),
    rows: viewRows,
    canDecide: status === "pending",
    canEdit: viewRows.some(row => row.edit),
    note: noteFor(status, failure, rows.some(row => row.warning), uncompared(rows), edited, unrecognised),
  };
}

/** What a person typed into an edited card, as approve_agent_proposal's `edits`: only the fields whose value
 *  they changed, with dollars back in cents. A blank field is refused, because clearing a value means something
 *  different to each command. `typed` holds the input's text by field. */
export function proposalEdits(rows: ProposalViewModel["rows"], typed: Record<string, string>): { edits: Record<string, string | number> } | { error: string } {
  const edits: Record<string, string | number> = {};
  for (const { field, label, edit } of rows) {
    const text = edit && typed[field]?.trim();
    // Left as the agent wrote it, whatever stray spaces or part cents that value holds.
    if (!edit || text === undefined || text === edit.text.trim()) continue;
    if (text === "") return { error: `Enter ${label}, or decline the change.` };
    if (edit.kind === "text") edits[field] = text;
    else if (edit.kind === "money") {
      const error = optionalMoneyError(text);
      if (error) return { error };
      // "45" over "45.00" is the same value, so it is not an edit.
      if (toCents(text) !== toCents(edit.text)) edits[field] = toCents(text)!;
    } else if (!isNumber(text)) return { error: `Enter a number for ${label}.` };
    else if (Number(text) !== Number(edit.text)) edits[field] = Number(text);
  }
  return { edits };
}

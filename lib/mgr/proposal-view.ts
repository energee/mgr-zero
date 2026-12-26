// lib/mgr/proposal-view.ts — what a person sees when approving an agent's proposed
// change. Pure: the pages supply the proposal, its labelled fields and the agent's name.
import { formatDateTime } from "@/lib/date-format";
import { sentenceCase } from "@/lib/mgr/labels";
import { isIdField } from "@/lib/mgr/field-vocabulary";
import { dollarsInput, money, optionalMoneyError, PRICE_DECIMALS, toCents } from "@/lib/mgr/money";
import { isNumber } from "@/lib/mgr/quantity-input";
import type { ProposalRow } from "@/lib/mgr/proposal-labels";
import { plural } from "@/lib/mgr/plural";
import { slackThreadHref } from "@/lib/mgr/slack-thread";
import { proposalWorkflow, type ProposalBlock } from "@/lib/mgr/administration-workflow";

/** `unit` is the field's vocabulary unit: only a cents unit shows as dollars, so only it drops "cents". */
function fieldLabel(field: string, unit?: string) {
  const words = field.replace(/\[(\d+)\]/g, (_, index: string) => ` ${Number(index) + 1} `).replace(/[._]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase();
  // An edit's own id names the record being edited.
  if (words === "id") return "Editing";
  // A record field's value is its name, and a cents value shows as dollars, so the suffix would mislabel either.
  return sentenceCase(words.replace(unit?.startsWith("cents") ? / (id|cents)$/ : / id$/, ""));
}

function fieldValue(value: unknown, unit?: string) {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  // "cents" and "cents per bbl": money is stored in cents and read in dollars. Only a purchase price holds a
  // fraction of a cent; it reads as its field does, "$0.0825", so 8.25 and 8.3 cents never look the same.
  if (unit?.startsWith("cents")) {
    // Words in place of an amount, "Contract price, if it has one", are not cents.
    if (typeof value !== "number") return String(value);
    const dollars = Number.isInteger(value) ? money(value) : `$${dollarsInput(value)}`;
    return `${dollars}${unit.slice("cents".length)}`;
  }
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
  if (!unit?.startsWith("cents")) return { kind: "number", text: String(value) };
  // Only top-level fields are editable, and the only top-level purchase price is a material's: a PO or receipt
  // line's unitCostCents is nested, and a top-level unitCostCents is a contract's, which stays whole cents.
  return { kind: "money", text: dollarsInput(value), ...(field === "purchaseUnitCostCents" && { decimals: PRICE_DECIMALS }) };
}

/** A value beside the one it replaces: a value the change sets to something else says what it `was`, and one it
 *  leaves as it is is `unchanged`. A value with no before is neither: it is new, or the note says it was not read. */
function comparedValue({ value, unit, before }: ProposalRow): ComparedValue {
  const now = fieldValue(value, unit);
  if (before === undefined) return { value: now };
  const was = fieldValue(before, unit);
  return { value: now, ...(was === now ? { unchanged: true } : { was }) };
}

/** A line the change removes is titled by its record; its value is the quantity it had, going to None. */
function fieldRow(row: ProposalRow) {
  const { field, unit, removed } = row;
  const edit = fieldEdit(row);
  return { field, label: removed ? `Removed: ${removed}` : fieldLabel(field, unit), ...comparedValue(row), ...(edit && { edit }) };
}

/** The record a list item is titled by: the first it names that is not just a place, so the lines of a count read
 *  by beer and not all by one bin. One MGR could not name is no title: it stays a field, which says its kind. */
function titleRecord(rows: ProposalRow[]) {
  const records = rows.filter(({ field, value }) => isIdField(field.split(".").at(-1)!) && value !== null);
  const record = records.find(({ field }) => !/(bin|location)Id$/i.test(field)) ?? records[0];
  return record?.warning ? undefined : record;
}

/** One list item's fields ("outputs[0].skuId", "outputs[0].qtyPlanned") as one row: the label is its place in the
 *  list and its titleRecord, "Outputs 1: Hazy IPA · Case", and the value is its other fields, "Qty planned 24".
 *  The place names the list, which can carry the meaning: units under "Refused" were not delivered.
 *  Nothing in a list can be edited (fieldEdit).
 *  The fields stay apart, not joined into one string: an agent's text could otherwise pass for another field. */
function itemRow(item: string, rows: ProposalRow[]) {
  const record = titleRecord(rows);
  const place = fieldLabel(item);
  return {
    field: item, label: record ? `${place}: ${record.value}` : place,
    value: rows.filter(row => row !== record)
      .map(row => ({ label: fieldLabel(row.field.slice(item.length), row.unit), ...comparedValue(row) })),
  };
}

/** A field inside a list item: the outermost list's name and the item's index, "ship" and 0 for "ship[0].sources[1].qty". */
const LIST_ITEM = /^([\w.]+?)\[(\d+)\]\./;

/** The card's rows: one per field, and one per list item, in the list's own order. The labelled rows come field by
 *  field, so an item that leaves out the first field would otherwise fall behind later ones. */
function cardRows(rows: ProposalRow[]): ProposalViewModel["rows"] {
  const lists = Map.groupBy(rows, ({ field }) => LIST_ITEM.exec(field)?.[1] ?? field);
  return [...lists].flatMap(([list, fields]): ProposalViewModel["rows"] => {
    if (list === fields[0].field) return [fieldRow(fields[0])];
    const items = Map.groupBy(fields, ({ field }) => Number(LIST_ITEM.exec(field)![2]));
    return [...items].sort(([a], [b]) => a - b).map(([index, itemFields]) => itemRow(`${list}[${index}]`, itemFields));
  });
}

/** Fields about the change itself. Nothing is saved to compare them with. */
const ABOUT_THE_CHANGE = ["reason", "confirmEmpty", "previousCorrectionId"];

/** An edit's fields whose current value MGR could not read, so the card cannot say whether they change.
 *  Only top-level fields: a nested one has no column of its own to read. The field naming the edited record has none either. */
function uncompared(rows: ProposalRow[]) {
  const fields = rows.filter(row => row.field !== "id" && !row.record && isTopLevel(row.field));
  if (!fields.some(row => "before" in row)) return [];
  return fields.filter(row => !("before" in row) && !ABOUT_THE_CHANGE.includes(row.field)).map(row => fieldLabel(row.field, row.unit));
}

/** `text` is what the field's input starts with; a money field is typed in dollars, to two decimal places
 *  unless `decimals` says a purchase price takes PRICE_DECIMALS. */
export type FieldEdit = { kind: "text" | "number" | "money"; text: string; decimals?: typeof PRICE_DECIMALS };

/** `was` is the value now, when the change sets something else; `unchanged` says it sets the same. */
export type ComparedValue = { value: string; was?: string; unchanged?: true };

export type ProposalViewModel = {
  agentName: string;
  requesterName?: string;
  /** When the agent proposed it, in the brewery's zone: "Dec 11, 2026, 3:14 PM". It tells two like changes apart. */
  proposed?: string;
  slackThreadHref?: string;
  description: string;
  undo: string;
  /** `field` is the row's place in the input ("outputs[0]" for a list item), which also keys it: two rows can share a label.
   *  A list item's `value` is its fields, each with its own label. */
  rows: { field: string; label: string; value: string | ({ label: string } & ComparedValue)[]; was?: string; unchanged?: true; edit?: FieldEdit }[];
  canDecide: boolean;
  /** An unknown command can still be declined, but never approved or edited. */
  canApprove: boolean;
  /** Some field can be changed before approving. */
  canEdit: boolean;
  note: { text: string; role: "note" | "alert" } | null;
};

function noteFor({ status, failure, hasWarning, recordUnread, unread, edited, unrecognised }: {
  status: string; failure: string | null; hasWarning: boolean; recordUnread: boolean; unread: string[]; edited: boolean; unrecognised: boolean;
}): ProposalViewModel["note"] {
  if (status === "failed") return { text: `This change did not complete.${failure ? ` ${failure}` : ""}${edited ? " It ran with your changes." : ""}`, role: "alert" };
  if (status === "committed" && edited) return { text: "Approved with your changes and saved.", role: "note" };
  if (status !== "pending") {
    const text = proposalWorkflow(status)?.recovery;
    return text ? { text, role: "note" } : null;
  }
  if (unrecognised) return { text: "MGR does not recognise this change, so it cannot run. Decline it.", role: "alert" };
  // Often both: a record MGR cannot read cannot be named either. Neither may hide the other.
  const alerts: string[] = [];
  if (recordUnread) alerts.push("MGR could not compare this change with the record as it is now, so anything it removes is not listed. Check the record before you approve.");
  if (hasWarning) alerts.push("Some records could not be named. Check them before you approve.");
  if (alerts.length) return { text: alerts.join(" "), role: "alert" };
  return unread.length ? { text: `MGR could not read what ${unread.join(", ")} ${unread.length === 1 ? "is" : "are"} now. Check ${unread.length === 1 ? "it" : "them"} before you approve.`, role: "note" } : null;
}

/** `edited` says the person changed values before approving, so `rows` hold their version.
 *  `unrecognised` says the change names a command MGR no longer has, so it has no rows and cannot run.
 *  `proposed` is the proposal's creation instant and the brewery's time zone. */
export function toProposalViewProps({ agentName, description, undo, status, failure, rows, edited = false, unrecognised = false, proposed, slackChannel, slackThreadTs, slackRequesterName, block }: {
  block?: ProposalBlock;
  agentName: string; description: string; undo: string; status: string; failure: string | null; rows: ProposalRow[]; edited?: boolean; unrecognised?: boolean;
  proposed?: { at: string; timeZone: string };
  slackChannel?: string | null; slackThreadTs?: string | null; slackRequesterName?: string | null;
}): ProposalViewModel {
  const viewRows = cardRows(rows);
  const decision = proposalWorkflow(status, block);
  const pending = decision?.state === "pending";
  const canApprove = pending && !unrecognised && !block;
  return {
    agentName, description,
    ...(slackRequesterName && { requesterName: slackRequesterName }),
    ...(proposed && { proposed: formatDateTime(proposed.at, proposed.timeZone) }),
    ...(slackChannel && slackThreadTs && { slackThreadHref: slackThreadHref(slackChannel, slackThreadTs) }),
    // compensation text is written for agents, so it names commands like delete_bin.
    undo: undo.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, name => name.replaceAll("_", " ")),
    rows: viewRows,
    canDecide: pending,
    canApprove,
    canEdit: canApprove && viewRows.some(row => row.edit),
    note: pending && block && !unrecognised && decision.recovery
      ? { text: decision.recovery, role: "alert" }
      : noteFor({ status, failure, hasWarning: rows.some(row => row.warning), recordUnread: rows.some(row => row.record === "unread"), unread: uncompared(rows), edited, unrecognised }),
  };
}

/** Today's line about the listed changes: "2 changes to approve · 1 expired". Empty when there are none. */
export function proposalsNotice(proposals: { status: string }[]) {
  const expired = proposals.filter(({ status }) => status === "expired").length;
  const waiting = proposals.length - expired;
  if (!waiting) return expired ? `${plural(expired, "change")} expired` : "";
  return `${plural(waiting, "change")} to approve${expired ? ` · ${expired} expired` : ""}`;
}

/** One typed field as the value its command takes (dollars back in cents), or the message refusing it. */
function typedValue({ kind, decimals }: FieldEdit, text: string, label: string): string | number | { error: string } {
  if (kind === "text") return text;
  if (kind === "number") return isNumber(text) ? Number(text) : { error: `Enter a number for ${label}.` };
  const error = optionalMoneyError(text, decimals);
  return error ? { error } : toCents(text, decimals)!;
}

/** The value an input's starting text stands for. It is MGR's own text, so it needs no checking, and a very
 *  small or large number reads here though typedValue would refuse its exponent form ("1e-7"). */
function proposedValue({ kind, decimals }: FieldEdit, text: string): string | number | undefined {
  if (kind === "text") return text;
  return kind === "number" ? Number(text) : toCents(text, decimals);
}

/** What a person typed into an edited card, as approve_agent_proposal's `edits`: only the fields whose value
 *  they changed. A blank field is refused, because clearing a value means something different to each command.
 *  `typed` holds the input's text by field. */
export function proposalEdits(rows: ProposalViewModel["rows"], typed: Record<string, string>): { edits: Record<string, string | number> } | { error: string } {
  const edits: Record<string, string | number> = {};
  for (const { field, label, edit } of rows) {
    const text = edit && typed[field]?.trim();
    const proposed = edit?.text.trim();
    // Left as the agent wrote it, whatever stray spaces or part cents that value holds.
    if (!edit || text === undefined || text === proposed) continue;
    if (text === "") return { error: `Enter ${label}, or decline the change.` };
    const value = typedValue(edit, text, label);
    if (typeof value === "object") return value;
    // "45" over "45.00" is the same value, so it is not an edit.
    if (value !== proposedValue(edit, proposed!)) edits[field] = value;
  }
  return { edits };
}

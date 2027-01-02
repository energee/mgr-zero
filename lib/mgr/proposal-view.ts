// lib/mgr/proposal-view.ts — what a person sees when approving an agent's proposed
// change. Pure: the pages supply the proposal, its labelled fields and the agent's name.
import { breweryDate, dateTimeInput, dateTimeInputInstant, formatDate, formatDateTime, formatTimeOfDay } from "@/lib/date-format";
import { sentenceCase } from "@/lib/mgr/labels";
import { packageName } from "@/lib/mgr/brand-lines";
import { isIdField } from "@/lib/mgr/field-vocabulary";
import { gravityUnitShort } from "@/lib/mgr/gravity-unit";
import { packageQuantity } from "@/lib/mgr/packaging-runs-view";
import { dollarsInput, optionalMoneyError, PRICE_DECIMALS, priceText, toCents } from "@/lib/mgr/money";
import { isNumber } from "@/lib/mgr/quantity-input";
import type { ProposalRow } from "@/lib/mgr/proposal-labels";
import { plural } from "@/lib/mgr/plural";
import { poLineQty } from "@/lib/mgr/receive-po-view";
import { slackThreadHref } from "@/lib/mgr/slack-thread";
import type { TodayIcon } from "@/lib/mgr/today-view";
import { proposalWorkflow, type ProposalBlock } from "@/lib/mgr/administration-workflow";

const FIELD_LABELS: Record<string, string> = {
  id: "Editing", skuId: "SKU", poId: "Purchase order", poNumber: "Customer PO", occupancyId: "Batch and tank",
  outputs: "Packages", lines: "Items", ship: "To ship", actuals: "Materials used",
  plannedOn: "Scheduled for", plannedBbl: "Volume", at: "Reading time", requestedShipDate: "Ship date",
  tempF: "Temperature", gravityPlato: "Gravity", ph: "pH", abv: "ABV",
  qtyPlanned: "Quantity", qtyActual: "Packaged quantity",
};

/** A nested source still needs a number to pair the right bin, lot and quantity. */
function fieldLabel(field: string, unit?: string): string {
  if (Object.hasOwn(FIELD_LABELS, field)) return FIELD_LABELS[field];
  const source = /^sources\[(\d+)\]\.(.+)$/.exec(field);
  if (source) return `Source ${Number(source[1]) + 1} · ${fieldLabel(source[2], unit)}`;
  const words = field.replace(/\[\d+\]$/, "").replace(/\[(\d+)\]/g, (_, index: string) => ` ${Number(index) + 1} `).replace(/[._]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase().replace(/\bqty\b/g, "quantity");
  // A record field's value is its name, and a cents value shows as dollars, so the suffix would mislabel either.
  return sentenceCase(words.replace(unit?.startsWith("cents") ? / (id|cents)$/ : / id$/, ""));
}

function displayUnit(unit: string) {
  if (unit === "F") return "°F";
  if (unit === "plato") return gravityUnitShort("plato");
  if (unit === "percent") return "%";
  return unit;
}

function fieldValue(value: unknown, { unit, dateKind, packageUnit, purchaseMaterial }: ProposalRow, timeZone: string) {
  if (value === null || value === undefined || (Array.isArray(value) && !value.length)) return "None";
  if (packageUnit && typeof value === "number") return packageQuantity(value, packageUnit);
  if (purchaseMaterial && typeof value === "number") return poLineQty(value, purchaseMaterial);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && dateKind === "date") return formatDate(value);
  if (typeof value === "string" && dateKind === "datetime") return formatDateTime(value, timeZone);
  // "cents" and "cents per bbl": money is stored in cents and read in dollars. Only a purchase price holds a
  // fraction of a cent; it reads as its field does, "$0.0825", so 8.25 and 8.3 cents never look the same.
  if (unit?.startsWith("cents")) {
    // Words in place of an amount, "Contract price, if it has one", are not cents.
    if (typeof value !== "number") return String(value);
    return `${priceText(value)}${unit.slice("cents".length)}`;
  }
  return unit ? `${String(value)} ${displayUnit(unit)}` : String(value);
}

/** A top-level field is one of the input's own keys; a nested one sits inside a list or object. */
const isTopLevel = (field: string) => !field.includes(".") && !field.includes("[");

/** Only top-level values may change, never a record, a nested field, an empty value or a yes/no. */
function fieldEdit({ field, value, unit, dateKind }: ProposalRow, timeZone: string): FieldEdit | undefined {
  if (!isTopLevel(field) || isIdField(field) || value === "") return undefined;
  if (typeof value === "string") {
    if (dateKind === "datetime") return { kind: "datetime", text: dateTimeInput(value, timeZone), original: value, timeZone };
    return { kind: dateKind ?? "text", text: value };
  }
  if (typeof value !== "number") return undefined;
  if (!unit?.startsWith("cents")) return { kind: "number", text: String(value), ...(unit && { unit: displayUnit(unit) }) };
  // Only top-level fields are editable, and the only top-level purchase price is a material's: a PO or receipt
  // line's unitCostCents is nested, and a top-level unitCostCents is a contract's, which stays whole cents.
  return { kind: "money", text: dollarsInput(value), ...(field === "purchaseUnitCostCents" && { decimals: PRICE_DECIMALS }) };
}

/** A value beside the one it replaces: a value the change sets to something else says what it `was`, and one it
 *  leaves as it is is `unchanged`. A value with no before is neither: it is new, or the note says it was not read. */
function comparedValue(row: ProposalRow, timeZone: string): ComparedValue {
  const { value, before } = row;
  const now = fieldValue(value, row, timeZone);
  if (before === undefined) return { value: now };
  const was = fieldValue(before, row, timeZone);
  if (was !== now) return { value: now, was };
  // Different instants can share a displayed minute, especially when the clocks go back.
  if (row.dateKind === "datetime" && typeof before === "string" && typeof value === "string" && Date.parse(before) !== Date.parse(value)) {
    return { value: now, was: `${was} (a different time)` };
  }
  return { value: now, unchanged: true };
}

/** A removed line stays with the other items, including what will be lost. */
function fieldRow(row: ProposalRow, timeZone: string) {
  const { field, unit, removed } = row;
  if (removed) return { field, label: removed, removed: fieldValue(row.before, row, timeZone), value: [] };
  const edit = fieldEdit(row, timeZone);
  return { field, label: fieldLabel(field, unit), ...comparedValue(row, timeZone), ...(edit && { edit }) };
}

/** The record a list item is titled by: the first it names that is not just a place, so the lines of a count read
 *  by beer and not all by one bin. One MGR could not name is no title: it stays a field, which says its kind. */
function titleRecord(rows: ProposalRow[]) {
  const records = rows.filter(({ field, value }) => isIdField(field.split(".").at(-1)!) && value !== null);
  const record = records.find(({ field }) => !/(bin|location)Id$/i.test(field)) ?? records[0];
  return record?.warning ? undefined : record;
}

/** Title each item by its record. Only an item without a readable name needs a position.
 * Keep the fields separate so free text can't pass for another field's value. */
function itemRow(list: string, index: number, rows: ProposalRow[], first: boolean, timeZone: string, subject?: ProposalRow) {
  const item = `${list}[${index}]`;
  const record = titleRecord(rows);
  let label = record ? String(record.value) : `Item ${index + 1}`;
  if (subject?.field === "brandId" && record?.field === `${item}.skuId`) label = packageName(String(subject.value), label);
  if (subject?.field === "poId" && record?.field === `${item}.poLineId`) {
    const suffix = ` on ${subject.value}`;
    if (label.endsWith(suffix)) label = label.slice(0, -suffix.length);
  }
  // Only the item's own amount belongs by its name. Never promote a source's quantity or a per-unit rate.
  const key = (row: ProposalRow) => row.field.slice(item.length + 1);
  const quantity = record && rows.find(row => /^qty(Planned|Actual|Ordered|Counted)?$/.test(key(row)));
  return {
    field: item, ...(first && { group: fieldLabel(list) }), label,
    ...(quantity && { quantity: comparedValue(quantity, timeZone) }),
    value: rows.filter(row => row !== record && row !== quantity)
      .map(row => ({ label: fieldLabel(key(row), row.unit), ...comparedValue(row, timeZone) })),
  };
}

/** A field inside a list item: the outermost list's name and the item's index, "ship" and 0 for "ship[0].sources[1].qty". */
const LIST_ITEM = /^([\w.]+?)\[(\d+)\]\./;

/** The card's rows: one per field, and one per list item, in the list's own order. The labelled rows come field by
 *  field, so an item that leaves out the first field would otherwise fall behind later ones. */
function cardRows(rows: ProposalRow[], timeZone: string, subject?: ProposalRow): ProposalViewModel["rows"] {
  const lists = Map.groupBy(rows, ({ field }) => LIST_ITEM.exec(field)?.[1] ?? field);
  if (subject) lists.delete(subject.field);
  return [...lists].flatMap(([list, fields]): ProposalViewModel["rows"] => {
    if (list === fields[0].field) return [fieldRow(fields[0], timeZone)];
    const items = Map.groupBy(fields, ({ field }) => Number(LIST_ITEM.exec(field)![2]));
    return [...items].sort(([a], [b]) => a - b).map(([index, itemFields], i) => itemRow(list, index, itemFields, i === 0, timeZone, subject));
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
export type FieldEdit =
  | { kind: "text" | "date" | "number" | "money"; text: string; unit?: string; decimals?: typeof PRICE_DECIMALS }
  | { kind: "datetime"; text: string; original: string; timeZone: string };

/** `was` is the value now, when the change sets something else; `unchanged` says it sets the same. */
export type ComparedValue = { value: string; was?: string; unchanged?: true };

export type ProposalViewModel = {
  agentName: string;
  requesterName?: string;
  /** When the agent proposed it, in the brewery's zone: "Dec 11, 2026, 3:14 PM". It tells two like changes apart. */
  proposed?: string;
  slackThreadHref?: string;
  title: string;
  icon: TodayIcon;
  subject?: string;
  description?: string;
  undo: string;
  /** `field` keys the row even if another has the same label. An item's amount sits beside its name;
   * `value` holds its remaining details. `removed` is the amount or other information that will be lost. */
  rows: {
    field: string; group?: string; label: string; quantity?: ComparedValue; removed?: string;
    value: string | ({ label: string } & ComparedValue)[]; was?: string; unchanged?: true; edit?: FieldEdit;
  }[];
  canDecide: boolean;
  /** An unknown command can still be declined, but never approved or edited. */
  canApprove: boolean;
  /** Some field can be changed before approving. */
  canEdit: boolean;
  note: { text: string; role: "note" | "alert" } | { text: string; role: "status"; tone: "ok" | "" } | null;
};

function noteFor({ status, failure, hasWarning, recordUnread, unread, edited, unrecognised }: {
  status: string; failure: string | null; hasWarning: boolean; recordUnread: boolean; unread: string[]; edited: boolean; unrecognised: boolean;
}): ProposalViewModel["note"] {
  if (status === "failed") return { text: `This change did not complete.${failure ? ` ${failure}` : ""}${edited ? " It ran with your changes." : ""}`, role: "alert" };
  if (status !== "pending") {
    const text = status === "committed" && edited ? "Approved with your changes and saved." : proposalWorkflow(status)?.recovery;
    if (!text) return null;
    if (status === "committed" || status === "declined") return { text, role: "status", tone: status === "committed" ? "ok" : "" };
    return { text, role: "note" };
  }
  if (unrecognised) return { text: "MGR does not recognise this change, so it cannot run. Decline it.", role: "alert" };
  // Often both: a record MGR cannot read cannot be named either. Neither may hide the other.
  const alerts: string[] = [];
  if (recordUnread) alerts.push("MGR could not compare this change with the record as it is now, so anything it removes is not listed. Check the record before you approve.");
  if (hasWarning) alerts.push("Some records could not be named. Check them before you approve.");
  if (alerts.length) return { text: alerts.join(" "), role: "alert" };
  return unread.length ? { text: `MGR could not read what ${unread.join(", ")} ${unread.length === 1 ? "is" : "are"} now. Check ${unread.length === 1 ? "it" : "them"} before you approve.`, role: "note" } : null;
}

/** Staff review the effect of the command, not its API instructions. Keep restrictions on reversals visible. */
const REVIEW_COPY: Record<string, { icon: TodayIcon; subject?: string; description?: string; undo: string }> = {
  schedule_packaging_run: { icon: "package", subject: "brandId", undo: "You can cancel until work is recorded." },
  schedule_batch: { icon: "beer", subject: "intendedBrandId", undo: "You can cancel before brewing starts." },
  update_draft_order: {
    icon: "invoice", subject: "orderId", description: "Replaces the items and refreshes prices.",
    undo: "Edit again to restore items at current prices.",
  },
  record_fermentation_reading: {
    icon: "thermo", subject: "occupancyId", undo: "Corrections and voids keep the original reading in the log.",
  },
  receive_purchase_order: {
    icon: "truck", subject: "poId", description: "Adds stock to this bin.",
    undo: "Correct the receipt before using any of its lots.",
  },
  confirm_order: {
    icon: "invoice", subject: "orderId", description: "Reserves available stock. Shortages don’t block confirmation.",
    undo: "You can’t return to Submitted. Cancel the order to release stock.",
  },
  create_bin: { icon: "package", undo: "You can delete the bin before it has any recorded stock." },
};

const COMMAND_WORDS: Record<string, string> = {
  qbo: "QuickBooks", pos: "Square", sku: "SKU", po: "customer PO", ai: "AI", csv: "CSV", upsert: "save",
};

/** Use the same staff terms in headings and in instructions for reversing a change. */
function commandWords(name: string) {
  if (name === "replace_format_bom") return "replace packaging materials";
  return name.split("_").map(word => COMMAND_WORDS[word] ?? word).join(" ");
}

/** Display only. Keep the full account label when comparing requesters. */
function requesterDisplayName(identity: string) {
  const name = identity.replace(/(?:<[^<>]*>|\([^()@]*@[^()]*\))$/, "").trim();
  return name && !name.includes("@") ? name : "a teammate";
}

/** `edited` says the person changed values before approving, so `rows` hold their version.
 *  `unrecognised` says the change names a command MGR no longer has, so it has no rows and cannot run.
 *  `proposed` compares the creation instant with the brewery day shared by all cards on the page. */
export function toProposalViewProps({ command, agentName, description, undo, status, failure, rows, edited = false, unrecognised = false, timeZone, proposed, slackChannel, slackThreadTs, slackRequesterName, block }: {
  command: string; block?: ProposalBlock;
  agentName: string; description: string; undo: string; status: string; failure: string | null; rows: ProposalRow[]; edited?: boolean; unrecognised?: boolean;
  timeZone: string; proposed?: { at: string; today: string };
  slackChannel?: string | null; slackThreadTs?: string | null; slackRequesterName?: string | null;
}): ProposalViewModel {
  const decision = proposalWorkflow(status, block);
  const pending = decision?.state === "pending";
  const canApprove = pending && !unrecognised && !block;
  const copy = !unrecognised && Object.hasOwn(REVIEW_COPY, command) ? REVIEW_COPY[command] : undefined;
  // A changed or unread reference needs its label and comparison in the details.
  const subject = copy?.subject ? rows.find(row => row.field === copy.subject && row.value && !row.warning && row.before === undefined) : undefined;
  const viewRows = cardRows(rows, timeZone, subject);
  return {
    agentName,
    ...(subject && { subject: String(subject.value) }),
    icon: copy?.icon ?? "task",
    title: unrecognised ? "Unknown change" : sentenceCase(commandWords(command)),
    description: copy ? copy.description : description,
    ...(slackRequesterName && { requesterName: requesterDisplayName(slackRequesterName) }),
    ...(proposed && { proposed: breweryDate(timeZone, new Date(proposed.at)) === proposed.today
      ? `Today at ${formatTimeOfDay(proposed.at, timeZone)}` : formatDateTime(proposed.at, timeZone) }),
    ...(slackChannel && slackThreadTs && { slackThreadHref: slackThreadHref(slackChannel, slackThreadTs) }),
    // compensation text is written for agents, so it names commands like delete_bin.
    undo: canApprove || status === "committed" || status === "approved"
      ? copy?.undo ?? undo.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, commandWords) : "",
    rows: viewRows,
    canDecide: pending,
    canApprove,
    canEdit: canApprove && viewRows.some(row => row.edit),
    note: pending && block && !unrecognised && decision.recovery
      ? { text: decision.recovery, role: "alert" }
      : noteFor({ status, failure, hasWarning: rows.some(row => row.warning), recordUnread: rows.some(row => row.record === "unread"), unread: uncompared(rows), edited, unrecognised }),
  };
}

export type ProposalNoticeRow = { status: string; slack_requester_name: string | null };

/** Today's count includes expired changes, so the byline must cover them too. */
export function proposalsNotice(proposals: ProposalNoticeRow[]) {
  if (!proposals.length) return null;
  const requester = proposals[0].slack_requester_name;
  let source = requester ? `Proposed by ${requesterDisplayName(requester)} via Slack` : "Proposed by your agents";
  let expired = 0;
  for (const proposal of proposals) {
    if (proposal.status === "expired") expired++;
    if (proposal.slack_requester_name !== requester) source = "See who proposed each change";
  }
  const waiting = proposals.length - expired;
  const title = waiting
    ? `${plural(waiting, "change")} to approve${expired ? ` · ${expired} expired` : ""}`
    : `${plural(expired, "change")} expired`;
  return { title, source, waiting: waiting > 0 };
}

/** One typed field as the value its command takes (dollars back in cents), or the message refusing it. */
function typedValue(edit: FieldEdit, text: string, label: string): string | number | { error: string } {
  if (edit.kind === "datetime") {
    try {
      return dateTimeInputInstant(text, edit.timeZone, edit.original);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { error: `${label}: ${error.message}` };
    }
  }
  const { kind, decimals } = edit;
  if (kind === "text" || kind === "date") return text;
  if (kind === "number") return isNumber(text) ? Number(text) : { error: `Enter a number for ${label}.` };
  const error = optionalMoneyError(text, decimals);
  return error ? { error } : toCents(text, decimals)!;
}

/** The value an input's starting text stands for. It is MGR's own text, so it needs no checking, and a very
 *  small or large number reads here though typedValue would refuse its exponent form ("1e-7"). */
function proposedValue(edit: FieldEdit, text: string): string | number | undefined {
  if (edit.kind === "datetime") return edit.original;
  const { kind, decimals } = edit;
  if (kind === "text" || kind === "date") return text;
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

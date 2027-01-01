// lib/mgr/proposal-labels.ts — turns a proposed command's input into rows a person
// can read on an approval card. A person must not approve `skuId: 8f3a…`, so each
// id shows as the record's name. Every read goes through ctx.db, so RLS applies.
// An id with no name shows as an unrecognised record with a warning, never hidden.
// Which kind an id field points to comes from `entity` in the field vocabulary.
// ID_KINDS_BY_COMMAND covers the names that mean different things in different commands.
// A command that edits a record by its ID also gets each top-level field's current value
// (`before`), read from the record's column of the same name, so the card shows what changes.
// A filled field such an edit leaves out and so clears gets a row too (CLEARED_WHEN_OMITTED), as does a brew
// reading a correction's readings leave out (READINGS_REPLACED).
// A command that replaces every line of a record (LINES_REPLACED) is compared the same way, line by line,
// and each current line it leaves out gets a row, because approving deletes that line or sets it to zero.
import { core } from "zod";
import { getCommandDefinition, inChunks, rows, unwrap, type Ctx } from "@/lib/commands/registry";
import { leafFields, valuesAt } from "@/lib/mgr/api-schema";
import { lineLabel, type BrandedSku } from "@/lib/mgr/brand-lines";
import { FIELD_VOCABULARY, fieldMeaning, isIdField } from "@/lib/mgr/field-vocabulary";
import { sentenceCase } from "@/lib/mgr/labels";
import { packageUnit, type PackagedOutput } from "@/lib/mgr/packaging-runs-view";
import { RECORD_LABELS, type RecordLabel, type Row } from "@/lib/mgr/record-labels";

type QuantityUnits = {
  packageUnit?: PackagedOutput["unit"];
  purchaseMaterial?: { purchase_uom: string } | null;
};

/** `before` is the field's value now, present only when the change edits a record that has that column.
 * `removed` names a current line the change drops; that row's `before` is what the line held (see `lost`).
 * `record` marks the field naming the saved record and says whether MGR could read it to compare the proposed change. */
export type ProposalRow = QuantityUnits & {
  field: string; meaning?: string; value: unknown; unit?: string; warning?: true; before?: unknown; removed?: string; record?: "read" | "unread";
  dateKind?: "date" | "datetime";
};

type Names = Map<string, { name: string } & QuantityUnits>;

/** Id fields whose kind depends on the command, keyed by field and then command.
 * This wins over the vocabulary. A field with two kinds tries both: ids are unique across tables. */
const ID_KINDS_BY_COMMAND: Record<string, Record<string, string[]>> = {
  id: {
    upsert_brand: ["brand"], upsert_format: ["format"], upsert_sale_channel: ["sale_channel"], upsert_price_group: ["price_group"],
    upsert_customer: ["customer"], upsert_ship_to: ["ship_to"], upsert_vessel: ["vessel"], upsert_vendor: ["vendor"],
    upsert_material: ["material"], upsert_material_contract: ["material_contract"], save_route: ["route"], upsert_brand_approval: ["brand_approval"],
  },
  lotId: {
    record_movement: ["lot"], ship_order: ["lot"], record_repack: ["lot"], record_taproom_count: ["lot"], record_bin_count: ["lot"],
    close_packaging_run: ["material_lot"], record_late_packaging: ["material_lot"], correct_packaging_material_record: ["material_lot"], record_batch_addition: ["material_lot"],
    record_brew_day: ["material_lot"], save_batch_pulls: ["material_lot"], correct_brew_record: ["material_lot"],
    receive_stock_transfer: ["lot", "material_lot"],
  },
  lineId: {
    record_pick: ["order_line"], ship_order: ["order_line"], resolve_short_pick: ["order_line"],
    record_stock_transfer_pick: ["stock_transfer_line"], receive_stock_transfer: ["stock_transfer_line"],
    correct_taproom_count: ["taproom_count_line"],
  },
  // The void moves the row, so a card already approved finds its reading among the voided ones.
  readingId: { void_fermentation_reading: ["fermentation_reading", "voided_reading"] },
  recordId: { correct_packaging_material_record: ["packaging_material_record"], correct_brew_record: ["brew_record"] },
  connectionId: { disconnect_qbo: ["qbo_connection"], disconnect_square: ["pos_connection"] },
  deliveryId: { confirm_delivery: ["delivery"], leave_delivery_for_later: ["delivery"], check_in_refused_return: ["delivery"], correct_refused_delivery: ["delivery"] },
  previousCorrectionId: { correct_packaging_run_outputs: ["packaging_output_correction"] },
  userId: { revoke_customer_user: ["customer_user"] },
  inviteId: { accept_account_invitation: ["my_invitation"] },
};

/** Kinds with no table a person can read. Each is named by the granted function its own screen uses.
 * `input` is the proposal's input: list_customer_users needs the customer. */
const FUNCTION_READS: Record<string, (ctx: Ctx, input: unknown) => Promise<[id: string, name: string][]>> = {
  user: async ctx => (await unwrap(ctx.db.rpc("list_team_members", { p_brewery: ctx.breweryId })))!
    .map(member => [member.user_id, member.name]),
  customer_user: async (ctx, input) => (await unwrap(ctx.db.rpc("list_customer_users", {
    p_brewery: ctx.breweryId, p_customer: (input as { customerId: string }).customerId,
  })))!.map(buyer => [buyer.user_id, buyer.email]),
  invitation: async ctx => (await unwrap(ctx.db.rpc("list_pending_invitations", { p_brewery: ctx.breweryId })))!
    .map(invite => [invite.id, `${invite.email} · ${sentenceCase(invite.role)}`]),
  my_invitation: async ctx => ((await unwrap(ctx.db.rpc("list_my_invitations"))) as { id: string; breweryName: string; role: string }[])
    .map(invite => [invite.id, `${sentenceCase(invite.role)} at ${invite.breweryName}`]),
  chat_conversation: async ctx => ((await unwrap(ctx.db.rpc("list_chat_conversations", { p_brewery: ctx.breweryId }))) as { id: string; title: string }[])
    .map(conversation => [conversation.id, conversation.title]),
  chat_link: async ctx => ((await unwrap(ctx.db.rpc("list_chat_user_links", { p_brewery: ctx.breweryId }))) as { id: string; name: string }[])
    .map(link => [link.id, link.name]),
  chat_installation: async ctx => {
    const { installation } = (await unwrap(ctx.db.rpc("get_chat_integration_health", { p_brewery: ctx.breweryId }))) as unknown as
      { installation: { id: string; workspace: string } | null };
    return installation ? [[installation.id, installation.workspace]] : [];
  },
};

/** A card names a SKU as an order line does, from its brand and format: a SKU saved as "Hazy #7 · Case" keeps
 * that name after its brand is renamed. Search uses the RECORD_LABELS entry, which is the saved name. */
const LABELS: Record<string, RecordLabel> = {
  ...RECORD_LABELS,
  sku: { table: "skus", select: "id, name, brands(name), formats(name, package_type, units_per_case)", label: row => lineLabel(row as BrandedSku).name },
};

/** Read units with names: a custom format or ingredient name doesn't tell us what was counted. */
function recordNames(kind: string, found: Row[]): Names {
  const { key = "id", label } = LABELS[kind];
  return new Map(found.map(row => [row[key] as string, {
    name: label(row),
    ...(kind === "sku" && { packageUnit: packageUnit(row.formats as Parameters<typeof packageUnit>[0]) }),
    ...(kind === "po_line" && { purchaseMaterial: row.materials as QuantityUnits["purchaseMaterial"] }),
  }]));
}

/** Every kind of record this module can name. */
export const LABEL_KINDS = [...Object.keys(LABELS), ...Object.keys(FUNCTION_READS)];

/** The kinds an id field can name in this command. Empty means nothing can name it. */
export function idFieldKinds(command: string, field: string): string[] {
  const kinds = ID_KINDS_BY_COMMAND[field]?.[command] ?? [FIELD_VOCABULARY[field]?.entity];
  return kinds.filter((kind): kind is string => kind !== undefined && LABEL_KINDS.includes(kind));
}

/** The names of `ids` of one kind, in one query. An id this person cannot read has no entry. */
export async function readNames(ctx: Ctx, kind: string, ids: string[], input: unknown): Promise<Names> {
  if (kind in FUNCTION_READS) return new Map((await FUNCTION_READS[kind](ctx, input)).map(([id, name]) => [id, { name }]));
  const { table, select, key = "id" } = LABELS[kind];
  // The table and columns vary by kind, so the client's per-table types cannot apply.
  // Naming one table here satisfies the compiler. `rows` then says what came back.
  const found = await inChunks(ids, chunk => rows<Row>(
    ctx.db.from(table as "skus").select(select).eq("brewery_id", ctx.breweryId).in(key as "id", chunk)));
  return recordNames(kind, found);
}

/** readNames for a card. A card must still open when a read fails. That is safe because every
 * id of this kind then shows a warning, and approving runs the command's own checks. */
async function namesForCard(ctx: Ctx, kind: string, ids: string[], input: unknown): Promise<Names> {
  try {
    return await readNames(ctx, kind, ids, input);
  } catch (error) {
    console.error(`proposal labels: ${kind} read failed:`, error);
    return new Map();
  }
}

/** Inputs that say what the agent last read, so the save is refused if the record has changed since. They change
 * nothing, so they get no row on the card. */
const OUTDATED_CHECKS = new Set(["expected", "expectedLines", "expectedVersion"]);

/** The optional fields each edit clears when its input leaves them out, because its handler or
 * SQL replaces the column. A field a command keeps when left out is not listed. Remove an entry when its
 * command learns to keep it. A command's own basis rules (a keg has no case count) are not modelled:
 * a field that is already empty gets no row. */
export const CLEARED_WHEN_OMITTED: Record<string, string[]> = {
  upsert_brand: ["style", "abv", "description", "category", "priceGroupId", "hops", "alias"],
  upsert_format: ["packageType", "kegSize", "unitsPerCase", "bblPerUnit"],
  upsert_price_group: ["costCeilingCents"],
  upsert_customer: ["alias", "licenseNumber", "taxTreatment"],
  upsert_ship_to: ["address1", "address2", "city", "zip"],
  upsert_vendor: ["email", "phone", "leadTimeDays"],
  upsert_water_profile: ["alkalinityPpm", "waterPh", "note"],
  upsert_material: ["defaultVendorId"],
  upsert_material_contract: ["unitCostCents", "startsOn", "endsOn", "contractNo"],
  save_route: ["name", "driverUserId", "vehicle", "note"],
  update_purchase_order: ["expectedOn"],
};

/** The object input whose readings replace every one the edited record has, when it is sent. Left out, all are kept. */
const READINGS_REPLACED: Record<string, string> = { correct_brew_record: "process" };

/** The input fields of a command that replaces every line: the record's id, its list of lines, and each line's item and
 * quantity. A line names one of `items`: a route's stop is a shipment or a transfer. `columns` gives the stored column of
 * each line field the card compares. `lost` says what a removed line held, when that is not its quantity alone;
 * undefined means the line held nothing, so the card does not list it. */
type LinesReplaced = {
  record: string; list: string; items: string[]; quantity: string; columns: Record<string, string>; lost?: (line: Row) => unknown;
};
const ORDER_LINES_REPLACED: LinesReplaced = { record: "orderId", list: "lines", items: ["skuId"], quantity: "qty", columns: { qty: "qty_ordered" } };

/** Where a pulled or used material came from. */
const MATERIAL_SOURCE = { lotId: "lot_id", locationId: "location_id", binId: "bin_id" };
/** Prep and brew day find a pull by its recipe line, so a pull that loses the link disappears from them. */
const BREW_LINE = { recipeIngredientId: "recipe_ingredient_id", ...MATERIAL_SOURCE };

/** The commands whose removed lines the card lists. Their SQL drops every current line their list leaves out: it deletes
 * the line, or for a correction sets it to nothing made or used. Only update_packaging_run may leave out the list itself,
 * which keeps the lines. update_location also drops the uses its list leaves out, and the card does not compare them. */
const LINES_REPLACED: Record<string, LinesReplaced> = {
  update_draft_order: ORDER_LINES_REPLACED,
  adjust_order_lines: ORDER_LINES_REPLACED,
  update_purchase_order: {
    record: "poId", list: "lines", items: ["materialId"], quantity: "qtyOrdered",
    columns: { qtyOrdered: "qty_ordered", unitCostCents: "unit_cost_cents", contractId: "contract_id", expectedLotCode: "expected_lot_code" },
  },
  update_packaging_run: { record: "runId", list: "outputs", items: ["skuId"], quantity: "qtyPlanned", columns: { qtyPlanned: "qty_planned" } },
  // The correction keeps an output it is not given, at 0, so one already there loses nothing.
  correct_packaging_run_outputs: {
    record: "runId", list: "outputs", items: ["skuId"], quantity: "qtyActual", columns: { qtyActual: "qty_actual" },
    lost: line => line.qty_actual || undefined,
  },
  replace_format_bom: {
    record: "formatId", list: "lines", items: ["materialId"], quantity: "qtyPerUnit", columns: { qtyPerUnit: "qty_per_unit", onBreak: "on_break" },
  },
  replace_format_components: { record: "formatId", list: "components", items: ["childFormatId"], quantity: "qty", columns: { qty: "qty" } },
  save_batch_pulls: { record: "batchId", list: "lines", items: ["materialId"], quantity: "qty", columns: { qty: "qty", ...BREW_LINE } },
  correct_brew_record: {
    record: "recordId", list: "actuals", items: ["materialId"], quantity: "qty", columns: { qty: "confirmed_qty", stage: "stage", ...BREW_LINE },
  },
  correct_packaging_material_record: {
    record: "recordId", list: "actuals", items: ["materialId"], quantity: "used",
    columns: { used: "qty_used", loss: "qty_loss", unused: "qty_unused", ...MATERIAL_SOURCE },
    lost: line => line.qty_used || line.qty_loss || line.qty_unused ? `${line.qty_used} used, ${line.qty_loss} lost, ${line.qty_unused} unused` : undefined,
  },
  // A stop has a place on its route, not a quantity: a bare 2 would read as two of something.
  save_route: {
    record: "id", list: "stops", items: ["shipmentId", "stockTransferId"], quantity: "stopNo", columns: { stopNo: "stop_no" },
    lost: line => `Stop ${line.stop_no}`,
  },
};

/** The current lines read with each kind of record LINES_REPLACED edits, each named as the input names its list.
 * A batch's planned tank is also read under the input's name for it. */
const CURRENT_LINES: Record<string, string> = {
  order: "lines:order_lines(sku_id, qty_ordered)",
  po: "lines:purchase_order_lines(material_id, qty_ordered, unit_cost_cents, contract_id, expected_lot_code)",
  packaging_run: "outputs:packaging_run_outputs(sku_id, qty_planned, qty_actual, ...inventory_movements(location_id, bin_id))",
  format: "lines:format_bom(material_id, qty_per_unit, on_break), components:format_components!format_components_parent_format_id_brewery_id_fkey(child_format_id, qty)",
  batch: "vessel_id:planned_vessel_id, lines:brew_pulls(material_id, recipe_ingredient_id, qty, lot_id, location_id, bin_id)",
  brew_record: "actuals:batch_additions(recipe_ingredient_id, confirmed_qty, stage, ...material_movements(material_id, lot_id, location_id, bin_id))",
  packaging_material_record: "actuals:packaging_material_actuals(material_id, qty_used, qty_loss, qty_unused, lot_id, location_id, bin_id)",
  route: "stops:deliveries(shipment_id, stock_transfer_id, stop_no)",
};

const column = (field: string) => field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

type Proposal = { command: string; input: unknown; before?: boolean };

// Only buyer membership names depend on a card's input. Keep that customer's
// reads separate even when a user appears on more than one proposal.
function nameReadKey(kind: string, input: unknown) {
  if (kind !== "customer_user") return kind;
  const customerId = input && typeof input === "object" && "customerId" in input ? input.customerId : undefined;
  return `${kind}:${customerId}`;
}

function recordField(command: string) {
  return command === "upsert_water_profile" ? "profileId" : LINES_REPLACED[command]?.record;
}

function editedRecord({ command, input, before = true }: Proposal) {
  const field = recordField(command) ?? "id";
  const id = input && typeof input === "object" ? (input as Row)[field] : undefined;
  const kind = idFieldKinds(command, field).find(kind => kind in LABELS);
  return before && typeof id === "string" && kind ? { id, kind } : null;
}

/** Whether an input's id and a stored one name the same record. The database compares ids in any letter case. */
const sameId = (id: unknown, stored: unknown) => (typeof id === "string" ? id.toLowerCase() : null) === stored;

/** Matches each proposed line to the current line it replaces. `befores` holds what each compared field is now, by
 * its place in the input ("lines[0].qty"). `omitted` are the fields a kept line leaves out that the save clears, or
 * sets from a contract. `removed` are the current lines left unmatched. One material may be on several
 * lines, so every exact match is paired first, then lines of the same quantity, then the rest in order. When several
 * lines of one material change, a row may therefore show another line's old values. The number of lines removed is
 * right either way. */
function compareLines({ list, items, quantity, columns, lost = line => line[columns[quantity]] }: LinesReplaced, input: Row, record: Row) {
  const befores = new Map<string, unknown>();
  const omitted: { at: string; name: string; value: unknown }[] = [];
  const proposed = input[list] as Row[] | undefined;
  if (!proposed) return { befores, omitted, removed: [] };

  const stored = { ...Object.fromEntries(items.map(item => [item, column(item)])), ...columns };
  const isSame = (line: Row, current: Row, name: string) =>
    (isIdField(name) ? sameId(line[name], current[stored[name]]) : (line[name] ?? null) === current[stored[name]]);
  const unmatched = [...record[list] as Row[]];
  const matches = new Map<number, Row>();
  for (const names of [[...items, ...Object.keys(columns)], [...items, quantity], items]) {
    for (const [index, line] of proposed.entries()) {
      const current = matches.has(index) ? undefined : unmatched.find(candidate => names.every(name => isSame(line, candidate, name)));
      if (!current) continue;
      matches.set(index, current);
      unmatched.splice(unmatched.indexOf(current), 1);
    }
  }

  for (const [index, current] of matches) for (const name of Object.keys(columns)) {
    const at = `${list}[${index}].${name}`;
    const line = proposed[index];
    const held = current[columns[name]];
    befores.set(at, held);
    // Some fields are optional, such as a purchase order line's cost or a pull's lot, and the save clears one left out.
    // The exception is a cost: a line that names a contract takes the contract's price, which may be unset.
    if (line[name] !== undefined) continue;
    if (name === "unitCostCents" && line.contractId) omitted.push({ at, name, value: "Contract price, if it has one" });
    else if (held !== null) omitted.push({ at, name, value: null });
  }
  const removed = unmatched.filter(line => lost(line) !== undefined).map(line => {
    const item = items.find(name => line[column(name)] !== null)!;
    return { item, id: line[column(item)] as string, held: lost(line) };
  });
  return { befores, omitted, removed };
}

/** A proposal's input as rows for its approval card, one per value the input holds. Pass `before: false` once
 *  the change is decided: an approved edit's record already holds the new values, so every field would read unchanged. */
export async function labelProposal(ctx: Ctx, command: string, input: unknown, { before = true } = {}): Promise<ProposalRow[]> {
  return (await labelProposals(ctx, [{ command, input, before }]))[0];
}

/** Label one page together. Records and names are shared only within this call,
 * through the caller's RLS client; a later approval or request always reads fresh. */
export async function labelProposals(ctx: Ctx, proposals: Proposal[]): Promise<ProposalRow[][]> {
  const recordIds = new Map<string, Set<string>>();
  for (const proposal of proposals) {
    const record = editedRecord(proposal);
    if (record) recordIds.set(record.kind, (recordIds.get(record.kind) ?? new Set()).add(record.id));
  }
  const records = new Map<string, Map<string, Row>>();
  const names = new Map<string, Names>();
  await Promise.all([...recordIds].map(async ([kind, ids]) => {
    const { table, select, key = "id" } = LABELS[kind];
    try {
      // Include the label's embeds along with current columns, so naming the
      // edited record never requires a second lookup.
      const found = await inChunks([...ids], chunk => rows<Row>(
        ctx.db.from(table as "skus").select(["*", select, CURRENT_LINES[kind]].filter(Boolean).join()).eq("brewery_id", ctx.breweryId).in(key as "id", chunk)));
      records.set(kind, new Map(found.map(row => [row[key] as string, row])));
      names.set(kind, recordNames(kind, found));
    } catch (error) {
      // Omit befores, but still try the narrower name read. Approval rechecks the record.
      console.error(`proposal labels: ${kind} record read failed:`, error);
    }
  }));
  const prepared = proposals.map(proposal => {
    const record = editedRecord(proposal);
    return prepareProposal(proposal.command, proposal.input, record ? records.get(record.kind)?.get(record.id.toLowerCase()) ?? null : undefined);
  });
  const reads = new Map<string, { kind: string; ids: Set<string>; input: unknown }>();
  for (const card of prepared) for (const [kind, ids] of card.idsByKind) {
    const key = nameReadKey(kind, card.input);
    const read = reads.get(key) ?? { kind, ids: new Set<string>(), input: card.input };
    for (const id of ids) if (!names.has(kind) || !recordIds.get(kind)?.has(id)) read.ids.add(id);
    if (read.ids.size) reads.set(key, read);
  }
  await Promise.all([...reads].map(async ([key, { kind, ids, input }]) => {
    const found = await namesForCard(ctx, kind, [...ids], input);
    const merged = names.get(key);
    if (merged) for (const [id, name] of found) merged.set(id, name);
    else names.set(key, found);
  }));
  return prepared.map(card => card.render(names));
}

/** `record` is the edited record as it is now: null when it could not be read, undefined when there is none to compare. */
function prepareProposal(commandName: string, input: unknown, record: Row | null | undefined) {
  const definition = getCommandDefinition(commandName);
  if (!definition) throw new Error(`proposal labels: unknown command ${commandName}`);
  // A union lists a field once per alternative shape, so keep one entry per place in the input.
  // `id` stays null for a null id: that means "no record", not an unrecognised one.
  const leaves = leafFields(definition.input).filter(leaf => !OUTDATED_CHECKS.has(leaf.path[0]));
  const found = new Map(leaves.flatMap(field =>
    valuesAt(input, field.path).map(({ at, value }) => [at, {
      at, value, field, id: isIdField(field.name) && typeof value === "string" ? value : null,
    }] as const)));

  const replaced = LINES_REPLACED[commandName];
  const recordKey = recordField(commandName);
  const lines = replaced && record ? compareLines(replaced, input as Row, record) : null;
  const entries = [...found.values()];
  // Keep removals at the list's position, before later fields and any omitted values appended below.
  const lastLine = lines ? entries.findLastIndex(({ field }) => field.path[0] === replaced.list) : -1;
  const emptyList = lastLine >= 0 && entries[lastLine].at === replaced.list;
  if (emptyList) entries.splice(lastLine, 1);
  for (const { at, name, value } of lines?.omitted ?? []) entries.push({ at, value, field: leaves.find(leaf => leaf.name === name)!, id: null });

  // The recorded readings by their place in the input ("process.boilMinutes"), when the input replaces them.
  const readings = new Map<string, unknown>();
  const readingsField = READINGS_REPLACED[commandName];
  if (record && readingsField && Object.hasOwn(input as object, readingsField)) {
    const recorded = record[readingsField] as Row;
    for (const field of leaves.filter(leaf => leaf.path[0] === readingsField)) {
      const at = field.path.join("."), before = recorded[field.name] ?? null;
      readings.set(at, before);
      if (before !== null && !found.has(at)) entries.push({ at, value: null, field, id: null });
    }
  }

  // A top-level field (its place is its name) has a before when the edited record has its column. A value the
  // record keeps as another record (a brand's style, in style_id) reads from `<column>_id`, named by that kind.
  // `kinds` says which records can name the before, when it is an id.
  const beforeOf = (at: string): { before?: unknown; kinds: string[] } => {
    if (at === "id" || !record) return { kinds: [] };
    if (lines?.befores.has(at)) {
      const name = at.split(".").at(-1)!;
      return { before: lines.befores.get(at), kinds: isIdField(name) ? idFieldKinds(commandName, name) : [] };
    }
    if (readings.has(at)) return { before: readings.get(at), kinds: [] };
    if (column(at) in record) return { before: record[column(at)], kinds: isIdField(at) ? idFieldKinds(commandName, at) : [] };
    const viaId = `${column(at)}_id`;
    if (viaId in record && at in LABELS) return { before: record[viaId], kinds: [at] };
    // A run's packages went into one bin, so its location and bin are on each line that made stock.
    const line = lines && (record[replaced.list] as Row[]).find(line => line[column(at)]);
    return line ? { before: line[column(at)], kinds: idFieldKinds(commandName, at) } : { kinds: [] };
  };

  // A filled field the edit leaves out, which its command then clears, is a row too: nothing else shows the loss.
  if (record) for (const name of CLEARED_WHEN_OMITTED[commandName] ?? []) {
    const field = leaves.find(leaf => leaf.path.length === 1 && leaf.name === name);
    const held = beforeOf(name).before;
    if (field && !Object.hasOwn(input as object, name) && held !== null && held !== undefined) entries.push({ at: name, value: null, field, id: null });
  }

  const idsByKind = new Map<string, Set<string>>();
  const want = (kinds: string[], id: unknown) => {
    if (typeof id === "string") for (const kind of kinds) idsByKind.set(kind, (idsByKind.get(kind) ?? new Set()).add(id));
  };
  for (const { at, field, id } of entries) {
    const held = beforeOf(at);
    want(idFieldKinds(commandName, field.name), id);
    want(held.kinds, held.before);
  }
  for (const { item, id } of lines?.removed ?? []) want(idFieldKinds(commandName, item), id);
  return {
    idsByKind, input,
    render(names: Map<string, Names>): ProposalRow[] {
      const nameIn = (kinds: string[], id: string) => kinds.map(kind => names.get(nameReadKey(kind, input))?.get(id)).find(Boolean);
      const inputRows = entries.map(({ at, value, field, id }): ProposalRow => {
        const { before: held, kinds } = beforeOf(at);
        const row: ProposalRow = { field: at, ...fieldMeaning(field), value, ...(held !== undefined && { before: held }) };
        // A direct RPC can store malformed input. Leave it readable for decline rather than normalizing an impossible date.
        if (field.date && (value === null || core.safeParse(field.date.schema, value).success)) row.dateKind = field.date.kind;
        if (at === recordKey && record !== undefined) row.record = record ? "read" : "unread";
        // Whatever the new value is: clearing a record field must still show the record it had.
        if (kinds.length && typeof held === "string") row.before = nameIn(kinds, held)?.name ?? `Unrecognised record ${held}`;
        if (id === null) {
          // Only a sibling identifies the unit. Two lines can refer to different formats of the same beer.
          if (field.name.startsWith("qty")) {
            const prefix = at.slice(0, at.lastIndexOf(".") + 1);
            const line = found.get(`${prefix}poLineId`)?.id;
            const sku = found.get(`${prefix}skuId`)?.id;
            if (line) row.purchaseMaterial = names.get("po_line")?.get(line)?.purchaseMaterial;
            if (sku) row.packageUnit = names.get("sku")?.get(sku)?.packageUnit;
          }
          return row;
        }
        const name = nameIn(idFieldKinds(commandName, field.name), id)?.name;
        if (!name) return { ...row, value: `Unrecognised record ${id}`, warning: true };
        // Two records can share a name, as contracts with no number do. The card must not call that unchanged.
        if (row.before === name && !sameId(id, held)) row.before = `${name} (a different record)`;
        return { ...row, value: name };
      });
      const removedRows = (lines?.removed ?? []).map(({ item, id, held }, index): ProposalRow => {
        const quantity = leaves.find(leaf => leaf.name === replaced.quantity)!;
        const row: ProposalRow = { field: `removed[${index}]`, ...fieldMeaning(quantity), value: null, before: held };
        // Words such as "24 used, 2 lost" say what each amount is, and a unit would follow only the last.
        if (typeof held === "string") delete row.unit;
        const name = nameIn(idFieldKinds(commandName, item), id);
        if (name?.packageUnit) row.packageUnit = name.packageUnit;
        return name ? { ...row, removed: name.name } : { ...row, removed: `Unrecognised record ${id}`, warning: true };
      });
      if (removedRows.length) inputRows.splice(emptyList ? lastLine : lastLine + 1, 0, ...removedRows);
      return inputRows;
    },
  };
}

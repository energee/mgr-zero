"use client";
import { plural } from "@/lib/mgr/plural";
import { useState } from "react";
import { BRIGHT_ON, E } from "@/components/mgr/e";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Attachment, AttachmentContent, AttachmentDescription, AttachmentTitle, AttachmentTrigger } from "@/components/ui/attachment";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { IMPORT_FIELDS, IMPORT_FIELD_LABELS, IMPORT_KINDS, IMPORT_ROW_CAP_LABEL, canReviewImport, importChoiceLabel, importLookupItems, importReferenceLabel, importRowSummary, importTemplateCsv, importTemplateName, validateImportRows, type ImportKind, type ImportLookups, type ImportOutcome, type ImportResult } from "@/lib/import-csv";
import { downloadCsv } from "@/lib/download-csv";
import { importKindLabel } from "@/lib/mgr/labels";
import { ConfirmDiscard } from "@/components/mgr/views/command-recovery";
import { importOutcomeWorkflow } from "@/lib/mgr/administration-workflow";

export type ImportViewModel = {
  kind: ImportKind; step: number; fileName?: string | null; headers?: string[]; csvRowCount?: number;
  mapping: Record<string, number>; rows: Record<string, string>[]; validation: string[][]; lookups: ImportLookups;
  batchId?: string; result?: ImportResult | null; error?: string | null; busy?: boolean; backHref?: string;
  /** Preview row number of each sent row; outcome row n renders as previewRows[n - 1]. */
  previewRows?: number[];
};

/** How the upload step's column list marks a field; state is required only for a US row. */
function columnRequirementLabel(field: { required?: boolean; type?: string }): string {
  if (field.required) return "required";
  if (field.type === "state") return "required for a US address";
  return "optional";
}

/** Lists a field's choices by label. When the label is more than the cell in other capitals
 *  ("Net 30" for net30), the cell to type follows in parentheses. */
function choiceHint(field: string, values: readonly string[]): string {
  return values.map(value => {
    const label = importChoiceLabel(field, value);
    return label.toLowerCase() === value ? label : `${label} (${value})`;
  }).join(", ");
}
/** Wraps E.tbl's cells, which otherwise stay on one line, so a long record or error
 *  leaves every column in view on a phone. */
const wrapCells = (table: React.ReactNode) => <div className="min-w-0 [&_table]:min-w-0 [&_td]:whitespace-normal [&_td]:wrap-anywhere max-md:[&_td]:px-1 max-md:[&_th]:px-1 max-md:[&_th_button]:mx-0 max-md:[&_th_button]:px-0">{table}</div>;
/** The page an imported record opens on, from import_csv_row's `result` (#1497): a ship-to is edited
 *  on its customer, a SKU under its brand's Sells as. Channel prices and opening balances have no page. */
function recordHref(kind: ImportKind, result: ImportOutcome["result"]) {
  if (kind === "customers" && result?.id) return `/customers/${result.id}`;
  if (kind === "ship_tos" && result?.customer_id) return `/customers/${result.customer_id}`;
  if (kind === "products_skus" && result?.brand_id) return `/catalog/brands/${result.brand_id}#sells-as`;
  return undefined;
}

export function ImportRowFields({ kind, lookups, row, index, edit }: Pick<ImportViewModel, "kind" | "lookups"> & {
  row: Record<string, string>; index: number; edit: (index: number, field: string, value: string) => void;
}) {
  return <div className="grid gap-3 py-3 sm:grid-cols-2">{IMPORT_FIELDS[kind].map(field => {
    const label = IMPORT_FIELD_LABELS[field.name] + (field.required ? " *" : "");
    const value = row[field.name] ?? "";
    const onChange = (next: string) => edit(index, field.name, next);
    const id = `import-${index}-${field.name}`;
    if (field.lookup) {
      const items = importLookupItems(kind, field.lookup, lookups, row);
      // A name can identify several records. Only the ID distinguishes those choices.
      const names = new Set<string>(), ambiguous = new Set<string>();
      for (const item of items) {
        const name = item.name.toLowerCase();
        if (names.has(name)) ambiguous.add(name);
        names.add(name);
      }
      const options = items.map(item => ({
        value: item.id, label: ambiguous.has(item.name.toLowerCase()) ? `${item.name} · ${item.id}` : item.name,
      }));
      const selectedLabel = importReferenceLabel(lookups[field.lookup], value.trim());
      return <div key={field.name}>{E.searchPick(label, value.trim(), options, { id, selectedLabel, onChange })}</div>;
    }
    const controls = { id, onChange, "aria-label": `Row ${index + 1} ${IMPORT_FIELD_LABELS[field.name]}` };
    if (!field.values) return <div key={field.name}>{E.edit(label, value, "text", undefined, controls)}</div>;
    const options = [{ value: "", label: "Choose a value" }, ...field.values.map(code => ({ value: code, label: importChoiceLabel(field.name, code) }))];
    const displayValue = field.values.includes(value.trim()) ? undefined : value.trim() || undefined;
    return <div key={field.name}>{E.pick(label, value.trim(), options, { ...controls, displayValue })}</div>;
  })}</div>;
}

const blankName = (kind: ImportKind) => (kind === "customers" || kind === "products_skus") && <span className="text-muted-foreground">(no name)</span>;

function ReviewEditors({ kind, lookups, rows, validation, summaries, edit }: Pick<ImportViewModel, "kind" | "lookups" | "rows" | "validation"> & {
  summaries: string[]; edit: (index: number, field: string, value: string) => void;
}) {
  // Keep the editor in its group while typing, even when the first keystroke makes the row valid.
  const [active, setActive] = useState<{ index: number; blocked: boolean } | null>(null);
  const blockedRows: React.ReactNode[] = [], readyRows: React.ReactNode[] = [];
  rows.forEach((row, index) => {
    const open = active?.index === index;
    const problem = validation[index].join("; ");
    const blocked = open ? active.blocked : !!problem;
    const group = blocked ? blockedRows : readyRows;
    group.push(<details key={index} open={open} onToggle={event => {
      if (event.currentTarget.open) setActive({ index, blocked });
      else setActive(current => current?.index === index ? null : current);
    }}>
      <summary>Edit row {index + 1} · {summaries[index] || importKindLabel(kind)}{problem && <span className="block wrap-anywhere text-sm text-destructive">{problem}</span>}</summary>
      {open && <ImportRowFields kind={kind} lookups={lookups} row={row} index={index} edit={edit} />}
    </details>);
  });
  return <div className="flex min-w-0 flex-col gap-2 wrap-anywhere">
    {blockedRows}
    {readyRows.length > 0 && <details><summary>Edit a ready row</summary>{readyRows}</details>}
  </div>;
}

function ImportResults({ kind, result, previewRows, validation, summaries, busy, onCorrectBlocked }: Pick<ImportViewModel, "kind" | "previewRows" | "validation" | "busy"> & {
  result: ImportResult; summaries: string[]; onCorrectBlocked?: () => void;
}) {
  // The saved request remembers only sent rows. After a reload, leave the original row numbers intact.
  const lines: React.ReactNode[][] = [];
  for (const row of result.outcomes) {
    const number = previewRows?.[row.row - 1] ?? row.row;
    const summary = summaries[number - 1], href = recordHref(kind, row.result);
    const status = row.status === "committed" ? "Imported" : "Blocked";
    lines.push([String(number), summary && href ? E.link(summary, href) : summary, row.error ? `${status}: ${row.error}` : status]);
  }
  const leftOut = previewRows && validation.length ? validation.length - previewRows.length : 0;
  if (leftOut > 0) {
    const sent = new Set(previewRows);
    validation.forEach((errors, index) => {
      if (!sent.has(index + 1)) lines.push([String(index + 1), summaries[index] || blankName(kind), `Left out: ${errors.join("; ")}`]);
    });
    lines.sort((a, b) => Number(a[0]) - Number(b[0]));
  }
  const counts = [`${result.committed} imported`];
  if (leftOut) counts.push(`${leftOut} left out`);
  if (result.blocked || !leftOut) counts.push(`${result.blocked} blocked`);
  return <>
    <p>{counts.join(" · ")}</p>
    {wrapCells(E.tbl(["Row", "Record", "Result"], lines, ["r", "l", "l"]))}
    {(leftOut > 0 || result.blocked > 0) && <Button disabled={busy} onClick={onCorrectBlocked}>Correct blocked rows in a new batch</Button>}
  </>;
}

/**
 * onDiscard drops an unresolved batch's saved request (after a confirming step) so a new batch can start.
 * onNextFile returns to upload once results are recovered; it is never offered while a batch is unresolved.
 */
export function ImportView({ model, onKind, onFile, onStep, onMapping, onEdit, onCommit, onCorrectBlocked, onDiscard, onNextFile }: {
  model: ImportViewModel; onKind?: (kind: ImportKind) => void; onFile?: (file?: File) => void; onStep?: (step: number) => void;
  onMapping?: (field: string, column: number) => void; onEdit?: (row: number, field: string, value: string) => void;
  onCommit?: () => void; onCorrectBlocked?: () => void; onDiscard?: () => void; onNextFile?: () => void;
}) {
  const { kind, step, mapping, lookups, result, busy } = model;
  const outcome = importOutcomeWorkflow(result);
  const [draft, setDraft] = useState<Pick<ImportViewModel, "rows" | "validation"> | null>(null);
  const { rows, validation } = onEdit ? model : draft ?? model;
  const edit = (index: number, field: string, value: string) => {
    if (onEdit) return onEdit(index, field, value);
    const next = rows.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row);
    setDraft({ rows: next, validation: validateImportRows(kind, next, lookups) });
  };
  const fields = IMPORT_FIELDS[kind], ready = validation.reduce((count, errors) => errors.length ? count : count + 1, 0);
  const summaries = step >= 2 ? rows.map(row => importRowSummary(kind, row, lookups)) : [];
  const canReview = canReviewImport(kind, mapping, model.headers ?? [], rows);
  const fileRejected = step === 0 && !!model.fileName && !!model.error && !model.headers;
  let fileState: "idle" | "done" | "error" = model.headers ? "done" : "idle";
  if (fileRejected) fileState = "error";
  return <>
    {E.back("Settings", "Import", undefined, model.backHref)}
    <ol aria-label="Import progress" className="flex items-center gap-1 text-xs">
      {["Upload", "Match columns", "Review", "Import"].map((label, index, steps) => {
        const last = index === steps.length - 1;
        return <li key={label} aria-current={index === step ? "step" : undefined} className={last ? "flex items-center gap-1" : "flex flex-1 items-center gap-1"}>
          <Badge variant={index === step ? "default" : "outline"}>{label}</Badge>
          {!last && <Separator className={index < step ? "flex-1 bg-primary" : "flex-1"} />}
        </li>;
      })}
    </ol>
    <FieldSet disabled={step !== 0 || busy} className="min-w-0 gap-0">
      <FieldLegend variant="label">What are you importing?</FieldLegend>
      <ToggleGroup type="single" value={kind} onValueChange={value => { if (value) onKind?.(value as ImportKind); }} size="sm" className="flex-wrap justify-start">
        {IMPORT_KINDS.map(value => <ToggleGroupItem key={value} value={value} className={BRIGHT_ON}>{importKindLabel(value)}</ToggleGroupItem>)}
      </ToggleGroup>
    </FieldSet>
    {model.error && !fileRejected && <p role="alert" className="text-destructive">{model.error}</p>}
    {step === 0 && <>
      <p className="text-sm">Save your spreadsheet as CSV. Use either name shown for each column. Capitals and spaces at either end do not matter. You can match other headers in the next step.</p>
      {E.ttl(`${importKindLabel(kind)} columns`)}
      <ul className="space-y-1 text-sm">{fields.map(field => <li key={field.name}>{IMPORT_FIELD_LABELS[field.name]} · <code>{field.name}</code> · {columnRequirementLabel(field)}{field.lookup && " · name or ID"}</li>)}</ul>
      {E.btn("Download template", "g", undefined, () => downloadCsv(importTemplateName(kind), importTemplateCsv(kind)))}
      <p className="text-sm text-muted-foreground">Delete the template’s example row before you import.</p>
      <Field data-invalid={fileRejected || undefined}><FieldLabel>CSV file</FieldLabel><Attachment state={fileState} className="w-full">
        <AttachmentContent><AttachmentTitle>{model.fileName ?? "Choose a CSV file"}</AttachmentTitle><AttachmentDescription>{model.headers ? `${plural(model.csvRowCount!, "row")} ready` : `.csv · up to ${IMPORT_ROW_CAP_LABEL} rows`}</AttachmentDescription></AttachmentContent>
        <AttachmentTrigger asChild aria-label="Choose CSV file"><label className="cursor-pointer"><input type="file" accept=".csv,text/csv" className="sr-only" aria-invalid={fileRejected || undefined} onChange={event => onFile?.(event.target.files?.[0])} /></label></AttachmentTrigger>
      </Attachment>{fileRejected && <FieldError>{model.error}</FieldError>}</Field>
      {/* Every column already matched by name: go straight to Review, matching stays one tap away (#1509). */}
      {model.headers && (canReview
        ? <><Button onClick={() => onStep?.(2)}>Review {plural(rows.length, "row")}</Button><Button variant="outline" onClick={() => onStep?.(1)}>Columns differ?</Button></>
        : <Button onClick={() => onStep?.(1)}>Match columns</Button>)}
    </>}
    {step === 1 && <>
      <p>Choose the column that fills each field; * is required. A reference takes a record’s name or its ID. If two records share a name, use the ID.</p>
      {fields.map(field => <Field key={field.name}>

        {E.pick(IMPORT_FIELD_LABELS[field.name] + (field.required ? " *" : ""), String(mapping[field.name] ?? -1), [{ value: "-1", label: "No column" }, ...(model.headers?.map((header, index) => ({ value: String(index), label: header })) ?? [])], { onChange: onMapping ? value => onMapping?.(field.name, Number(value)) : undefined })}
        {field.values && <span className="text-sm text-muted-foreground">{choiceHint(field.name, field.values)}</span>}
      </Field>)}
      {!canReview && <p className="text-sm text-muted-foreground">Match every required field. State needs a column when any row has a US address.</p>}
      <Button disabled={!canReview || busy} onClick={() => { if (canReview) onStep?.(2); }}>Review {plural(rows.length, "row")}</Button><Button variant="outline" onClick={() => onStep?.(0)}>Back to upload</Button>
    </>}
    {(step === 1 || step === 2) && <>
      {kind === "products_skus" && <p>Create any missing format in Beer / Formats first. An existing brand keeps its style and ABV; a new brand takes them from the row.</p>}
      {kind === "opening_balances" && E.info("Quantity is in SKU units, and the bin must be in the row’s location. Importing the same stock again in a new batch counts it twice.")}
      {fields.filter(field => field.lookup).map(field => <details key={field.name}><summary>{IMPORT_FIELD_LABELS[field.name]} reference names and IDs</summary><ul className="space-y-1 break-all text-sm">{lookups[field.lookup!]?.filter(item => field.lookup !== "formats" || kind !== "products_skus" || item.basis === "packaged").map(item => <li key={item.id}>{item.name}{item.location_id ? ` · ${lookups.locations.find(location => location.id === item.location_id)?.name}` : ""} · <code>{item.id}</code></li>)}</ul></details>)}
    </>}
    {step === 2 && <>
      <p>{ready} ready · {rows.length - ready} blocked{ready < rows.length && ". Fix blocked rows first, or they are left out."}</p>
      <ReviewEditors kind={kind} lookups={lookups} rows={rows} validation={validation} summaries={summaries} edit={edit} />
      <Button disabled={!ready || busy} onClick={onCommit}>{kind === "opening_balances" ? "Post opening balances" : `Import ${plural(ready, "row")}`}</Button>
      <Button variant="outline" onClick={() => onStep?.(1)}>Back to matching columns</Button>
      {wrapCells(E.tbl(["Row", "Record", "Problem", "Status"], summaries.map((summary, index) => [String(index + 1), summary || blankName(kind), validation[index]?.join("; ") || "Validated", validation[index]?.length ? "Blocked" : "Ready"]), ["r", "l", "l", "l"]))}
    </>}
    {step === 3 && <>
      {!result && <p>{busy ? "Importing rows…" : "Results have not come back yet"}</p>}
      <details><summary>Batch request</summary><p className="break-all text-sm">{model.batchId}</p></details>
      {outcome.recovery && E.info(outcome.recovery)}
      {result && <ImportResults kind={kind} result={result} previewRows={model.previewRows} validation={validation} summaries={summaries} busy={busy} onCorrectBlocked={onCorrectBlocked} />}
      {outcome.state === "import_outcome_unknown" && <Button variant="outline" disabled={busy} onClick={onCommit}>Retry same batch</Button>}
      {result && !busy && <Button variant="outline" onClick={onNextFile}>Import another file</Button>}
      {!result && !busy && onDiscard && <ConfirmDiscard onDiscard={onDiscard}
        note="MGR will stop offering this retry and will not send the batch. Check the result first: open the imported records and confirm which rows were saved." />}
    </>}
  </>;
}

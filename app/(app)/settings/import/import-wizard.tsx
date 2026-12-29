"use client";
import { z } from "zod";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ImportView } from "@/components/mgr/views/import";
import { discardRecovery, readRecoveries } from "@/lib/commands/recovery";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { useCommandContext } from "@/lib/brewery-provider";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import { IMPORT_KINDS, IMPORT_FIELDS, decodeCsv, importColumnMapping, importCorrectionRows, mapCsvRows, parseCsv, readyImportRowNumbers, readyImportRows, validateImportRows, type ImportKind, type ImportLookups, type ImportResult } from "@/lib/import-csv";

/** Marks the import batch's saved request: this wizard recovers it (with its preview row numbers), not the shared panel. */
const IMPORT_OWNER = "import";

export function ImportWizard({ lookups }: { lookups: ImportLookups }) {
  const renderedContext = useCommandContext();
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  return hydrated ? <ImportSession key={JSON.stringify(renderedContext)} lookups={lookups} /> : null;
}

function ImportSession({ lookups }: { lookups: ImportLookups }) {
  const renderedContext = useCommandContext();
  const [recovery] = useState(() => {
    try {
      const saved = readRecoveries(sessionStorage, renderedContext).find(row => row.owner?.id === IMPORT_OWNER);
      if (saved) {
        saved.input = z.object({ kind: z.enum(IMPORT_KINDS), rows: z.array(z.record(z.string(), z.string())) }).parse(saved.input);
        saved.owner!.data = z.array(z.number().int().positive()).parse(saved.owner!.data);
      }
      return { saved, error: null };
    }
    catch (cause) { return { saved: undefined, error: cause instanceof Error ? cause.message : "Saved import could not be read." }; }
  });
  const savedInput = recovery.saved?.input as { kind: ImportKind; rows: Record<string, string>[] } | undefined;
  const [kind, setKind] = useState<ImportKind>(savedInput?.kind ?? "customers");
  const [csv, setCsv] = useState<ReturnType<typeof parseCsv> | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [step, setStep] = useState(recovery.saved ? 3 : 0);
  const [batch, setBatch] = useState<{ requestId: string; kind: ImportKind; rows: Record<string, string>[]; previewRows: number[]; validation: string[][]; expectedContext: CommandContextExpectation } | null>(recovery.saved && savedInput ? { requestId: recovery.saved.requestId, ...savedInput, previewRows: recovery.saved.owner!.data as number[], validation: [], expectedContext: recovery.saved.expectedContext } : null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(recovery.error);
  const send = useCommandAction();
  const router = useRouter();
  const fields = IMPORT_FIELDS[kind];
  const rows = useMemo(() => csv ? mapCsvRows(kind, csv.rows, mapping) : [], [csv, kind, mapping]);
  // A lookup refresh must not rewrite why a row was left out of a submitted batch.
  const validation = useMemo(() => batch ? batch.validation : validateImportRows(kind, rows, lookups), [batch, rows, kind, lookups]);

  function stage(next: ReturnType<typeof parseCsv>) {
    setCsv(next); setMapping(importColumnMapping(kind, next.headers)); setError(null);
  }
  async function commit() {
    const action = batch ?? { requestId: crypto.randomUUID(), kind, rows: readyImportRows(rows, validation), previewRows: readyImportRowNumbers(validation), validation, expectedContext: renderedContext };
    setBatch(action); setError(null); setStep(3);
    // run saves the exact batch before sending, resumes it on Retry, and clears it once results arrive.
    await send.run("import_csv", { kind: action.kind, rows: action.rows }, data => setResult(data as ImportResult),
      { requestId: action.requestId, owner: { id: IMPORT_OWNER, data: action.previewRows }, refresh: false });
  }
  // The user checked the result: drop the saved batch (nothing is sent) and
  // return to the preview, or to upload after a reload lost the staged CSV.
  function discard() {
    if (!batch) return;
    try {
      discardRecovery(sessionStorage, batch.expectedContext, batch.requestId); // False means it already finished; nothing is left to remove.
    } catch (cause) { return setError(cause instanceof Error ? cause.message : "The saved batch could not be discarded."); }
    setBatch(null); setResult(null); setError(null); send.setError(null); setStep(csv ? 2 : 0);
  }
  function correctBlocked() {
    if (!batch || !result) return;
    const blocked = importCorrectionRows(rows, batch, result.outcomes);
    stage({ headers: fields.map(f => f.name), rows: blocked.map(row => fields.map(f => row[f.name] ?? "")) });
    setBatch(null); setResult(null); setStep(2);
    router.refresh();
  }
  // Results are recovered (run already cleared the saved batch): start a fresh upload of
  // any kind, and refresh lookups so the next file sees records this batch created.
  function nextFile() {
    setBatch(null); setResult(null); setCsv(null); setFileName(null); setMapping({}); setError(null); send.setError(null); setStep(0);
    router.refresh();
  }
  return <ImportView model={{ kind, step, fileName, headers: csv?.headers, csvRowCount: csv?.rows.length, mapping, rows, validation, lookups, result, error: error ?? (send.error && `Some rows may have been imported. Retry this same batch to get their results. ${send.error}`), busy: send.busy, batchId: batch?.requestId, previewRows: batch?.previewRows, backHref: "/settings" }}
    onKind={value => { setKind(value); setCsv(null); setFileName(null); }}
    onStep={setStep} onMapping={(field, column) => setMapping({ ...mapping, [field]: column })}
    onFile={async file => {
      setCsv(null); setError(null);
      if (!file) return;
      setFileName(file.name);
      try { stage(parseCsv(decodeCsv(await file.arrayBuffer()))); } catch (err) { setError(err instanceof Error ? err.message : "Could not read CSV"); }
    }}
    onEdit={(rowIndex, field, value) => {
      // Editing works for unmapped fields too: materialize the current map.
      const headers: string[] = fields.map(field => field.name), values = rows.map(row => headers.map(header => row[header] ?? ""));
      values[rowIndex][headers.indexOf(field)] = value;
      stage({ headers, rows: values });
    }}
    onCommit={() => void commit()} onCorrectBlocked={correctBlocked} onDiscard={discard} onNextFile={nextFile}
  />;
}

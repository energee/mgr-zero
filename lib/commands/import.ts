import { z } from "zod";
import { CommandError, DeadlockError, defineCommand, UncertainCommandError, unwrap } from "./registry";
import { CUSTOMER_EXISTS, IMPORT_KINDS, IMPORT_ROW_CAP, PRICE_REFERENCE_FIELDS, importRowKey, isImportUuid, validateImportRow, type ImportOutcome } from "@/lib/import-csv";

// Imports preserve raw batch identity while resolving existing references per atomic row.
// Concurrent row RPCs per import. ponytail: fixed; raise it if a 5000-row import is still slow.
const IMPORT_CONCURRENCY = 8;

defineCommand({
  name: "import_csv",
  description: "Import CSV customers, ship-tos, brand/SKUs, channel prices or opening balances with existing reference names or IDs; each row commits independently and the same requestId safely replays the exact raw batch",
  compensation: "Cannot be undone as a batch; fix each committed row through its own record.",
  input: z.object({ kind: z.enum(IMPORT_KINDS).describe("What the CSV rows hold"), rows: z.array(z.record(z.string(), z.string())).min(1).max(IMPORT_ROW_CAP) }),
  roles: ["admin"],
  // A person's upload: an approval card cannot show a CSV row, so no agent may propose one.
  agentHidden: true,
  handler: async (ctx, input, execution) => {
    const batch = await unwrap(ctx.db.rpc("begin_csv_import", { p_brewery: ctx.breweryId, p_kind: input.kind, p_rows: input.rows, p_request_id: execution.requestId }));
    // An older database cannot distinguish saved rows from unfinished ones.
    if (!batch?.finished) throw new CommandError("CSV import is being updated. Retry the same batch shortly.", 503, "import_updating");
    const finished = new Set(batch.finished);
    const outcomes = new Array<ImportOutcome>(input.rows.length);
    const importRow = async (row: number) => {
      if (!finished.has(row)) {
        const errors = validateImportRow(input.kind, input.rows[row]);
        if (errors.length) {
          outcomes[row] = { row: row + 1, status: "blocked", error: errors.join("; ") };
          return;
        }
      }
      const outcome = await unwrap(ctx.db.rpc("import_csv_row", { p_brewery: ctx.breweryId, p_request_id: execution.requestId, p_row_n: row })) as ImportOutcome;
      outcomes[row] = { ...outcome, row: row + 1 };
      if (outcome.status !== "blocked") return;
      if (outcome.error?.startsWith("duplicate key value violates unique constraint")) {
        // The RPC stores a per-row failure as data, so it never passes through rpcError.
        console.error("import_csv duplicate:", outcome.error);
        if (input.kind === "customers") outcomes[row].error = CUSTOMER_EXISTS;
        else if (input.kind === "products_skus") outcomes[row].error = "This package or UPC already exists";
        else outcomes[row].error = "This record already exists";
      } else if (outcome.error?.includes("violates") && outcome.error.includes("constraint")) {
        console.error("import_csv constraint:", outcome.error);
        outcomes[row].error = "Check the row’s values and references before importing it again.";
      }
    };
    // atomic-exempt: independent CSV rows; every dependent write within a row shares one RPC transaction.
    // Rows sharing importRowKey run in file order; distinct keys run IMPORT_CONCURRENCY at a time (#758).
    // A UPC can collide across products, so a products file with any UPC runs entirely in order.
    const anyUpc = input.kind === "products_skus" && input.rows.some(r => r.upc?.trim());
    // A name and its UUID can identify the same price cell under different keys, so a
    // price file runs in order when any reference column mixes names and UUIDs.
    const mixedRefs = input.kind === "channel_prices" && PRICE_REFERENCE_FIELDS.some(field =>
      input.rows.some(row => isImportUuid(row[field])) && input.rows.some(row => !isImportUuid(row[field])));
    const queues = [...Map.groupBy(input.rows.keys(), row => anyUpc || mixedRefs ? "" : importRowKey(input.kind, input.rows[row], row)).values()];
    // After one row RPC throws, stop starting rows: the command fails, and rows
    // committed after its error would be invisible to the caller.
    let failed = false, next = 0;
    await Promise.all(Array.from({ length: Math.min(IMPORT_CONCURRENCY, queues.length) }, async () => {
      while (!failed && next < queues.length) {
        for (const row of queues[next++]) {
          if (failed) return;
          try { await importRow(row); } catch (error) {
            failed = true;
            // Other rows may be saved, so the wizard must keep the batch for Retry same batch (#2822).
            if (error instanceof DeadlockError) throw new UncertainCommandError("Someone else was saving a related record at the same moment.", error.status, error.code);
            throw error;
          }
        }
      }
    }));
    return { committed: outcomes.filter(r => r.status === "committed").length, blocked: outcomes.filter(r => r.status === "blocked").length, outcomes };
  },
});

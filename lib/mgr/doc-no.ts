// lib/mgr/doc-no.ts — document labels for the per-brewery counters in
// brewery_counters (order, invoice, transfer, …). The pad width is a document
// convention, so it lives here rather than in each page that prints one.
export const docNo = (prefix: string, n: number | null, fallback: string) =>
  n ? `${prefix}-${String(n).padStart(4, "0")}` : fallback;

/** Who an order is for: its customer, or the taproom a transfer goes to. */
export const orderParty = (order: { customers?: { name: string } | null; to_location?: { name: string } | null }) =>
  order.customers?.name ?? `Taproom transfer${order.to_location ? ` to ${order.to_location.name}` : ""}`;

export const trfNo = (n: number | null) => docNo("TRF", n, "Transfer");
export const batNo = (n: number | null) => docNo("B", n, "Batch");
/** What a batch or tank with no brand chosen yet says in place of one; the Batches table and Cellar say the same. */
export const NO_BRAND = "No brand yet";
/** A batch named for staff: "B-0003 · Hazy IPA", or "B-0003 · No brand yet" before one is chosen. */
export const batchLabel = (n: number | null, brand: string | null) => `${batNo(n)} · ${brand ?? NO_BRAND}`;
export const runNo = (n: number | null) => docNo("RUN", n, "Run");
export const poNo = (n: number | null) => docNo("PO", n, "Purchase order");

import { expect, it } from "vitest";
import { beginRecovery, discardRecovery, finishRecovery, hasRecoveryForTarget, inFlightRequests, readRecoveries } from "@/lib/commands/recovery";
const context = { actorId: "a", breweryId: "b" };
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
it("freezes a committed request across edits and reload, without exposing another tenant's work", () => {
  const disk = storage();
  const first = beginRecovery(disk, context, "/inventory", "record_movement", { qty: 2 }).attempt;
  expect(() => beginRecovery(disk, context, "/inventory", "record_movement", { qty: 3 })).toThrow("Retry saved request");
  const recovered = readRecoveries(disk, context)[0];
  expect(recovered).toEqual(first);
  expect(beginRecovery(disk, context, "/inventory", "record_movement", { qty: 2 }).attempt).toEqual(first);
  expect(readRecoveries(disk, { ...context, actorId: "other" })).toEqual([]);
  expect(readRecoveries(disk, { ...context, breweryId: "other" })).toEqual([]);
  expect(readRecoveries(disk, { ...context, customerId: "other" })).toEqual([]);
  finishRecovery(disk, first);
  expect(readRecoveries(disk, context)).toEqual([]);
  expect(beginRecovery(disk, context, "/inventory", "record_movement", { qty: 3 }).attempt.requestId).not.toBe(first.requestId);
});
it("refuses to send when durable storage fails", () => {
  const disk = storage();
  disk.setItem = () => { throw new Error("Storage full"); };
  expect(() => beginRecovery(disk, context, "/inventory", "record_movement", {})).toThrow("Storage full");
});

it("restores the original CSV manifest and the owning screen's own data (preview row numbers)", () => {
  const disk = storage();
  const input = { kind: "opening_balances", rows: [{ qty: "3", binId: "bin" }, { qty: "4", binId: "bin" }] };
  const original = beginRecovery(disk, context, "/settings/import", "import_csv", input, { requestId: "batch-id", owner: { id: "import", data: [2, 5] } }).attempt;
  input.rows[0].qty = "9";
  expect(readRecoveries(disk, context)).toEqual([original]);
  expect(original.input).toEqual({ kind: "opening_balances", rows: [{ qty: "3", binId: "bin" }, { qty: "4", binId: "bin" }] });
  expect(original.owner).toEqual({ id: "import", data: [2, 5] });
});

it("scopes an unresolved request to the caller's target: another row proceeds, an edit to the same row waits (#615)", () => {
  const disk = storage();
  const cellA = beginRecovery(disk, context, "/pricing", "set_channel_price", { formatId: "f", unitPriceCents: 100 }, { target: "channel:group-a:f" }).attempt;
  const cellB = beginRecovery(disk, context, "/pricing", "set_channel_price", { formatId: "f", unitPriceCents: 200 }, { target: "channel:group-b:f" }).attempt;
  expect(cellB.requestId).not.toBe(cellA.requestId);
  expect(readRecoveries(disk, context)).toEqual([cellA, cellB]);
  expect(cellA.target).toBe("channel:group-a:f");
  expect(() => beginRecovery(disk, context, "/pricing", "set_channel_price", { formatId: "f", unitPriceCents: 150 }, { target: "channel:group-a:f" })).toThrow("Retry saved request");
});

it("keeps a command without a target locked by name, so a changed create cannot duplicate (#615)", () => {
  const disk = storage();
  const first = beginRecovery(disk, context, "/inventory", "record_movement", { skuId: "sku", binId: "bin-a", qty: 2 }).attempt;
  expect(() => beginRecovery(disk, context, "/inventory", "record_movement", { skuId: "sku", binId: "bin-b", qty: 2 })).toThrow("Retry saved request");
  expect(() => beginRecovery(disk, context, "/inventory", "record_movement", { skuId: "sku", binId: "bin-b", qty: 2 }, { target: "bin-b" })).not.toThrow();
  expect(readRecoveries(disk, context)[0]).toEqual(first);
});

it("Discard removes the saved request so a changed submit proceeds with a new identity", () => {
  const disk = storage();
  const first = beginRecovery(disk, context, "/inventory", "record_movement", { binId: "bin", qty: 2 }).attempt;
  expect(() => beginRecovery(disk, context, "/inventory", "record_movement", { binId: "bin", qty: 3 })).toThrow("Retry saved request");
  finishRecovery(disk, first);
  expect(beginRecovery(disk, context, "/inventory", "record_movement", { binId: "bin", qty: 3 }).attempt.requestId).not.toBe(first.requestId);
});

it("lets an explicit new request id replace the saved attempt for its key: a deliberate new exact attempt (#615)", () => {
  const disk = storage();
  const first = beginRecovery(disk, context, "/settings/pos", "sync_square_catalog", {}, { requestId: "old" }).attempt;
  expect(beginRecovery(disk, context, "/settings/pos", "sync_square_catalog", {}, { requestId: "old" }).attempt).toEqual(first);
  expect(() => beginRecovery(disk, context, "/settings/pos", "sync_square_catalog", { changed: true }, { requestId: "old" })).toThrow("Retry saved request");
  const corrected = beginRecovery(disk, context, "/settings/pos", "sync_square_catalog", { retryConflict: true }, { requestId: "new" }).attempt;
  expect(corrected.requestId).toBe("new");
  expect(readRecoveries(disk, context)).toEqual([corrected]);
  // Without an explicit id the saved attempt still wins.
  expect(beginRecovery(disk, context, "/settings/pos", "sync_square_catalog", { retryConflict: true }).attempt.requestId).toBe("new");
});

it("retains chat provenance and refuses a different preview or manual write over its uncertain result", () => {
  const disk = storage();
  const previewToken = "11111111-1111-4111-8111-111111111111";
  const provenance = { origin: "chat" as const, conversationId: "conversation", previewToken };
  const saved = beginRecovery(disk, context, "/inventory", "record_movement", { qty: 2 }, { requestId: previewToken, provenance }).attempt;
  expect(readRecoveries(disk, context)[0].provenance).toEqual(provenance);
  expect(beginRecovery(disk, context, "/inventory", saved.name, saved.input, { requestId: previewToken, provenance }).resumed).toBe(true);
  expect(() => beginRecovery(disk, context, "/inventory", saved.name, saved.input)).toThrow("Retry saved request");
  expect(() => beginRecovery(disk, context, "/inventory", saved.name, saved.input, { requestId: "another-preview", provenance })).toThrow("Retry saved request");
  expect(readRecoveries(disk, context)).toEqual([saved]);
});

it("rejects reusing an unresolved request identity for another row or operation", () => {
  const disk = storage();
  const first = beginRecovery(disk, context, "/orders", "record_pick", { orderId: "a" }, { requestId: "request", target: "a" }).attempt;
  expect(() => beginRecovery(disk, context, "/orders", "record_pick", { orderId: "b" }, { requestId: first.requestId, target: "b" })).toThrow("another saved action");
  expect(() => beginRecovery(disk, context, "/orders", "ship_order", { orderId: "a" }, { requestId: first.requestId, target: "a" })).toThrow("another saved action");
  expect(readRecoveries(disk, context)).toEqual([first]);
});

it("blocks competing packaging writes by run identity until explicit discard, without locking other runs", () => {
  const disk = storage();
  const saved = beginRecovery(disk, context, "/packaging/run-a", "close_packaging_run", { runId: "run-a", lotCode: "Exact lot" }, { target: "run-a", exclusiveTarget: true }).attempt;
  expect(hasRecoveryForTarget(disk, context, "run-a")).toBe(true);
  expect(() => beginRecovery(disk, context, "/packaging/run-a", "correct_packaging_material_record", { recordId: "record" }, { target: "run-a", exclusiveTarget: true })).toThrow("earlier request");
  expect(() => beginRecovery(disk, context, "/packaging/run-a", saved.name, saved.input, { target: "run-a", requestId: "replacement", exclusiveTarget: true })).toThrow("earlier request");
  expect(() => beginRecovery(disk, context, "/packaging/run-b", "close_packaging_run", { runId: "run-b" }, { target: "run-b", exclusiveTarget: true })).not.toThrow();
  expect(readRecoveries(disk, { ...context, actorId: "other" })).toEqual([]);
  expect(readRecoveries(disk, { ...context, breweryId: "other" })).toEqual([]);
  inFlightRequests.add(saved.requestId);
  try { expect(() => discardRecovery(disk, context, saved.requestId)).toThrow("still being sent"); }
  finally { inFlightRequests.delete(saved.requestId); }
  expect(discardRecovery(disk, context, saved.requestId)).toBe(true);
  expect(hasRecoveryForTarget(disk, context, "run-a")).toBe(false);
  expect(readRecoveries(disk, context)).toHaveLength(1);
  const fresh = beginRecovery(disk, context, "/packaging/run-a", saved.name, { runId: "run-a", lotCode: "Changed" }, { target: "run-a", exclusiveTarget: true }).attempt;
  expect(fresh.requestId).not.toBe(saved.requestId);
});

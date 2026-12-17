import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NewTransferView } from "../components/mgr/views/new-transfer";
import { countDefaultBin } from "../lib/mgr/cycle-count-view";
import { newTransferDraft } from "./fixtures/transfers";
import { toNewTransferViewProps } from "../lib/mgr/new-transfer-view";
import { transferDetailSubmitted } from "./fixtures/transfers";
import { toTransferDetailViewProps, transferReceiveReason, transferReceiveSources, transferSourceQty, type TransferSourceLine } from "../lib/mgr/transfer-detail-view";
import { toTransfersViewProps } from "../lib/mgr/transfers-view";
import { stockTransferReceiptQty } from "../lib/mgr/fulfillment-workflow";

describe("transfer lifecycle", () => {
  it.each(["submitted", "picked", "in_transit"])("keeps %s transfers receivable", status => {
    const model = toTransferDetailViewProps({ ...transferDetailSubmitted, transfer: { ...transferDetailSubmitted.transfer, status } });
    expect(model.nextVerb).toBeDefined();
    expect(model.received).toBe(false);
  });

  it("keeps Sales read-only and permits combined Warehouse memberships", () => {
    const snapshot = { ...transferDetailSubmitted, roles: ["sales"] };
    expect(toTransferDetailViewProps(snapshot).nextVerb).toBeUndefined();
    expect(toTransfersViewProps({ transfers: [{ ...snapshot.transfer, line_count: 2 }], roles: ["sales"] }).rows[0].verb).toBeUndefined();
    expect(toTransferDetailViewProps({ ...snapshot, roles: ["sales", "warehouse"] }).nextVerb).toBe("Receive");
    const routed = toTransferDetailViewProps({ ...snapshot, roles: ["warehouse"], transfer: { ...snapshot.transfer, deliveries: [{ delivered_at: null }] } });
    expect(routed.cancelBlockedReason).toContain("before cancelling");
  });

  it.each(["received", "cancelled"])("removes the next action from %s transfers in both list and detail", status => {
    const transfer = { ...transferDetailSubmitted.transfer, status, cancel_reason: status === "cancelled" ? "Wrong destination" : null };
    const detail = toTransferDetailViewProps({ ...transferDetailSubmitted, transfer });
    const list = toTransfersViewProps({ transfers: [{ ...transfer, line_count: 2 }] });
    expect(detail.nextVerb).toBeUndefined();
    expect(list.rows[0].verb).toBeUndefined();
    expect(detail.received).toBe(status === "received");
  });
});

describe("transfer source allocation", () => {
  it("caps a receipt at the requested quantity without turning a zero pick into a full receipt", () => {
    expect(stockTransferReceiptQty(2, 3)).toBe(2);
    expect(stockTransferReceiptQty(2, 1)).toBe(1);
    expect(stockTransferReceiptQty(2, 0)).toBe(0);
    expect(stockTransferReceiptQty(2, null)).toBe(2);
  });

  it("requires an exact valid source allocation before receiving, including material precision", () => {
    const source = { lotId: "lot", name: "Malt", lotCode: "M", qty: 10 };
    const lines: TransferSourceLine[] = [{ id: "line", qty: 0.3, step: 0.0001, sources: [source, { ...source, lotId: null }] }];
    expect(transferReceiveReason(lines, { line: { lot: "0.1", "": "0.2" } })).toBeNull();
    expect(transferReceiveReason(lines, { line: { lot: "0.3", "": "-1" } })).toContain("nonnegative");
    expect(transferReceiveReason(lines, { line: { lot: "0.30001" } })).toContain("4 decimal places");
    expect(transferReceiveReason(lines, { line: { lot: "1e2" } })).toContain("exponent");
    expect(transferReceiveReason(lines, { line: { lot: "NaN" } })).toContain("nonnegative");
    expect(transferReceiveReason(lines, { line: { lot: "" } })).toContain("totaling 0.3");
    expect(transferReceiveReason([{ ...lines[0], qty: 11, sources: [source] }], {})).toContain("only 10");
    expect(transferReceiveReason([{ ...lines[0], qty: 1.2345, sources: [source] }], {})).toBeNull();
    expect(transferReceiveReason([{ ...lines[0], step: 0.01, qty: 1.2345, sources: [source] }], {})).toContain("2 decimal places");
  });

  it("prefills only a sole source and preserves explicit clearing and zero", () => {
    expect(transferSourceQty(undefined, 1, 2.5)).toBe("2.5");
    expect(transferSourceQty(undefined, 2, 2.5)).toBe("");
    expect(transferSourceQty(undefined, 0, 2.5)).toBe("");
    expect(transferSourceQty("", 1, 2.5)).toBe("");
    expect(transferSourceQty("0", 1, 2.5)).toBe("0");
    expect(transferSourceQty(undefined, 1, 0)).toBe("0");
  });

  it("preserves split-lot and untracked identity without allocating blank quantities", () => {
    const lines = transferDetailSubmitted.sources!;
    expect(transferReceiveSources(lines, {})).toEqual([
      { lineId: "l1", sources: [{ lotId: "lot-hazy", qty: 2 }] },
      { lineId: "l2", sources: [] },
    ]);
    const received = transferReceiveSources(lines, { l1: { "lot-hazy": "" }, l2: { "lot-pils": "3.5", "": "0.5" } });
    expect(received).toEqual([
      { lineId: "l1", sources: [] },
      { lineId: "l2", sources: [{ lotId: "lot-pils", qty: 3.5 }, { lotId: null, qty: 0.5 }] },
    ]);
  });

  it("isolates the same lot on separate lines and retains four-decimal material quantities", () => {
    const source = { lotId: "same-lot", name: "Malt", lotCode: "M-1", qty: 10 };
    const lines: TransferSourceLine[] = [
      { id: "first", qty: 1.2345, step: 0.0001, sources: [source] },
      { id: "second", qty: 2.3456, step: 0.0001, sources: [source] },
    ];
    const quantities = { first: { "same-lot": "0.1234", removed: "99" }, second: { "same-lot": "0" }, removed: { "same-lot": "99" } };
    const before = structuredClone({ lines, quantities });
    expect(transferReceiveSources(lines, quantities)).toEqual([
      { lineId: "first", sources: [{ lotId: "same-lot", qty: 0.1234 }] },
      { lineId: "second", sources: [] },
    ]);
    expect({ lines, quantities }).toEqual(before);
    expect(transferReceiveSources(lines, {})[1].sources[0].qty).toBe(2.3456);
  });
});

describe("New transfer sheet (inventory-L166, L191, L192)", () => {
  const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
  const model = { ...toNewTransferViewProps(newTransferDraft), from: "", to: "" };

  it("picks each line's SKU from the order form's searchable picker", () => {
    const markup = html(createElement(NewTransferView, { model }));
    expect(markup).toMatch(/<span id="[^"]+" hidden="">Line 1 SKU<\/span>/);
    expect(markup).not.toMatch(/aria-label="Line 1 SKU"/);
  });

  it("labels each line's quantity Qty and keeps its line in the accessible name", () => {
    const markup = html(createElement(NewTransferView, { model }));
    expect(markup).toMatch(/<label[^>]*>Qty<\/label>/);
    expect(markup).toMatch(/aria-label="Line 1 qty"/);
  });

  it("says Select location until From and To are picked, not the field's own label", () => {
    const markup = html(createElement(NewTransferView, { model }));
    expect(markup.match(/Select location/g)).toHaveLength(2);
  });

  it("starts From bin on the bin holding the most stock at that location, else its first bin", () => {
    const bins = [{ id: "cold", location_id: "w" }, { id: "orders", location_id: "w" }, { id: "tap", location_id: "t" }];
    const onHand = [{ location_id: "t", bin_id: "tap", qty: 90 }, { location_id: "w", bin_id: "cold", qty: 2 }, { location_id: "w", bin_id: "orders", qty: 40 }];
    expect(countDefaultBin(onHand, [{ id: "w" }], bins).binId).toBe("orders");
    expect(countDefaultBin([], [{ id: "w" }], bins).binId).toBe("cold");
  });

  it("an empty Transfers list says how to start one", () => {
    expect(toTransfersViewProps({ transfers: [] }).empty).toEqual({ title: "No transfers yet: New transfer moves stock between locations" });
  });
});

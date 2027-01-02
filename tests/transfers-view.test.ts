import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NewTransferView } from "../components/mgr/views/new-transfer";
import { countDefaultBin } from "../lib/mgr/cycle-count-view";
import { newTransferDraft, transferDetailSubmitted, transfersList } from "./fixtures/transfers";
import { newTransferReason, transferBinStock, transferDraftLines } from "../lib/mgr/new-transfer-view";
import { toTransferDetailViewProps, transferReceiveReason, transferRouteReason, transferLineStatus, transferReceiveSources, transferSourceQty, type TransferSourceLine } from "../lib/mgr/transfer-detail-view";
import { singleTransferSku, toTransfersViewProps } from "../lib/mgr/transfers-view";
import { stockTransferOpenQty, stockTransferReceiptQty } from "../lib/mgr/fulfillment-workflow";
import { TransferActions } from "../app/(app)/transfers/[id]/transfer-actions";
import { TransferActionsView } from "../components/mgr/views/transfer-actions";

const run = vi.hoisted(() => vi.fn<(name: string, input: unknown) => Promise<boolean>>(async () => true));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, pending: null, error: null, run }) }));

describe("receiving from the transfer page", () => {
  const line = { id: "beer", name: "Hazy", skuId: "sku", materialId: null, kegPoolId: null, kegSize: null, fromBinId: "bin", qty: 10, qtyPicked: null as number | null, packageType: undefined as string | undefined };
  const kegs = { ...line, id: "kegs", name: "Owned", skuId: null, kegPoolId: "pool", kegSize: "half_bbl", qty: 3 };
  const stock = [
    { bin_id: "bin", kind: "sku" as const, stock_id: "sku", lot_id: "lot", keg_size: null, name: "Hazy", unit: "SKU units", lot_code: "L-1", qty: 8 },
    { bin_id: "bin", kind: "keg" as const, stock_id: "pool", lot_id: null, keg_size: "sixth_bbl", name: "Owned", unit: "empty kegs", lot_code: null, qty: 9 },
  ];
  const page = (status: string, lines = [line, kegs], onRoute = false) => TransferActions({
    model: toTransferDetailViewProps(transferDetailSubmitted), transferId: "t", status, onRoute, lines, stock,
  }).props as Parameters<typeof import("../components/mgr/views/transfer-detail").TransferDetailView>[0];

  it("offers a zero for a line whose bin holds none of it", () => {
    expect(page("submitted").model.sources).toEqual([
      { id: "beer", qty: 10, requested: 10, step: 0.01, sources: [{ lotId: "lot", name: "Hazy", lotCode: "L-1", qty: 8 }] },
      { id: "kegs", qty: 3, requested: 3, step: 1, sources: [{ lotId: null, name: "Owned", lotCode: null, qty: 0 }] },
    ]);
  });

  it("takes full kegs whole, as empty kegs are (#2705)", () => {
    const { sources } = page("picked", [{ ...line, packageType: "keg", qty: 2, qtyPicked: 1.5 }]).model;
    expect(sources).toMatchObject([{ step: 1 }]);
    expect(transferReceiveReason(sources!, { beer: { lot: "1.5" } })).toBe("Enter whole kegs.");
    expect(transferRouteReason(sources!, { beer: { lot: "1.5" } }, false)).toBe("Enter whole kegs.");
    expect(transferRouteReason(sources!, { beer: { lot: "2" } }, false)).toBeNull();
    expect(transferReceiveReason(sources!, { beer: { lot: "1" } })).toBeNull();
  });

  it("picks and receives only what was entered, and never picks again once picked", async () => {
    const received = [{ lineId: "beer", qty: 8, sources: [{ lotId: "lot", qty: 8 }] }, { lineId: "kegs", qty: 0, sources: [] }];
    run.mockClear();
    page("submitted").actions!.onReceive!(received);
    await vi.waitFor(() => expect(run.mock.calls).toEqual([
      ["record_stock_transfer_pick", { transferId: "t", picks: [{ lineId: "beer", qty: 8 }, { lineId: "kegs", qty: 0 }] }],
      ["receive_stock_transfer", { transferId: "t", lines: received }],
    ]));
    run.mockClear();
    page("in_transit", [{ ...line, qtyPicked: 10 }]).actions!.onReceive!(received);
    await vi.waitFor(() => expect(run.mock.calls).toEqual([["receive_stock_transfer", { transferId: "t", lines: received }]]));
  });

  // Only a picked transfer can be a stop, so this is the way onto a route from the screen (#2779).
  it.each(["submitted", "picked"])("records what was entered as the pick of a %s transfer, then opens the route builder", async status => {
    const entered = [{ lineId: "beer", qty: 8, sources: [{ lotId: "lot", qty: 8 }] }, { lineId: "kegs", qty: 0, sources: [] }];
    run.mockClear(); router.push.mockClear();
    page(status).actions!.onAddToRoute!(entered);
    await vi.waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith("/routes/new?add=t"));
    expect(run.mock.calls).toEqual([["record_stock_transfer_pick", { transferId: "t", picks: [{ lineId: "beer", qty: 8 }, { lineId: "kegs", qty: 0 }] }]]);
  });

  it("stays on the transfer when the pick is refused", async () => {
    run.mockClear(); router.push.mockClear();
    run.mockResolvedValueOnce(false);
    page("submitted").actions!.onAddToRoute!([]);
    await new Promise(resolve => setTimeout(resolve));
    expect(run).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("opens the route builder for an in-transit transfer, whose pick can no longer change", async () => {
    run.mockClear(); router.push.mockClear();
    page("in_transit").actions!.onAddToRoute!([]);
    await vi.waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith("/routes/new?add=t"));
    expect(run).not.toHaveBeenCalled();
  });

  it("offers no route to a transfer that already has a stop", () => {
    expect(page("in_transit", [line], true).actions!.onAddToRoute).toBeUndefined();
  });

  it("waits for each line's quantity only while Add to route still has to record the pick", () => {
    const twoLots = [{ id: "beer", qty: 10, requested: 10, step: 0.01, sources: ["a", "b"].map(lotId => ({ lotId, name: "Hazy", lotCode: lotId, qty: 9 })) }];
    const button = (props: Partial<Parameters<typeof TransferActionsView>[0]>) => renderToStaticMarkup(createElement(TransferActionsView, { lines: twoLots, onAddToRoute: () => {}, ...props })).match(/<button[^>]*>Add to route/)?.[0];
    expect(button({})).toContain('disabled=""');
    expect(button({ pickFixed: true })).not.toContain('disabled=""');
    expect(button({ pickFixed: true, blocked: true })).toContain('disabled=""');
    expect(button({ onAddToRoute: undefined })).toBeUndefined();
  });

  it("says why a quantity typed on an in-transit transfer cannot go on a route, and ignores an unchanged one", () => {
    const beer = (lots: string[]) => [{ id: "beer", qty: 8, requested: 10, step: 0.01, sources: lots.map(lotId => ({ lotId, name: "Hazy", lotCode: lotId, qty: 9 })) }];
    const reason = "Hazy: 8 already left on a route. Enter any difference when you receive it.";
    expect(transferRouteReason(beer(["a"]), {}, true)).toBeNull();
    expect(transferRouteReason(beer(["a"]), { beer: { a: "8.00" } }, true)).toBeNull();
    expect(transferRouteReason(beer(["a"]), { beer: { a: "" } }, true)).toBeNull();
    expect(transferRouteReason(beer(["a"]), { beer: { a: "6" } }, true)).toBe(reason);
    expect(transferRouteReason(beer(["a"]), { beer: { a: "1e2" } }, true)).toBe(reason);
    expect(transferRouteReason(beer(["a", "b"]), {}, true)).toBeNull();
    expect(transferRouteReason(beer(["a", "b"]), { beer: { a: "5", b: "3" } }, true)).toBeNull();
    expect(transferRouteReason(beer(["a", "b"]), { beer: { a: "5" } }, true)).toBe(reason);
  });

  it("lets Add to route raise a pick up to the requested quantity before departure, but never Receive", () => {
    const lines = [{ id: "beer", qty: 6, requested: 10, step: 0.01, sources: [{ lotId: "a", name: "Hazy", lotCode: "a", qty: 20 }] }];
    expect(transferRouteReason(lines, {}, false)).toBeNull();
    expect(transferRouteReason(lines, { beer: { a: "10" } }, false)).toBeNull();
    expect(transferRouteReason(lines, { beer: { a: "11" } }, false)).toBe("Hazy: enter at most 10 in total.");
    expect(transferReceiveReason(lines, { beer: { a: "10" } })).toBe("Hazy: enter at most 6 in total.");
    // An untouched line keeps its pick of 6, even when the bin no longer holds the 10 requested.
    expect(transferRouteReason([{ ...lines[0], sources: [{ ...lines[0].sources[0], qty: 8 }] }], {}, false)).toBeNull();
  });
});

describe("transfer lifecycle", () => {
  it("uses brewery dates and names a single beer instead of counting it", () => {
    const transfer = { ...transferDetailSubmitted.transfer, status: "received", received_at: "2026-12-26T01:00:00Z" };
    const { rows } = toTransfersViewProps({
      ...transfersList, transfers: [...transfersList.transfers, { ...transfer, line_count: 1, sku: "Harbor · Case" }],
    });
    expect(rows[0].detail).toContain("2 lines · Submitted · Created Dec 24, 2026");
    expect(rows[1].detail).toContain("1 line · Picked · Created Dec 23, 2026");
    expect(rows[2].detail).toContain("Harbor · Case · Received Dec 25, 2026");
    expect(toTransferDetailViewProps({ ...transferDetailSubmitted, transfer })).toMatchObject({
      created: "Dec 24, 2026", receivedOn: "Dec 25, 2026",
    });
    expect(toTransferDetailViewProps(transferDetailSubmitted).receivedOn).toBeUndefined();
  });

  it.each(["submitted", "picked", "in_transit"])("keeps %s transfers receivable", status => {
    const model = toTransferDetailViewProps({ ...transferDetailSubmitted, transfer: { ...transferDetailSubmitted.transfer, status } });
    expect(model.nextVerb).toBeDefined();
    expect(model.received).toBe(false);
  });

  it("keeps Sales read-only and permits combined Warehouse memberships", () => {
    const snapshot = { ...transferDetailSubmitted, roles: ["sales"] };
    expect(toTransferDetailViewProps(snapshot).nextVerb).toBeUndefined();
    expect(toTransfersViewProps({ timeZone: snapshot.timeZone, transfers: [{ ...snapshot.transfer, line_count: 2 }], roles: ["sales"] }).rows[0].verb).toBeUndefined();
    expect(toTransferDetailViewProps({ ...snapshot, roles: ["sales", "warehouse"] }).nextVerb).toBe("Receive");
    const routed = toTransferDetailViewProps({ ...snapshot, roles: ["warehouse"], transfer: { ...snapshot.transfer, deliveries: [{ delivered_at: null }] } });
    expect(routed.cancelBlockedReason).toContain("before cancelling");
  });

  it.each(["received", "cancelled"])("removes the next action from %s transfers in both list and detail", status => {
    const transfer = { ...transferDetailSubmitted.transfer, status, cancel_reason: status === "cancelled" ? "Wrong destination" : null };
    const detail = toTransferDetailViewProps({ ...transferDetailSubmitted, transfer });
    const list = toTransfersViewProps({ timeZone: transferDetailSubmitted.timeZone, transfers: [{ ...transfer, line_count: 2 }] });
    expect(detail.nextVerb).toBeUndefined();
    expect(list.rows[0].verb).toBeUndefined();
    expect(detail.received).toBe(status === "received");
  });
});

describe("transfer source allocation", () => {
  it.each([
    ["submitted", null, 10], ["submitted", 4, 10],
    ["picked", 6, 6], ["in_transit", 6, 6],
    ["picked", null, 0], ["in_transit", null, 0],
    ["picked", 0, 0], ["in_transit", 0, 0],
    ["picked", 12, 10], ["in_transit", 12, 10],
  ] as const)("counts a %s transfer picked at %s as %s promised units", (status, picked, expected) => {
    expect(stockTransferOpenQty({ qty: 10, qty_picked: picked, stock_transfers: { status } })).toBe(expected);
  });

  it("caps a receipt at the requested quantity without turning a zero pick into a full receipt", () => {
    expect(stockTransferReceiptQty(2, 3)).toBe(2);
    expect(stockTransferReceiptQty(2, 1)).toBe(1);
    expect(stockTransferReceiptQty(2, 0)).toBe(0);
    expect(stockTransferReceiptQty(2, null)).toBe(2);
  });

  it("requires an exact valid source allocation before receiving, including material precision", () => {
    const source = { lotId: "lot", name: "Malt", lotCode: "M", qty: 10 };
    const lines: TransferSourceLine[] = [{ id: "line", qty: 0.3, requested: 0.3, step: 0.0001, sources: [source, { ...source, lotId: null }] }];
    expect(transferReceiveReason(lines, { line: { lot: "0.1", "": "0.2" } })).toBeNull();
    expect(transferReceiveReason(lines, { line: { lot: "0.3", "": "-1" } })).toContain("nonnegative");
    expect(transferReceiveReason(lines, { line: { lot: "0.30001" } })).toContain("4 decimal places");
    expect(transferReceiveReason(lines, { line: { lot: "1e2" } })).toContain("exponent");
    expect(transferReceiveReason(lines, { line: { lot: "NaN" } })).toContain("nonnegative");
    expect(transferReceiveReason(lines, { line: { lot: "" } })).toContain("Enter a quantity on every line");
    expect(transferReceiveReason(lines, { line: { lot: "0.3", "": "0.1" } })).toBe("Malt: enter at most 0.3 in total.");
    expect(transferReceiveReason([{ ...lines[0], qty: 11, sources: [source] }], {})).toContain("only 10");
    expect(transferReceiveReason([{ ...lines[0], qty: 1.2345, sources: [source] }], {})).toBeNull();
    expect(transferReceiveReason([{ ...lines[0], step: 0.01, qty: 1.2345, sources: [source] }], {})).toContain("2 decimal places");
  });

  it("receives less than the transfer asked for, but never treats a blank line as zero", () => {
    const source = { lotId: "a", name: "Hazy", lotCode: "A", qty: 9 };
    const split: TransferSourceLine = { id: "split", qty: 10, requested: 10, step: 0.01, sources: [source, { ...source, lotId: "b", lotCode: "B" }] };
    const sole: TransferSourceLine = { id: "sole", qty: 4, requested: 4, step: 0.01, sources: [source] };
    expect(transferReceiveReason([split], { split: { a: "5", b: "3" } })).toBeNull();
    expect(transferReceiveReason([split, sole], {})).toContain("Enter a quantity on every line");
    expect(transferReceiveReason([split, sole], { split: { a: "8" }, sole: { a: "" } })).toContain("Enter a quantity on every line");
    expect(transferReceiveReason([split, sole], { split: { a: "8" }, sole: { a: "0" } })).toBeNull();
    // Receiving nothing at all is a cancellation, which keeps its reason.
    expect(transferReceiveReason([split, sole], { split: { a: "0" }, sole: { a: "0" } })).toContain("Cancel the transfer");
    // A line picked at zero has nothing left to enter.
    expect(transferReceiveReason([{ ...split, qty: 0 }, sole], {})).toBeNull();

    expect(transferLineStatus(split, {})).toBe("Enter up to 10 from these sources.");
    expect(transferLineStatus(split, { a: "5", b: "3" })).toBe("Receiving 8 of 10. The other 2 stay recorded in the source bin.");
    expect(transferLineStatus(split, { a: "0" })).toBe("Receiving 0 of 10. The other 10 stay recorded in the source bin.");
    expect(transferLineStatus(sole, undefined)).toBe("Receiving 4 of 4.");
  });

  it("names the pick and the request while the pick can still be raised, and only the pick otherwise", () => {
    const source = { lotId: "a", name: "Hazy", lotCode: "A", qty: 20 };
    const line: TransferSourceLine = { id: "beer", qty: 6, requested: 10, step: 0.01, sources: [source, { ...source, lotId: "b", lotCode: "B" }] };
    expect(transferLineStatus(line, {}, true)).toBe("Enter up to 6 to receive, or up to 10 to add to a route.");
    expect(transferLineStatus(line, { a: "10" }, true)).toBe("10 entered: 6 picked, 10 requested.");
    expect(transferLineStatus(line, { a: "6" }, true)).toBe("Receiving 6 of 6 picked, 10 requested.");
    expect(transferLineStatus(line, { a: "5" }, true)).toBe("Receiving 5 of 6 picked, 10 requested. The other 1 stay recorded in the source bin.");
    // Picked in full, or not picked yet: one limit.
    expect(transferLineStatus({ ...line, qty: 10 }, {}, true)).toBe("Enter up to 10 from these sources.");
    expect(transferLineStatus(line, {}, false)).toBe("Enter up to 6 from these sources.");

    const drawn = (props: Partial<Parameters<typeof TransferActionsView>[0]>) => renderToStaticMarkup(createElement(TransferActionsView, { lines: [line], ...props }));
    expect(drawn({ onAddToRoute: () => {} })).toContain("or up to 10 to add to a route");
    expect(drawn({ onAddToRoute: () => {}, pickFixed: true })).toContain("Enter up to 6 from these sources.");
    expect(drawn({})).toContain("Enter up to 6 from these sources.");
  });

  it("accepts only whole empty kegs", () => {
    const kegs: TransferSourceLine[] = [{ id: "k", qty: 3, requested: 3, step: 1, sources: [{ lotId: null, name: "Owned", lotCode: null, qty: 5 }] }];
    expect(transferReceiveReason(kegs, { k: { "": "1.5" } })).toBe("Enter whole kegs.");
    expect(transferRouteReason(kegs, { k: { "": "1.5" } }, false)).toBe("Enter whole kegs.");
    expect(transferReceiveSources(kegs, { k: { "": "2" } })).toEqual([{ lineId: "k", qty: 2, sources: [{ lotId: null, qty: 2 }] }]);
  });

  it("shows what a received line moved, not what was picked, and where the rest is recorded", () => {
    const received = (qty_received: number | null) => toTransferDetailViewProps({
      ...transferDetailSubmitted,
      transfer: { ...transferDetailSubmitted.transfer, status: "received" },
      lines: [{ ...transferDetailSubmitted.lines[1], qty_picked: 4, qty_received }],
    });
    expect(received(3).lines[0]).toMatchObject({ qty: "3 of 4 units", detail: "Walk-in to Cold · 1 not received" });
    // The ledger could not tell this line from the others, so the pick is not shown as if it had arrived.
    expect(received(null)).toMatchObject({ receivedShort: false, lines: [{ qty: "4 units", detail: "Walk-in to Cold · received quantity not known" }] });
    expect(received(3).receivedShort).toBe(true);
    expect(received(4).lines[0]).toMatchObject({ qty: "4 of 4 units", detail: "Walk-in to Cold" });
    expect(received(4).receivedShort).toBe(false);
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
      { lineId: "l1", qty: 2, sources: [{ lotId: "lot-hazy", qty: 2 }] },
      { lineId: "l2", qty: 0, sources: [] },
    ]);
    const received = transferReceiveSources(lines, { l1: { "lot-hazy": "" }, l2: { "lot-pils": "3.5", "": "0.5" } });
    expect(received).toEqual([
      { lineId: "l1", qty: 0, sources: [] },
      { lineId: "l2", qty: 4, sources: [{ lotId: "lot-pils", qty: 3.5 }, { lotId: null, qty: 0.5 }] },
    ]);
  });

  it("isolates the same lot on separate lines and retains four-decimal material quantities", () => {
    const source = { lotId: "same-lot", name: "Malt", lotCode: "M-1", qty: 10 };
    const lines: TransferSourceLine[] = [
      { id: "first", qty: 1.2345, requested: 1.2345, step: 0.0001, sources: [source] },
      { id: "second", qty: 2.3456, requested: 2.3456, step: 0.0001, sources: [source] },
    ];
    const quantities = { first: { "same-lot": "0.1234", removed: "99" }, second: { "same-lot": "0" }, removed: { "same-lot": "99" } };
    const before = structuredClone({ lines, quantities });
    expect(transferReceiveSources(lines, quantities)).toEqual([
      { lineId: "first", qty: 0.1234, sources: [{ lotId: "same-lot", qty: 0.1234 }] },
      { lineId: "second", qty: 0, sources: [] },
    ]);
    expect({ lines, quantities }).toEqual(before);
    expect(transferReceiveSources(lines, {})[1].sources[0].qty).toBe(2.3456);
  });
});

it("names only a single SKU line, not a material, keg or multi-line transfer", () => {
  const labels = new Map([["a", "Harbor · Case"], ["b", "Pils · Keg"]]);
  expect(singleTransferSku([{ sku_id: "b" }], labels)).toBe("Pils · Keg");
  expect(singleTransferSku([{ sku_id: null }], labels)).toBeUndefined();
  expect(singleTransferSku([{ sku_id: "a" }, { sku_id: "b" }], labels)).toBeUndefined();
});

describe("New transfer sheet (inventory-L166, L191, L192)", () => {
  const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
  const model = { ...newTransferDraft, from: "", to: "" };

  it("picks each line's SKU from the order form's searchable picker", () => {
    const markup = html(createElement(NewTransferView, { model }));
    expect(markup).toMatch(/<span id="[^"]+" hidden="">Line 1 SKU<\/span>/);
    expect(markup).not.toMatch(/aria-label="Line 1 SKU"/);
  });

  it("checks all lines for each SKU against the selected bin without blocking planned stock", () => {
    const rows = [
      { bin_id: "cold", sku_id: "a", qty: "73" }, { bin_id: "dry", sku_id: "a", qty: "125" },
      { bin_id: "cold", sku_id: "b", qty: 0.3 }, { bin_id: "dry", sku_id: "c", qty: 4 },
    ];
    const skus = ["a", "b", "c"].map(id => ({ id, label: id }));
    const lines = [
      { skuId: "a", qty: "50" }, { skuId: "b", qty: "0.1" }, { skuId: "a", qty: "50" },
      { skuId: "b", qty: "0.2" }, { skuId: "c", qty: "1" },
    ];
    const draft = (bin: string) => transferDraftLines(lines, skus, transferBinStock(rows, bin), bin === "cold" ? "Cold" : "Dry");
    const markup = html(createElement(NewTransferView, { model: { ...newTransferDraft, fromBin: "Cold", lines: draft("cold") } }));
    expect(markup.match(/Only 73 on hand in Cold\. You can still create this transfer\./g)).toHaveLength(2);
    expect(markup).toContain("0.3 on hand in Cold");
    expect(markup).not.toContain("Only 0.3");
    expect(markup).toContain("Only 0 on hand in Cold");
    expect(draft("dry")[0].stockNote).toBe("125 on hand in Dry");
    expect(draft("")[0].stockNote).toBeUndefined();
    expect(newTransferReason({ fromId: "wh", toId: "tap", fromBinId: "cold", toBinId: "tap-cold", lines })).toBeNull();
    lines.pop();
    lines[2].qty = "23";
    expect(draft("cold")[0].stockNote).toBe("73 on hand in Cold");
  });

  it("puts Remove below each transfer line's picker, quantity and stock note", () => {
    const lines = model.lines.map((line, i) => ({ ...line, stockNote: `${i + 1} on hand in Cold` }));
    const markup = html(createElement(NewTransferView, { model: { ...model, lines } }));
    const rows = markup.split('data-slot="item"').slice(1);
    expect(rows).toHaveLength(2);
    rows.forEach((row, i) => {
      expect(row).toContain(`Line ${i + 1} SKU`);
      expect(row).toContain(`aria-label="Line ${i + 1} qty"`);
      expect(row).toMatch(new RegExp(`${i + 1} on hand in Cold.*?>Remove</button>`));
    });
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
    expect(toTransfersViewProps({ timeZone: transfersList.timeZone, transfers: [] }).empty).toEqual({ title: "No transfers yet: New transfer moves stock between locations" });
  });
});

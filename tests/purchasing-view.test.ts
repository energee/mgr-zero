// Purchasing views and domain presentation rules.
import { ConfirmDeleteControl } from "@/components/mgr/views/confirm-delete";
import { draftControls, receiptControls } from "./fixtures/purchase-controls";
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ContractView } from "../components/mgr/views/contract";
import { ContractsView } from "../components/mgr/views/contracts";
import { CycleCountView, CycleCountFooter } from "../components/mgr/views/cycle-count";
import { E } from "../components/mgr/e";
import { helpTexts } from "./help-texts";
import { NONE } from "../components/ui/select";
import { MaterialView } from "../components/mgr/views/material";
import { MaterialsOnHandView } from "../components/mgr/views/materials-on-hand";
import { NewPoView } from "../components/mgr/views/new-po";
import { PurchaseOrderRows, PurchaseOrdersView } from "../components/mgr/views/purchase-orders";
import { ReceiptView } from "../components/mgr/views/receipt";
import { ReceivePoView } from "../components/mgr/views/receive-po";
import { VendorView } from "../components/mgr/views/vendor";
import { VendorsView } from "../components/mgr/views/vendors";
import { VendorDetailView } from "../components/mgr/views/vendor-detail";
import { toVendorDetailViewProps } from "../lib/mgr/vendor-detail-view";
import {
  contractEdit, contractsList, cycleCountCans, materialCitra, materialsOnHandList,
  correctReceiptPo, draftPoCanSource, editPoCanSource, newPoDraft, receiptPoPartial, receivePoSent, vendorDetail, vendorEdit, vendorsList,
} from "./fixtures/purchasing";
import { contractRowView, toContractsViewProps } from "../lib/mgr/contracts-view";
import { toMaterialsOnHandViewProps, toMaterialsScopes } from "../lib/mgr/materials-on-hand-view";
import { poDetailStatus, poListStatus, purchaseOrderNext, purchaseOrderRow, toPurchaseOrdersViewProps } from "../lib/mgr/purchase-orders-view";
import { poLineDetail, poLineTitle, poLineTotal, poTotal, receiptLineBalance } from "../lib/mgr/receive-po-view";
import { receiptBillPresentation, receiptBillRequest, toPostedReceiptViewProps, type ReceiptSnapshot } from "../lib/mgr/receipt-view";
import { toVendorsViewProps } from "../lib/mgr/vendors-view";
import { contractSubmitReason } from "../lib/mgr/contract-view";
import { costOnMaterialPick, expectedFromLeadTime, labelBreakNote, leadTimeNote, newPoReason, poLineCents, poLineErrors, poTotalCents, prefillCost } from "../lib/mgr/new-po-view";
import { dollarsInput, optionalMoneyError, per1000, per1000Hint, PRICE_DECIMALS, toCents } from "../lib/mgr/money";
import { getCommandDefinition } from "../lib/commands/registry";
import "../lib/commands/all";
import { CLOSURE_FORM_ID, cropYearFromLotCode, receiveReason } from "../lib/mgr/receive-po-view";
import { CROP_YEAR_CASES } from "./crop-year-cases";
import { lotOptionLabel } from "../lib/mgr/cellar-addition-view";
import { beginRecovery, discardRecovery } from "../lib/commands/recovery";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const src = (file: string) => readFileSync(file, "utf8");

describe("Purchase orders", () => {
  it("uses material IDs rather than row keys and never manufactures selectable materials", () => {
    const pick = vi.spyOn(E, "pick");
    try {
      htmlOf(createElement(NewPoView, { controls: draftControls(), model: {
        vendor: "vendor", vendors: [{ id: "vendor", name: "Vendor" }], expected: "", materials: [],
        lines: [{ key: "row-0", materialId: "", qty: "1", cost: "" }],
      } }));
      expect(pick.mock.calls.find(([label]) => label === "Material")?.slice(1, 3)).toEqual([
        "", [{ value: "", label: "Select material", disabled: true }],
      ]);
    } finally { pick.mockRestore(); }
  });

  it("Vendor, Material, Received into and Bin prompts are unavailable choices (#1388)", () => {
    const pick = vi.spyOn(E, "pick");
    htmlOf(createElement(NewPoView, { controls: draftControls(), model: newPoDraft }));
    htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }));
    const calls = [...pick.mock.calls];
    pick.mockRestore();
    for (const label of ["Vendor", "Material", "Received into", "Bin"]) {
      const options = calls.find(([name]) => name === label)?.[2];
      expect(options, label).toEqual(expect.arrayContaining([
        expect.objectContaining({ value: "", disabled: true }),
      ]));
    }
  });

  it("a closed order with no next action is a row link, not an Open verb (#996)", () => {
    const model = toPurchaseOrdersViewProps({ title: "Purchase orders", rows: [
      { key: "po", title: "PO-0012 · Hop Co", detail: "received", href: "/purchase-orders/po" },
    ] });
    const markup = renderToStaticMarkup(createElement(PurchaseOrdersView, { model, createAction: null }));
    expect(markup).toContain('href="/purchase-orders/po"');
    expect(markup).toContain('aria-label="Open"');
    expect(markup).not.toMatch(/>Open</);
  });

  // #1586: the vendor page draws its open orders with the list's own rows.
  it("PurchaseOrderRows links a draft's next action and a received order's plain navigation", () => {
    const rows = [
      { key: "draft", title: "PO-0001 · Hop Co", detail: "Draft", verb: "Mark sent", tone: "info" as const, href: "/purchase-orders/draft" },
      { key: "done", title: "PO-0002 · Hop Co", detail: "Received", href: "/purchase-orders/done" },
    ];
    const linked = htmlOf(createElement(PurchaseOrderRows, { rows }));
    expect(linked).toContain('Mark sent<span class="sr-only"> PO-0001 · Hop Co</span>');
    expect(linked).toContain("PO-0002 · Hop Co");
    expect(linked).toContain('href="/purchase-orders/draft"');
    expect(linked).toContain('href="/purchase-orders/done"');
  });

  it("each order status names its next action; received and cancelled have none (#996)", () => {
    expect(purchaseOrderNext("draft")).toEqual({ verb: "Mark sent", tone: "info" });
    expect(purchaseOrderNext("sent")).toEqual({ verb: "Receive", tone: "info" });
    expect(purchaseOrderNext("partially_received")).toEqual({ verb: "Receive", tone: "attention" });
    expect(purchaseOrderNext("received")).toBeUndefined();
    expect(purchaseOrderNext("cancelled")).toBeUndefined();
  });

  it("a sent or partly received order is Overdue once its expected day has passed; the badge leads its status", () => {
    const po = { id: "po", status: "sent", closed_at: null, ordered_on: "2026-12-01", expected_on: "2026-12-20", lines_open: 1 };
    const overdue = (patch: Partial<typeof po> & { expected_on?: string }, today = "2026-12-23") => purchaseOrderRow({ ...po, ...patch }, today).overdue;
    expect(overdue({})).toBe(true);
    expect(overdue({ status: "partially_received" })).toBe(true);
    expect(overdue({}, "2026-12-20")).toBe(false);
    for (const status of ["draft", "received", "cancelled"]) expect(overdue({ status }), status).toBe(false);
    expect(purchaseOrderRow({ ...po, expected_on: null }, "2026-12-23").overdue).toBe(false);
    const draw = (today: string) => htmlOf(createElement(PurchaseOrderRows, { rows: [{ ...purchaseOrderRow(po, today), title: "PO-0003" }] })).replace(/<[^>]*>/g, "");
    expect(draw("2026-12-23")).toContain("Overdue Sent Dec 1, 2026 · expected Dec 20, 2026");
    expect(draw("2026-12-20")).not.toContain("Overdue");
  });

  it("list and detail read status in sentence case and name a short closure (#1501)", () => {
    const po = { status: "received", closed_at: null, close_reason: null, ordered_on: "2026-09-07", expected_on: "2026-09-10", sent_via: "mailto", lines_open: 0 };
    expect(poListStatus({ ...po, status: "draft", ordered_on: null })).toBe("Draft");
    expect(poListStatus(po)).toBe("Received");
    expect(poListStatus({ ...po, status: "sent" })).toBe("Sent Sep 7, 2026 · expected Sep 10, 2026");
    expect(poListStatus({ ...po, status: "partially_received", lines_open: 1 })).toBe("Partially received · 1 line still due");
    expect(poListStatus({ ...po, closed_at: "2026-09-12T00:00:00Z" })).toBe("Closed short");
    expect(poListStatus({ ...po, status: "cancelled", closed_at: "2026-09-12T00:00:00Z" })).toBe("Cancelled");
    expect(poDetailStatus({ ...po, closed_at: "2026-09-12T00:00:00Z", close_reason: "QA test close" })).toBe("Closed short · QA test close");
    expect(poDetailStatus({ ...po, status: "draft", ordered_on: null, sent_via: null })).toBe("Draft · not yet sent");
    expect(poDetailStatus(po)).toBe("Marked sent Sep 7, 2026 · from a mail client · expected Sep 10, 2026 · received");
  });

  it("a PO line puts its purchase unit on every quantity (#1501)", () => {
    const line = { qty_ordered: 10, qty_received: 8, qty_open: 0, expected_lot_code: null, material: { purchase_uom: "lb" } };
    expect(poLineDetail(line)).toBe("ordered 10 lb · received 8 lb · still due 0 lb");
    expect(poLineDetail({ ...line, expected_lot_code: "L-1" })).toBe("ordered 10 lb · received 8 lb · still due 0 lb · PO lot L-1");
    expect(poLineDetail({ ...line, material: null }, true)).toBe("ordered 10");
  });

  it("an order says what each line costs and what it totals, as the New PO form did (#2466)", () => {
    const unreceived = { qty_received: 0, expected_lot_code: null };
    const hops = { ...unreceived, qty_ordered: 12, qty_open: 12, unit_cost_cents: 1450, material: { purchase_uom: "lb" } };
    const malt = { ...unreceived, qty_ordered: 2750, qty_open: 2750, unit_cost_cents: 60, material: { purchase_uom: "lb" } };
    const unpriced = { ...malt, unit_cost_cents: null };
    // Nothing has been received on a draft, so its line gives only what is ordered.
    expect(poLineDetail(hops, true)).toBe("ordered 12 lb · $14.50/lb");
    expect(poLineDetail(hops)).toBe("ordered 12 lb · received 0 lb · still due 12 lb · $14.50/lb");
    expect([hops, malt, unpriced].map(poLineTotal)).toEqual(["$174.00", "$1,650.00", "No unit cost"]);
    expect(poTotal([hops, malt])).toBe("$1,824.00");
    expect(poTotal([hops, unpriced])).toBe("Not known: 1 line has no unit cost");
    expect(poTotal([unpriced, unpriced])).toBe("Not known: 2 lines have no unit cost");
  });

  it("a draft shows its total, expected date and line totals before Mark sent; receiving shows only the total (#2466)", () => {
    const line = { key: "hops", title: "Citra", detail: "ordered 12 lb · $14.50/lb", qty: "12 lb", total: "$174.00" };
    const draft = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...draftPoCanSource, total: "$1,824.00", expected: "Oct 31, 2026", lines: [line] } }));
    const markSent = draft.indexOf(">Mark sent<");
    for (const text of ["PO total", "$1,824.00", "Oct 31, 2026", "$14.50/lb", "$174.00"]) {
      expect(draft, text).toContain(text);
      expect(draft.indexOf(text), text).toBeLessThan(markSent);
    }
    expect(draft).not.toContain(">12 lb<");
    expect(htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, total: "$1,824.00" } }))).toContain("$1,824.00");
    const page = src("app/(app)/purchase-orders/[id]/page.tsx");
    expect(page).toContain("total: poTotal(po.lines)");
    // A sent order's status already names its expected date.
    expect(page).toContain('expected: po.status === "draft" && po.expected_on ? formatDate(po.expected_on) : undefined');
  });

  it("shows exactly what remains after partial, zero and excess receipt counts", () => {
    expect(receiptLineBalance(60, "15")).toEqual({ remaining: 45, excess: 0 });
    expect(receiptLineBalance(60, "0")).toEqual({ remaining: 60, excess: 0 });
    expect(receiptLineBalance(60, "65")).toEqual({ remaining: 0, excess: 5 });
    expect(receiptLineBalance(0.3, "0.1")).toEqual({ remaining: 0.2, excess: 0 });
    expect(receiptLineBalance(60, "")).toBeNull();
    expect(receiptLineBalance(60, "-1")).toBeNull();
    const model = { ...receivePoSent, lines: [{ key: "hops", title: "Cascade", detail: "", qty: "15", ordered: 80, received: 20, due: 60, unit: "lb", lot: "" }] };
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model }));
    expect(html).toContain("45 lb remaining after this receipt");
    expect(html.split('aria-label="Receipt preview"')[1]).toContain("Warehouse / Shelf");
    expect(html).toContain("80 lb ordered, 20 received, 60 due");
    expect(html).not.toContain("Previously received");
    expect(html).not.toContain(">Ordered<");
    expect(html).toContain("Received this time (lb)");
    // app/globals.css adds "(required)" to a required field's label, so the label does not say it too.
    expect(html).toContain(">Lot code<");
    expect(html).toMatch(/<input(?=[^>]*id="receipt-hops-lot")(?=[^>]*required="")/);
    expect(html).toContain('href="#receipt-hops-lot"');
    expect(receiveReason(model)).toContain("a lot code for Cascade");
  });

  it("does not add empty flex-gap rows to an ordinary multi-line receipt preview", () => {
    const lines = Array.from({ length: 20 }, (_, index) => ({
      key: String(index), title: `Material ${index}`, detail: "", qty: "1", ordered: 1, received: 0, due: 1, unit: "lb",
    }));
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, lines } }));
    const preview = html.split('aria-label="Receipt preview"')[1].split("</aside>")[0];
    expect(preview).not.toContain("<div></div>");
  });
  it("keeps the PO lot visible when the package has a different code", () => {
    const model = { ...receivePoSent, lines: [{ key: "hops", title: "Cascade", detail: "", qty: "15", ordered: 60, received: 0, due: 60, unit: "lb", expectedLot: "PO-A", lot: "BOX-B" }] };
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model }));
    expect(html).toMatch(/Expected lot[^]*?PO-A/);
    expect(html).toContain('value="BOX-B"');
  });

  it("rejects excess precision instead of previewing a rounded receipt or correction", () => {
    const line = { key: "hops", title: "Cascade", detail: "", qty: "0.12345", ordered: 1, received: 0, due: 1, unit: "lb" };
    const model = { ...receivePoSent, lines: [line] };
    expect(receiptLineBalance(1, line.qty)).toBeNull();
    expect(receiptLineBalance(1, "0.1234")).toEqual({ remaining: 0.8766, excess: 0 });
    expect(receiveReason(model)).toContain("at most four decimal places for Cascade");
    expect(receiveReason({ ...correctReceiptPo, lines: [line] })).toContain("at most four decimal places for Cascade");
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model }));
    expect(receiveReason(model)).not.toBeNull();
    expect(html).not.toContain("Remaining after receipt");
  });

  it("a vendor's observed lead time reads as orders and how they were sent (#1501)", () => {
    const vendor = { key: "v", name: "Hop Co", active: true, lead_time_days: null, receipt_date_discrepancy: false, contracts: [], observed: [
      { sent_via: "mailto", n: 2, avg_lead_days: 0 },
      { sent_via: "external", n: 1, avg_lead_days: 3.5 },
    ] };
    expect(toVendorsViewProps({ rows: [vendor] }).rows[0]).toEqual({
      key: "v", name: "Hop Co", status: "Active", leadTime: "Not set", contracts: 0, href: "/vendors/v",
      observed: "0 calendar days over 2 orders sent from a mail client · 3.5 calendar days over 1 order sent outside MGR",
    });
    const typed = toVendorsViewProps({ rows: [{ ...vendor, active: false, lead_time_days: 1, observed: [], contracts: [{}] }] }).rows[0];
    expect(typed).toMatchObject({ status: "Inactive", leadTime: "1 business day", observed: "No valid completed orders yet", contracts: 1 });
  });

  it("flags excluded receipt dates and links to evidence whether a valid average exists or not", () => {
    for (const observed of [[], [{ sent_via: "external", n: 1, avg_lead_days: 3 }]]) {
      const model = toVendorsViewProps({ rows: [{
        key: "v", name: "Hop Co", active: true, lead_time_days: 7,
        receipt_date_discrepancy: true, contracts: [], observed,
      }] });
      expect(model.rows[0]).toMatchObject({
        observed: `Date discrepancy: ${observed.length ? "3 calendar days over 1 order sent outside MGR" : "No valid completed orders yet"}`,
        observedWarning: true, observedHref: "/vendors/v#lead-time-evidence",
      });
      const html = htmlOf(createElement(VendorsView, { model, linkRows: true }));
      expect(html).toContain('href="/vendors/v#lead-time-evidence"');
      expect(html).toContain("Check dates");
      expect(html).not.toContain("No received orders yet");
    }
  });

  it("the live POs list links to a full-page shared New PO form", () => {
    const page = src("app/(app)/purchase-orders/page.tsx");
    expect(page).toMatch(/<PurchaseOrdersView\b/);
    expect(page).toContain('"/purchase-orders/new"');
    expect(page).not.toMatch(/<NewPoForm\b|list=\{/);
    // Open or All is the Status pick above the list, as on Orders and Deliveries, at the addresses the page always had.
    expect(page).toMatch(/<ScopePick label="Status"[^]*?href: "\/purchase-orders" [^]*?href: "\/purchase-orders\?all=1"/);
    const form = src("app/(app)/purchase-orders/new-po-form.tsx");
    expect(form).toMatch(/<NewPoView\b/);
    expect(form).not.toMatch(/<CommandForm\b/);
  });

  it("shares decimal counts, untracked lot omission, errors and disabled saving", () => {
    const pick = vi.spyOn(E, "pick");
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(),
      model: { vendor: "vendor-id", vendors: [{ id: "vendor-id", name: "Actual vendor" }], materials: [], expected: "", lines: [
        { key: "line", materialId: "", qty: "1.5", cost: "" },
      ] }, submitting: true, messages: "Request failed",
    }));
    // Radix mounts option DOM after hydration; assert the shared pick's identity contract.
    expect(pick).toHaveBeenCalledWith("Vendor", "vendor-id", expect.arrayContaining([{ value: "vendor-id", label: "Actual vendor" }]), expect.anything());
    pick.mockRestore();
    expect(html).toContain('value="1.5"');
    expect(html).toContain('step="any"');
    expect(html).toContain("Request failed");
    expect(html).toContain("Saving…");
    expect(html).toContain("disabled");
    expect(html).not.toContain("Expected lot");
    expect(html).toContain('href="/purchase-orders"');
    const page = src("app/(app)/purchase-orders/new/page.tsx");
    expect(page.indexOf('requirePagePermission(ctx, "create_purchase_order"')).toBeLessThan(page.indexOf('runPageQuery("list_vendors_and_contracts"'));
  });

  it("receiving and correction show editable actual unit costs and refuse invalid costs", () => {
    for (const model of [receivePoSent, correctReceiptPo]) {
      const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model }));
      expect(html).toContain('aria-label="2-row · 55 lb bags unit cost"');
      expect(html).toContain('value="28.50"');
      for (const cost of ["-1", "21474836.48", "1e3", "not a price"]) {
        expect(receiveReason({ ...model, lines: [{ key: "line", title: "Malt", detail: "", qty: 1, cost }] })).toContain("unit cost");
      }
      for (const cost of ["", "0", "12.34"]) {
        expect(receiveReason({ ...model, closure: undefined, lines: [{ key: "line", title: "Malt", detail: "", qty: 1, cost }] })).toBeNull();
      }
    }
  });

  it("omits a blank-count line's invalid cost when receiving but requires it on correction", () => {
    const lines = [
      { key: "included", title: "Malt", detail: "", qty: "1", cost: "12.34" },
      { key: "omitted", title: "Hops", detail: "", qty: "", cost: "-1", lot: "", cropYear: "1800" },
    ];
    const model = { ...receivePoSent, lines };
    expect(receiveReason(model)).toBeNull();
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model }));
    const skipped = html.match(/<fieldset[^>]*disabled[^>]*>.*?<\/fieldset>/g);
    expect(skipped).toHaveLength(2);
    expect(skipped![0]).toContain('aria-label="Hops unit cost"');
    expect(skipped![1]).toContain('aria-label="Hops lot"');
    expect(skipped![1]).toContain('aria-label="Hops crop year"');
    expect(skipped!.join("")).not.toContain('aria-label="Hops counted"');
    const correcting = receiveReason({ ...correctReceiptPo, lines });
    expect(correcting).toContain("a count for Hops");
    expect(correcting).toContain("a unit cost");
    expect(receiveReason({ ...receivePoSent, lines: lines.map(line => ({ ...line, qty: "1" })) })).toContain("a unit cost");
  });

  it("submits closure through its own form, so Enter in the reason never submits the receipt or send form", () => {
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }));
    expect(html).toMatch(new RegExp(`<input[^>]*aria-label="Closure reason"[^>]*form="${CLOSURE_FORM_ID}"|<input[^>]*form="${CLOSURE_FORM_ID}"[^>]*aria-label="Closure reason"`));
    expect(html).toMatch(new RegExp(`<button[^>]*type="submit"[^>]*form="${CLOSURE_FORM_ID}"|<button[^>]*form="${CLOSURE_FORM_ID}"[^>]*type="submit"`));
  });

  it("renders reason-bearing closure controls on the shared receive view", () => {
    const cancel = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }));
    expect(cancel).toContain("Cancel purchase order");
    expect(cancel).toContain("Closure reason");
    const short = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, state: "partially_received", closure: "short" } }));
    expect(short).toContain("Close short");
    expect(short).not.toContain("Cancel purchase order");
    const closed = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { title: "Closed PO", state: "received", status: "closed short · Vendor cancelled remainder" } }));
    expect(closed).toContain("Vendor cancelled remainder");
    expect(closed).not.toContain("Close short");
    expect(closed).not.toContain("Receive purchase order");
  });

  it("Receive purchase order and Correct receipt name what they wait for (#1485)", () => {
    const lines = receivePoSent.lines!;
    const receive = (patch: Partial<typeof receivePoSent>) => receiveReason({ ...receivePoSent, ...patch });
    expect(receive({})).toBeNull();
    // One -1 line among valid lines is named, never dropped from the receipt.
    expect(receive({ lines: lines.map(line => line.key === "hulls" ? { ...line, qty: "-1" } : line) })).toBe("Still needed: a count of zero or more for Rice hulls · 50 lb.");
    expect(receive({ lines: lines.map(line => line.key === "hulls" ? { ...line, qty: "1e3" } : line) })).toBe("Still needed: a count of zero or more for Rice hulls · 50 lb.");
    // A blank line is left out of a new receipt; an all-blank receipt counts nothing.
    expect(receive({ lines: lines.map(line => line.key === "hulls" ? { ...line, qty: "" } : line) })).toBeNull();
    expect(receive({ lines: lines.map(line => ({ ...line, qty: "" })) })).toBe("Still needed: a count above zero on at least one line.");
    // A 0 is a short line beside a received one; a receipt of only zeros records nothing (#1485).
    expect(receive({ lines: lines.map(line => line.key === "hulls" ? line : { ...line, qty: "0" }) })).toBeNull();
    expect(receive({ lines: lines.map(line => ({ ...line, qty: line.key === "hulls" ? "0" : "" })) })).toBe("Still needed: a count above zero on at least one line.");
    expect(receive({ lines: lines.map(line => ({ ...line, qty: "0" })) })).toBe("Still needed: a count above zero on at least one line.");
    expect(receive({ locationId: "", binId: "", receivedOn: "", lines: lines.map(line => line.key === "malt" ? { ...line, lot: " " } : line) }))
      .toBe("Still needed: a location, a bin, a received day, and a lot code for 2-row · 55 lb bags.");
    // A lot-tracked line counted 0 needs no lot.
    expect(receive({ lines: lines.map(line => line.key === "malt" ? { ...line, qty: "0", lot: "" } : line) })).toBeNull();
    const correct = (patch: Partial<typeof correctReceiptPo>) => receiveReason({ ...correctReceiptPo, ...patch });
    expect(correct({})).toBeNull();
    expect(correct({ correctionReason: " ", lines: correctReceiptPo.lines!.map(line => line.key === "hulls" ? { ...line, qty: "" } : line) }))
      .toBe("Still needed: a correction reason and a count for Rice hulls · 50 lb.");
    expect(receiveReason({ ...receivePoSent, state: "draft" })).toBeNull();
  });

  it("prints Receive's reason beside its own button, apart from the closure reason (#1485)", () => {
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, locationId: "" } }));
    const button = html.match(/<button[^>]*>Receive purchase order<\/button>/)?.[0];
    expect(button).toContain('disabled=""');
    const id = button?.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toMatch(new RegExp(`<p id="${id}"[^>]*>Still needed: a location\\.</p>`));
  });

  it("offers Receive purchase order and a route back to the purchase list", () => {
    expect(htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }))).toMatch(/>Receive purchase order</);
    expect(htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }))).toContain('href="/purchase-orders"');
  });

  it("draft receiving keeps counts read-only and only offers the send attestation", () => {
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, state: "draft" } }));
    expect(html).toContain("Mark sent");
    expect(html).toContain("MGR does not email the vendor.");
    expect(html).not.toContain("Receive purchase order");
    expect(html).not.toContain('type="number"');
    const receiving = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { title: "Actual PO", lines: [{ key: "line-id", title: "Actual material", detail: "expected 4", qty: "5.5", lot: "" }] } }));
    expect(receiving).toContain('value="5.5"');
    expect(receiving).toContain("Lot code off the package");
    expect(receiving).toContain("Best by");
    expect(receiving).not.toContain('max="4"');
  });

  it("#1584 picking a vendor prefills Expected with today plus its lead time in business days, or blank without one", () => {
    expect(expectedFromLeadTime("2026-10-28", 7)).toBe("2026-11-06");
    expect(expectedFromLeadTime("2026-12-30", 3)).toBe("2027-01-04");
    expect(expectedFromLeadTime("2026-12-19", 1)).toBe("2026-12-22"); // a Saturday order counts from Monday
    expect(expectedFromLeadTime("2026-10-28", 0)).toBe("2026-10-28");
    expect(expectedFromLeadTime("2026-10-28", null)).toBe("");
    const form = src("app/(app)/purchase-orders/new-po-form.tsx");
    expect(form).toMatch(/expectedFromLeadTime\(today, vendors\.find/);
  });

  it("a draft shows its Email link, or the note to add an address, from the page's draftEmail", () => {
    const linked = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...draftPoCanSource, email: { label: "Email Can Co", href: "mailto:orders@can.example?subject=PO" } } }));
    expect(linked).toMatch(/<a href="mailto:orders@can\.example\?subject=PO"[^>]*>Email Can Co<\/a>/);
    const noted = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...draftPoCanSource, email: { note: "Add an email address on the vendor to email this order." } } }));
    expect(noted).toContain("Add an email address on the vendor to email this order.");
    expect(noted).not.toContain("mailto:");
    expect(src("app/(app)/purchase-orders/[id]/page.tsx")).toContain("email: draftEmail(po)");
  });

  it("a long vendor name shortens inside its field and wraps on the Email button, so a phone never slides sideways (#2819)", () => {
    const form = htmlOf(createElement(NewPoView, { controls: draftControls(), model: newPoDraft }));
    expect(form).toMatch(/<div data-slot="field-group" class="[^"]*\bgrid-cols-1 [^"]*md:grid-cols-\[minmax\(0,2fr\)_minmax\(0,1fr\)\]/);
    // Received into and Bin sit in the same kind of grid, and a location's name can be as long.
    const receive = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }));
    expect(receive).toMatch(/<div class="grid grid-cols-1 [^"]*sm:grid-cols-2">(?:(?!<div class="grid).)*Received into/);
    const email = { label: "Email Northern Hop and Grain Cooperative of the Upper Valley", href: "mailto:orders@hops.example" };
    const draft = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...draftPoCanSource, email } }));
    const button = draft.match(/<a [^>]*href="mailto:orders@hops\.example"[^>]*>/)?.[0];
    expect(button).toMatch(/class="[^"]*\bmax-w-full\b/);
    expect(button).toContain("whitespace-normal");
    expect(button).not.toContain("whitespace-nowrap");
  });

  it("a sent order keeps its Email link by the status, above the receipt it is waiting for", () => {
    const sent = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, status: "Marked sent", email: { label: "Email Can Co", href: "mailto:orders@can.example?subject=PO" } } }));
    expect(sent.match(/>Email Can Co<\/a>/g)).toHaveLength(1);
    expect(sent.indexOf(">Marked sent<")).toBeLessThan(sent.indexOf(">Email Can Co</a>"));
    expect(sent.indexOf(">Email Can Co</a>")).toBeLessThan(sent.indexOf("Received into"));
    expect(sent).not.toContain("How it went out");
  });

  it("#1584 a draft puts Mark sent before Cancel, which folds behind a disclosure", () => {
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: draftPoCanSource }));
    expect(html.indexOf(">Mark sent<")).toBeGreaterThan(-1);
    expect(html.indexOf(">Mark sent<")).toBeLessThan(html.indexOf("Closure reason"));
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Cancel purchase order<\/summary>/);
    expect(html).not.toMatch(/<details[^>]*open/);
    // Close short folds the same way after the receive verb.
    const short = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...receivePoSent, state: "partially_received", closure: "short" } }));
    expect(short.indexOf(">Receive purchase order<")).toBeLessThan(short.indexOf("Closure reason"));
    expect(short).toMatch(/<summary[^>]*>Close remaining quantity<\/summary>/);
  });

  it("#1584 a draft links to its edit form and sent orders do not offer editing", () => {
    expect(htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...draftPoCanSource, editHref: "/purchase-orders/draft/edit" } }))).toMatch(/<a[^>]*href="\/purchase-orders\/draft\/edit"[^>]*>Edit draft<\/a>/);
    expect(htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }))).not.toContain("Edit draft");
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(), model: editPoCanSource }));
    expect(html).toContain(">Edit PO-0143<");
    expect(html).toContain("Save draft");
    const page = src("app/(app)/purchase-orders/[id]/edit/page.tsx");
    expect(page.indexOf('requirePagePermission(ctx, "update_purchase_order"')).toBeLessThan(page.indexOf('runPageQuery("get_purchase_order"'));
    expect(page).toContain("<NewPoForm");
    expect(src("app/(app)/purchase-orders/new-po-form.tsx")).toMatch(/"update_purchase_order"/);
    expect(src("app/(app)/purchase-orders/[id]/page.tsx")).toMatch(/editHref: `\/purchase-orders\/\$\{po\.id\}\/edit`/);
  });

});

it("posted receipt uses counted quantities, captured lot references and current balances", () => {
  const snapshot = {
    id: "po-id", po_no: 42, status: "partially_received",
    lines: [{ id: "line-id", qty_open: 1, material: { name: "Actual material", purchase_uom: "box", purchase_uom_factor: 10, base_uom: "kg" } }],
    receipts: [{ id: "receipt-id", received_on: "2026-09-12", locations: { name: "Warehouse" }, bins: { name: "Dry" },
      receipt_lines: [{ po_line_id: "line-id", qty_counted: 3, variance: -1, lot_id: "actual-lot-id", material_name: "Actual material", purchase_uom: "box", purchase_uom_factor: 10, base_uom: "kg" }] }],
  };
  const model = toPostedReceiptViewProps(snapshot, "receipt-id")!;
  expect(model.title).toContain("PO-0042");
  expect(htmlOf(createElement(ReceiptView, { model }))).toContain("Warehouse / Dry");
  expect(model.title).toContain("Sep 12, 2026");
  expect(model.status).toBe("partially received");
  expect(model.stillOwed).toBe("1 box Actual material");
  expect(model.tape[0][0]).toBe("+30 kg Actual material · receipt");
  expect(model.tape[0][1]).toContain("short 1 box");
  expect(model.tape[0][1]).toContain("actual-lot-id");
  expect(model.backHref).toBeUndefined();
  expect(model.backTo).toBe("PO-0042");
  expect(toPostedReceiptViewProps(snapshot, "wrong-receipt")).toBeUndefined();
  expect(toPostedReceiptViewProps({ ...snapshot, lines: [{ ...snapshot.lines[0], qty_open: 0 }] }, "receipt-id")!.stillOwed).toBe("Nothing owed");
});

it("allows long posted-receipt lot details to wrap instead of squeezing out the material name", () => {
  const details = "Lot YCH-24117 · best by Jun 30, 2027 · as expected";
  const markup = htmlOf(createElement(ReceiptView, {
    model: { ...receiptPoPartial, tape: [["+10 lb Citra hops · receipt", details]] },
  }));
  expect(markup).toContain("+10 lb Citra hops · receipt");
  expect(markup).toContain(details);
  const valueSpan = markup.match(/<span([^>]*)>Lot YCH-24117 · best by Jun 30, 2027 · as expected<\/span>/);
  expect(valueSpan).not.toBeNull();
  expect(valueSpan![1]).not.toMatch(/whitespace-nowrap|shrink-0/);
});

it("posted receipt prices the frozen purchase count, names an ordered-price change and excludes missing costs", () => {
  const receiptLine = { po_line_id: "hops", qty_counted: 2, variance: 0, material_name: "Hops", purchase_uom: "box", base_uom: "lb", purchase_uom_factor: 10 };
  const snapshot = {
    id: "po", po_no: 7, status: "received",
    lines: [{ id: "hops", qty_open: 0, unit_cost_cents: 1450, material: { name: "Renamed hops", purchase_uom: "box", purchase_uom_factor: 10, base_uom: "lb" } }],
    receipts: [{ id: "receipt", received_on: "2026-12-29", receipt_lines: [
      { ...receiptLine, purchase_unit_cost_cents: 1525 },
      { ...receiptLine, po_line_id: "free", purchase_unit_cost_cents: 0 },
      { ...receiptLine, po_line_id: "unpriced", purchase_unit_cost_cents: null },
      { ...receiptLine, po_line_id: "labels", qty_counted: 3120, purchase_uom: "each", purchase_unit_cost_cents: 8.25 },
    ] }],
  };
  const model = toPostedReceiptViewProps(snapshot, "receipt")!;
  expect(model.tape[0][1]).toContain("$15.25/box · line total $30.50 · ordered at $14.50/box");
  expect(model.tape[1][1]).toContain("$0.00/box · line total $0.00");
  expect(model.tape[2][1]).not.toContain("$");
  expect(model.tape[3][1]).toContain("$0.0825/each · line total $257.40");
  expect(model.total).toBe("$287.90 · excludes 1 line with no unit cost");
  const html = htmlOf(createElement(ReceiptView, { model }));
  expect(html).toContain("Receipt total");
  expect(html).toContain("$287.90");
  const unknown = toPostedReceiptViewProps({ ...snapshot, receipts: [{ ...snapshot.receipts[0], receipt_lines: [snapshot.receipts[0].receipt_lines[2]] }] }, "receipt")!;
  expect(unknown.total).toBe("Not known: 1 line has no unit cost");
  const rounding = toPostedReceiptViewProps({
    ...snapshot, receipts: [{ ...snapshot.receipts[0], receipt_lines: [
      { ...receiptLine, qty_counted: 1.15, purchase_unit_cost_cents: 50 },
      { ...receiptLine, qty_counted: 0, purchase_unit_cost_cents: 1525 },
    ] }],
  }, "receipt")!;
  expect(rounding.total).toBe("$0.58");
  expect(rounding.tape[1][1]).toContain("line total $0.00");
});
it("posted receipt converts sacks to pounds exactly, without float error", () => {
  const sack = { material_name: "Pale malt", purchase_uom: "sack", base_uom: "lb", variance: 0 };
  const snapshot = {
    id: "po-id", po_no: 7, status: "received", lines: [],
    receipts: [{ id: "receipt-id", received_on: "2026-09-12", receipt_lines: [
      { ...sack, po_line_id: "a", qty_counted: 2, purchase_uom_factor: 55 },
      { ...sack, po_line_id: "b", qty_counted: 4.4, purchase_uom_factor: 50 },
    ] }],
  };
  const tape = toPostedReceiptViewProps(snapshot, "receipt-id")!.tape;
  expect(tape[0][0]).toBe("+110 lb Pale malt · receipt");
  expect(tape[1][0]).toBe("+220 lb Pale malt · receipt");
});

describe("receipt Bill presentation", () => {
  const receipt: ReceiptSnapshot = { id: "latest", received_on: "2026-09-20", receipt_lines: [], corrects_receipt_id: "original" };
  const admin = { canPost: true, connected: true, mappingsReady: true, mappingHref: "/settings/accounting/mappings" };

  it("offers first posting only to an admin with current mappings on the effective receipt", () => {
    expect(receiptBillPresentation(receipt, admin).action).toBe("post");
    expect(receiptBillPresentation(receipt, { ...admin, canPost: false }).action).toBeUndefined();
    expect(receiptBillPresentation(receipt, { ...admin, connected: false }).connectionRequired).toBe(true);
    expect(receiptBillPresentation(receipt, { ...admin, connected: false }).action).toBeUndefined();
    expect(receiptBillPresentation(receipt, { ...admin, mappingsReady: false }).mappingHref).toBe(admin.mappingHref);
    expect(receiptBillPresentation(receipt, { ...admin, mappingsReady: false }).action).toBeUndefined();
    expect(receiptBillPresentation({ ...receipt, corrected_by_receipt_id: "newer" }, admin).action).toBeUndefined();
  });

  it("reconciles unknown Bills by the frozen canonical receipt even after corrections or mapping changes", () => {
    const bill = receiptBillPresentation({ ...receipt, qbo_bill_status: "pending", qbo_bill_receipt_id: "original", qbo_bill_request_id: "provider-request" }, { ...admin, mappingsReady: false });
    expect(bill).toMatchObject({ status: "pending", receiptId: "original", requestId: "provider-request", action: "retry" });
    expect(bill.mappingHref).toBeUndefined();
    const html = htmlOf(createElement(ReceiptView, { model: { ...receiptPoPartial, bill }, onPostBill: async () => true }));
    expect(html).toContain("Posting result unknown");
    // The receipt's own note is drawn only when there is one.
    const notes = (info: string) => htmlOf(createElement(ReceiptView, { model: { ...receiptPoPartial, info } })).match(/role="note"/g)?.length ?? 0;
    expect(notes("Quantities were corrected.")).toBe(notes("") + 1);
    expect(html).toContain("Retry exact Bill");
    expect(html).toContain("sends the same Bill only if it is missing");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it("says before posting how a Bill is worked out, and that it is paid and corrected in QuickBooks", () => {
    const bill = receiptBillPresentation(receipt, admin);
    expect(bill.action).toBe("post");
    const note = vi.spyOn(E, "note");
    htmlOf(createElement(ReceiptView, { model: { ...receiptPoPartial, bill }, onPostBill: async () => true }));
    expect(note.mock.calls.flat()).toContain("Creates one Bill for this receipt, at each line's unit cost × counted quantity. Pay it and make later corrections in QuickBooks.");
    note.mockRestore();
  });

  it("makes a rejected Bill an explicit corrected attempt against the latest receipt, not an unknown retry", () => {
    const rejected = { ...receipt, qbo_bill_status: "push_failed" as const, qbo_bill_receipt_id: "original", qbo_bill_request_id: "rejected-request", qbo_bill_error: "Account rejected" };
    const bill = receiptBillPresentation(rejected, admin);
    expect(bill).toMatchObject({ status: "push_failed", receiptId: "latest", action: "corrected", mappingHref: admin.mappingHref });
    expect(receiptBillPresentation({ ...rejected, corrected_by_receipt_id: "newer" }, admin).action).toBeUndefined();
    const html = htmlOf(createElement(ReceiptView, { model: { ...receiptPoPartial, bill }, onPostBill: async () => true }));
    expect(html).toContain("Rejected by QuickBooks");
    expect(html).toContain("Post corrected Bill");
    expect(html).toContain('href="/settings/accounting/mappings"');
    expect(html).toContain("Account rejected");
  });

  it("recovers the exact corrected command after refreshed server state becomes pending", () => {
    const values: Record<string, string> = {};
    const storage = { getItem: (key: string) => values[key] ?? null, setItem: (key: string, value: string) => { values[key] = value; }, removeItem: (key: string) => { delete values[key]; } };
    const context = { actorId: "operator", breweryId: "brewery" };
    const target = "receipt-bill:latest";
    const corrected = receiptBillRequest({ receiptId: "latest", status: "push_failed", action: "corrected" });
    const original = beginRecovery(storage, context, "/purchase-orders/po", "post_receipt_bill", corrected.input, { target });
    const retry = receiptBillRequest({ receiptId: "latest", status: "pending", action: "retry" }, original.attempt);
    expect(retry).toEqual({ input: { receiptId: "latest", newAttemptReason: "corrected" }, requestId: original.attempt.requestId, discardRequestId: undefined });
    expect(beginRecovery(storage, context, "/purchase-orders/po", "post_receipt_bill", retry.input, { target, requestId: retry.requestId }))
      .toEqual({ attempt: original.attempt, resumed: true });
  });

  it("retires a lost rejection response only when the operator confirms a corrected attempt", () => {
    const values: Record<string, string> = {};
    const storage = { getItem: (key: string) => values[key] ?? null, setItem: (key: string, value: string) => { values[key] = value; }, removeItem: (key: string) => { delete values[key]; } };
    const context = { actorId: "operator", breweryId: "brewery" };
    const target = "receipt-bill:latest";
    const previous = beginRecovery(storage, context, "/purchase-orders/po", "post_receipt_bill", { receiptId: "latest" }, { target });
    const corrected = receiptBillRequest({ receiptId: "latest", status: "push_failed", action: "corrected" }, previous.attempt);
    expect(corrected.discardRequestId).toBe(previous.attempt.requestId);
    expect(discardRecovery(storage, context, corrected.discardRequestId!)).toBe(true);
    const next = beginRecovery(storage, context, "/purchase-orders/po", "post_receipt_bill", corrected.input, { target });
    expect(next.resumed).toBe(false);
    expect(next.attempt.requestId).not.toBe(previous.attempt.requestId);
    expect(next.attempt.input).toEqual({ receiptId: "latest", newAttemptReason: "corrected" });
  });

  it("keeps a posted correction chain immutable in MGR and states QuickBooks-only payments", () => {
    const bill = receiptBillPresentation({ ...receipt, qbo_bill_status: "pushed", qbo_bill_id: "731", qbo_bill_receipt_id: "original" }, admin);
    expect(bill.action).toBeUndefined();
    expect(bill.receiptId).toBe("original");
    const view = createElement(ReceiptView, { model: { ...receiptPoPartial, bill } });
    const html = htmlOf(view);
    expect(html).toContain("Bill posted, adjust in QuickBooks");
    expect(helpTexts(view)["QuickBooks Bill"]).toBe("Pay the Bill in QuickBooks. MGR does not record or sync Bill payments.");
    expect(html).not.toContain("Post Bill to QuickBooks");
    expect(html).toContain("Correct receipt");
  });
});

describe("Materials", () => {
  it("cycle count keeps the confirmation separate from the editable count", () => {
    const html = htmlOf(createElement(CycleCountView, { model: cycleCountCans, footer: null }));
    expect(html).toContain("Cans · 16 oz");
    expect(html).not.toContain("Record count");
    expect(htmlOf(createElement(CycleCountFooter))).toContain("Record count");
  });

  // #1165: the definitions list was the same rows with Edit for Count, so each row now offers both.
  it("each Materials on hand row offers Edit beside Count, and no definitions list remains", () => {
    const html = htmlOf(createElement(MaterialsOnHandView, { model: toMaterialsOnHandViewProps(materialsOnHandList) }));
    // RecordTable draws each record twice: the desk table and the phone list.
    expect(html.match(/>Edit</g)).toHaveLength(materialsOnHandList.rows!.length * 2);
    expect(html.match(/>Edit<[\s\S]*?>Count</g)).toHaveLength(materialsOnHandList.rows!.length * 2);
    expect(html).not.toContain("Material definitions");
    expect(src("app/(app)/materials/page.tsx")).not.toMatch(/definitions/);
  });

  // #1516 item 8: the shared RecordTable, its facts split into columns.
  it("draws materials through RecordTable: type, on hand, lot tracking and status", () => {
    const model = toMaterialsOnHandViewProps({ rows: [
      { key: "citra", name: "Citra", category: "hop", unit: "lb", onHand: 1262.5, lotTracked: true, active: true },
      { key: "salt", name: "Gypsum", category: "chemical", unit: "g", onHand: 0, lotTracked: false, active: false },
      { key: "kief", name: "Liquid lupulin", category: "hop", unit: "each", packName: "bottle", onHand: 5, lotTracked: false, active: true },
    ] });
    expect(model.rows).toEqual([
      { key: "citra", name: "Citra", type: "Hop", onHand: "1,262.5 lb", onHandSort: "lb 1262.5000", lots: "Yes", status: "Active" },
      { key: "salt", name: "Gypsum", type: "Chemical", onHand: "0 g", onHandSort: "g 0.0000", lots: null, status: "Inactive" },
      // Counted one by one and sold by a word: the word is the unit, as Count reads it.
      { key: "kief", name: "Liquid lupulin", type: "Hop", onHand: "5 bottles", onHandSort: "bottles 5.0000", lots: null, status: "Active" },
    ]);
    const html = htmlOf(createElement(MaterialsOnHandView, { model }));
    expect(html).toContain("<table");
    for (const header of ["Material", "Type", "On hand", "Lot-tracked", "Status"]) expect(html).toContain(`>${header}<`);
    expect(html).toContain(">1,262.5 lb<");
    // No material page exists, so the name is plain text.
    expect(html).not.toMatch(/<a[^>]*>Citra</);
  });

  it("the live page slots MaterialForm and CountForm into each row", () => {
    const edit = vi.fn(() => "live edit");
    const count = vi.fn(() => "live count");
    const model = toMaterialsOnHandViewProps(materialsOnHandList);
    const html = htmlOf(createElement(MaterialsOnHandView, { model, rowEdit: edit, rowCount: count }));
    expect(edit).toHaveBeenCalledTimes(model.rows.length);
    expect(count).toHaveBeenCalledTimes(model.rows.length);
    expect(html).not.toMatch(/>Edit<|>Count</);
    expect(src("app/(app)/materials/page.tsx")).toMatch(/rowEdit=\{[\s\S]*<MaterialForm material=/);
    expect(src("app/(app)/materials/page.tsx")).toMatch(/rowCount=\{[\s\S]*<CountForm\b/);
  });

  it("count keeps real bin identities, decimal input, explicit preview and nullable footer", () => {
    const pick = vi.spyOn(E, "pick");
    const html = htmlOf(createElement(CycleCountView, {
      model: { lines: [{ key: "m", material: "Actual material", qty: "0.5", units: ["kg"], unitIndex: 0, preview: "system 2 · variance −1.5" }], locationId: "loc-id", binId: "bin-id", locations: [{ id: "loc-id", name: "Actual location" }], bins: [{ id: "bin-id", name: "Actual bin" }] },
      submitting: true, messages: "Count failed", footer: null,
    }));
    expect(pick).toHaveBeenCalledWith("Bin", "bin-id", expect.arrayContaining([{ value: "bin-id", label: "Actual bin" }]), expect.anything());
    pick.mockRestore();
    expect(html).toContain('value="0.5"');
    expect(html).toContain('step="any"');
    expect(html).toContain("Count failed");
    expect(html).toContain("Preview count");
    expect(html).toContain("disabled");
    expect(html).not.toContain("Record count");
    expect(html).toMatch(/<input[^>]*aria-label="Actual material"/);
    expect(html).toContain("kg");
    // The material name is read-only, not a navigation link.
    expect(html).not.toMatch(/<a[^>]*>Actual material</);
    // Preview count is filled, never an outlined button.
    expect(html).toMatch(/data-variant="secondary"[^>]*>(<[^>]*>)*Preview count/);
    expect(html).not.toContain('data-variant="outline"');
    expect(html).not.toContain("L-0774");
  });

  it("material editing offers Save material and Default vendor", () => {
    const html = htmlOf(createElement(MaterialView, { model: materialCitra }));
    expect(html).toMatch(/>Save material</);
    expect(html).toMatch(/Default vendor/);
  });

  // docs/plans/jev-suggestions.md Task 8: a suggested kind shows on the empty Kind pick; Tab accepts it.
  it("shows a suggested kind while the Kind pick is empty", () => {
    const html = htmlOf(createElement(MaterialView, { model: { ...materialCitra, name: "Citra T-90", kind: "", kindSuggestion: "hop" } }));
    expect(html).toContain('id="material-kind-suggestion"');
    expect(html).toContain("Suggested: Hop. Press Tab or choose it in the list to accept.");
  });

  it("MaterialView shows no suggestion without one, or once a kind is picked", () => {
    for (const model of [{ ...materialCitra, kind: "" }, { ...materialCitra, kind: "malt", kindSuggestion: "hop" }]) {
      const html = htmlOf(createElement(MaterialView, { model }));
      expect(html).toContain('id="material-kind"');
      expect(html).not.toContain("Suggested:");
    }
  });

  it("MaterialView passes the name blur to the Material name field", () => {
    const edit = vi.spyOn(E, "edit");
    const nameBlur = vi.fn();
    htmlOf(createElement(MaterialView, { model: materialCitra, controls: { nameBlur } }));
    expect(edit).toHaveBeenCalledWith("Material name", materialCitra.name, "text", undefined, expect.objectContaining({ onBlur: nameBlur }));
    edit.mockRestore();
  });

  it("the live material form asks for a kind only on Add material, after the name is left, while Kind is empty", () => {
    const form = src("app/(app)/materials/material-form.tsx");
    expect(form).toMatch(/kindOptions: MATERIAL_CATEGORIES/);
    expect(form).not.toMatch(/const KINDS\b/);
    expect(form).toMatch(/useCommandQuery<\{ category: string \| null \}>\(\s*"suggest_material_category", \{ name: askedName \},\s*!material && askedName !== "" && category === "",?\s*\)/);
    expect(form).toMatch(/nameBlur: \(\) => \{ similar\.check\(name\); if \(!material\) setAskedName\(name\.trim\(\)\); \}/);
    expect(form).toMatch(/kindSuggestion: category === "" \? suggestion\.data\?\.category \?\? undefined : undefined/);
    expect(form).toMatch(/setAskedName\(""\)/);
  });

  // #1112: each unit field says what it holds, and the help is a brewer's example, not schema talk.
  it("MaterialView names each unit field and explains them in plain words", () => {
    const pick = vi.spyOn(E, "pick");
    const edit = vi.spyOn(E, "edit");
    const help = vi.spyOn(E, "help");
    const html = htmlOf(createElement(MaterialView, { model: materialCitra }));
    expect(pick).toHaveBeenCalledWith("Base unit", "lb", expect.anything(), expect.anything());
    expect(pick).toHaveBeenCalledWith("Purchase unit", "each", expect.anything(), expect.anything());
    expect(edit).toHaveBeenCalledWith("Base units per purchase unit", "44", "number", undefined, expect.anything());
    expect(help).toHaveBeenCalledWith(expect.stringContaining("For hops in 44 lb boxes: base unit lb, purchase unit each, 44 base units per purchase unit, sold by Box."), "About Base unit");
    expect(help.mock.calls.join(" ")).not.toMatch(/schema/i);
    pick.mockRestore();
    edit.mockRestore();
    help.mockRestore();
    expect(html).not.toMatch(/schema/i);
  });

  it("offers a Kind placeholder and readable options without changing stored values", () => {
    const pick = vi.spyOn(E, "pick");
    try {
      const units = ["lb", "kg", "oz", "g", "each", "l", "gal", "ml"];
      const html = htmlOf(createElement(MaterialView, {
        model: { ...materialCitra, kind: "", kindOptions: ["malt", "hop", "yeast", "adjunct", "chemical", "packaging", "other"], unitOptions: units, purchaseUnitOptions: units },
      }));
      expect(html).toContain("Select kind");
      expect(pick).toHaveBeenCalledWith("Kind", "", [
        { value: "malt", label: "Malt" }, { value: "hop", label: "Hop" },
        { value: "yeast", label: "Yeast" }, { value: "adjunct", label: "Adjunct" },
        { value: "chemical", label: "Chemical" }, { value: "packaging", label: "Packaging" },
        { value: "other", label: "Other" },
      ], expect.objectContaining({ placeholder: "Select kind" }));
      const options = [
        { value: "lb", label: "Pounds (lb)" }, { value: "kg", label: "Kilograms (kg)" },
        { value: "oz", label: "Ounces (oz)" }, { value: "g", label: "Grams (g)" },
        { value: "each", label: "Each" }, { value: "l", label: "Liters (L)" },
        { value: "gal", label: "Gallons (gal)" }, { value: "ml", label: "Milliliters (mL)" },
      ];
      expect(pick).toHaveBeenCalledWith("Base unit", "lb", options, expect.anything());
      expect(pick).toHaveBeenCalledWith("Purchase unit", "each", options, expect.anything());
    } finally {
      pick.mockRestore();
    }
  });

  it("#1516 offers a Type pick with All types first and links each choice", () => {
    const [type] = toMaterialsScopes({ category: "hop", href: patch => `/materials?category=${patch.category}` });
    expect(type).toMatchObject({ label: "Type", value: "hop" });
    expect(type!.options.slice(0, 3)).toEqual([
      { value: "", label: "All types", href: "/materials?category=" },
      { value: "malt", label: "Malt", href: "/materials?category=malt" },
      { value: "hop", label: "Hop", href: "/materials?category=hop" },
    ]);
  });

  it("links an unfiltered empty list to Purchase orders, except when denied", () => {
    const model = toMaterialsOnHandViewProps({ rows: [], purchaseOrdersHref: "/purchase-orders" });
    const html = htmlOf(createElement(MaterialsOnHandView, { model }));
    expect(html).toMatch(/href="\/purchase-orders"[^>]*>Purchase orders</);
    const filtered = htmlOf(createElement(MaterialsOnHandView, { model: toMaterialsOnHandViewProps({ rows: [], filtered: true, purchaseOrdersHref: "/purchase-orders" }) }));
    expect(filtered).not.toContain("Purchase orders");
    const populated = htmlOf(createElement(MaterialsOnHandView, { model: toMaterialsOnHandViewProps(materialsOnHandList) }));
    expect(populated).not.toContain("Purchase orders");
    const denied = htmlOf(createElement(MaterialsOnHandView, { model: toMaterialsOnHandViewProps({ rows: [], purchaseOrdersHref: null }) }));
    expect(denied).not.toContain("Purchase orders");
  });

  // #430: the potential recipe predictions read, asked only where it applies.
  it("MaterialView asks for extract potential on malt and adjunct only", () => {
    const of = (kind: string) => htmlOf(createElement(MaterialView, { model: { ...materialCitra, kind, extractPotential: "1.037" } }));
    expect(of("Malt")).toMatch(/Extract potential/);
    expect(of("adjunct")).toMatch(/Extract potential/);
    expect(of("Hop")).not.toMatch(/Extract potential/);
  });

  it("MaterialView asks for alpha acid on hops only, at the saved value", () => {
    const of = (kind: string) => htmlOf(createElement(MaterialView, { model: { ...materialCitra, kind, alphaAcid: "12.5" } }));
    expect(of("Hop")).toMatch(/Alpha acid % · optional/);
    expect(of("hop")).toContain('value="12.5"');
    expect(of("malt")).not.toMatch(/Alpha acid/);
    expect(of("yeast")).not.toMatch(/Alpha acid/);
  });

  describe("Sold by, the word one purchase unit is sold by", () => {
    const words = ["Bag", "Sack", "Box", "Bottle", "Pitch", "Pail", "Drum", "Tote"].map((label) => ({ value: label.toLowerCase(), label }));
    const picked = (model: Partial<typeof materialCitra>) => {
      const pick = vi.spyOn(E, "pick");
      try {
        const html = htmlOf(createElement(MaterialView, { model: { ...materialCitra, ...model } }));
        return { html, call: pick.mock.calls.find(([label]) => label === "Sold by")! };
      } finally { pick.mockRestore(); }
    };

    it("sits beside Base units per purchase unit and offers the fixed words, with None until one is saved", () => {
      const { html, call } = picked({ soldBy: "", soldBySaved: false });
      expect(call[1]).toBe(NONE);
      expect(call[2]).toEqual([{ value: NONE, label: "None" }, ...words]);
      // One row: the pack size, then the word for it.
      const row = html.slice(html.indexOf("Base units per purchase unit"), html.indexOf("Price per purchase unit"));
      expect(row).toMatch(/<label[^>]*>Sold by<\/label>/);
      expect(html).not.toContain("can be changed but not cleared");
      expect(html).not.toContain("23 bags");
      // The warning comes before the first save of a word, not after it: once picked, it cannot go back to None.
      expect(picked({ soldBy: "bag", soldBySaved: false }).html).toContain("Once saved, this word can be changed but not cleared.");
    });

    it("offers no None once a word is saved, because a saved word cannot be cleared, and says so", () => {
      const { html, call } = picked({ soldBy: "box", soldBySaved: true });
      expect(call[1]).toBe("box");
      expect(call[2]).toEqual(words);
      expect(html).toContain("Once saved, this word can be changed but not cleared.");
    });

    it("the live material form sends the picked word, none when nothing is picked, seeded from the saved row", () => {
      const form = src("app/(app)/materials/material-form.tsx");
      expect(form).toMatch(/useState<string>\(material\?\.pack_name \?\? ""\)/);
      expect(form).toMatch(/packName: packName \|\| undefined/);
      expect(form).toMatch(/soldBy: packName, soldBySaved: Boolean\(material\?\.pack_name\)/);
      expect(form).toMatch(/soldBy: setPackName/);
    });
  });

  it("the live material form sends alpha acid only where the field shows, seeded from the saved row", () => {
    const form = src("app/(app)/materials/material-form.tsx");
    expect(form).toMatch(/alphaAcid: ALPHA_KINDS\.has\(category\) && Number\(alpha\) > 0 \? Number\(alpha\) : undefined/);
    expect(form).toMatch(/material\?\.alpha_acid != null \? String\(material\.alpha_acid\) : ""/);
    expect(form).toMatch(/alphaAcid: alpha/);
    expect(form).toMatch(/alphaAcid: setAlpha/);
  });

  it("the live material form mounts the shared controlled body", () => {
    const form = src("app/(app)/materials/material-form.tsx");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/material"/);
    expect(form).toMatch(/<MaterialView\b/);
    expect(form).toMatch(/controls=\{\{/);
    expect(form).not.toMatch(/<Label\b|<Input\b|<Select\b|<Switch\b/);
  });

  it("the live materials page mounts MaterialsOnHandView and slots CountForm", () => {
    const page = src("app/(app)/materials/page.tsx");
    expect(page).toMatch(/<MaterialsOnHandView\b/);
    expect(page).toMatch(/<CountForm\b/);
    expect(page).toMatch(/<MaterialForm\b/);
    expect(page).not.toMatch(/CycleCountView/);
  });
});

describe("Vendors", () => {
  // #1516 item 8: the shared RecordTable, with Edit kept on each row (#1586 assumption A).
  it("draws vendors through RecordTable with Edit on each row", () => {
    const html = htmlOf(createElement(VendorsView, { model: toVendorsViewProps(vendorsList) }));
    expect(html).toContain("<table");
    for (const header of ["Vendor", "Status", "Planning lead time", "Observed lead time", "Contracts"]) expect(html).toContain(`>${header}<`);
    expect(html.match(/>Edit</g)).toHaveLength(vendorsList.rows!.length * 2);
    expect(html).toContain(">7 business days<");
  });

  // #1586: a vendor's name opens its page.
  it("vendor names link to their detail pages and keep Edit available", () => {
    const live = htmlOf(createElement(VendorsView, { model: toVendorsViewProps(vendorsList), linkRows: true }));
    for (const row of vendorsList.rows!) expect(live).toContain(`href="/vendors/${row.key}"`);
    expect(live.match(/>Edit</g)).toHaveLength(vendorsList.rows!.length * 2);
  });

  // #1586: one vendor's page, drawn once for the inventory and the live route.
  it("vendor detail shows contracts, open orders and default materials", () => {
    const html = htmlOf(createElement(VendorDetailView, { model: toVendorDetailViewProps(vendorDetail) }));
    for (const heading of ["Contracts", "Open purchase orders", "Default materials"]) expect(html).toContain(`>${heading}</h2>`);
    expect(html).toMatch(/committed · .* received · .* on order · .* available/);
    expect(html).toContain(">PO-");
    expect(html).toMatch(/>Edit</);
  });

  it("Vendor detail leaves out the open purchase orders section when orders are not read", () => {
    const html = htmlOf(createElement(VendorDetailView, { model: toVendorDetailViewProps({ ...vendorDetail, purchaseOrders: null }) }));
    expect(html).not.toContain("Open purchase orders");
    expect(html).toContain(">Default materials</h2>");
  });

  it("vendor editing explains lead time and offers contact fields", () => {
    const html = htmlOf(createElement(VendorView, { model: vendorEdit }));
    expect(html).toMatch(/>Save vendor</);
    expect(html).toMatch(/Phone/);
    expect(helpTexts(createElement(VendorView, { model: vendorEdit }))["Lead time (business days)"]).toBe("Planning's buy-by date is the needed-by date less this many business days (Monday to Friday).");
  });

  it("the live vendor form mounts the shared controlled body", () => {
    const form = src("app/(app)/vendors/vendor-form.tsx");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/vendor"/);
    expect(form).toMatch(/<VendorView\b/);
    expect(form).toMatch(/controls=\{\{/);
    expect(form).not.toMatch(/<Label\b|<Input\b|<Select\b/);
  });

  it("contracts show commitments and available amounts", () => {
    const html = htmlOf(createElement(ContractsView, { model: toContractsViewProps(contractsList) }));
    expect(html).toContain("400 committed");
    expect(html).toContain("38 lb available");
  });

  // #1586: the Vendors list and the vendor page build a contract row once.
  it("contractRowView names the vendor only when given one, and only then offers Edit", () => {
    const c = { id: "c", contract_no: "CITRA-2026", material_name: "Citra", purchase_uom: "lb", unit_cost_cents: 1450, ends_on: "2026-12-31", qty_committed: 1000, qty_received: 262.5, qty_on_order: 100, qty_available: 637.5 };
    expect(contractRowView(c, "Fictional Hop Supply")).toEqual({
      key: "c", title: "Fictional Hop Supply · Citra · CITRA-2026", detail: "1,000 lb committed · 262.5 lb received · 100 lb on order · 637.5 lb available · $14.50/lb · ends Dec 31, 2026", verb: "Edit", warning: false,
    });
    expect(contractRowView({ ...c, contract_no: null, unit_cost_cents: null, ends_on: null })).toEqual({
      key: "c", title: "Citra", detail: "1,000 lb committed · 262.5 lb received · 100 lb on order · 637.5 lb available", verb: undefined, warning: false,
    });
    expect(contractRowView({ ...c, contract_no: null, material_name: null, qty_available: 0 }, "Fictional Hop Supply")).toMatchObject({ title: "Fictional Hop Supply · contract", warning: true });
  });

  it("names contract balances and unit price by the purchase pack word", () => {
    const row = contractRowView({ id: "boxes", material_name: "Citra", contract_no: "HOP-10", purchase_uom: "each", pack_name: "box", unit_cost_cents: 63800, qty_committed: 10, qty_received: 2, qty_on_order: 3, qty_available: 5 });
    expect(row.detail).toBe("10 boxes committed · 2 boxes received · 3 boxes on order · 5 boxes available · $638.00/box");
  });

  it("ContractsView draws no Edit for a row without a verb", () => {
    const model = toContractsViewProps({ rows: [{ key: "c", title: "Citra", detail: "1 committed" }] });
    const html = htmlOf(createElement(ContractsView, { model, header: E.group("Contracts") }));
    expect(html).toContain("Citra");
    expect(html).not.toContain("<button");
  });

  it("names the selected contract material's purchase unit", () => {
    const html = htmlOf(createElement(ContractView, { model: { ...contractEdit, purchaseUom: "lb" } }));
    expect(html).toContain("In lb.");
    expect(html).not.toContain("In purchase units.");
  });

  it("contract editing offers Save and Delete, while creation omits Delete", () => {
    const onDelete = vi.fn(async () => true);
    const remove = createElement(ConfirmDeleteControl, { title: "Delete contract", name: "Delete this contract?", warning: "This is permanent.", onDelete });
    const html = htmlOf(createElement(ContractView, { model: contractEdit, remove }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(html).toMatch(/>Save contract</);
    expect(html).toMatch(/Contract number/);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("Delete contract");
    const creating = htmlOf(createElement(ContractView, { model: contractEdit, remove: null }));
    expect(creating).not.toContain("Delete contract");
  });

  it("holds Save contract for missing, invalid, or exponent-notation values", () => {
    expect(contractSubmitReason({ vendorId: "", materialId: "", quantity: "", unitCost: "", starts: "", ends: "" })).toBeTruthy();
    expect(contractSubmitReason({ vendorId: "vendor", materialId: "material", quantity: "1", unitCost: "-1", starts: "", ends: "" })).toBeTruthy();
    expect(contractSubmitReason({ vendorId: "vendor", materialId: "material", quantity: "1e3", unitCost: "", starts: "", ends: "" })).toBeTruthy();
    expect(contractSubmitReason({ vendorId: "vendor", materialId: "material", quantity: "1.5", unitCost: "0", starts: "", ends: "" })).toBeNull();
  });

  it("waits to show contract errors in live controlled fields", () => {
    const negativeModel = { ...contractEdit, unitCost: "-1" };
    const controlled = htmlOf(createElement(ContractView, { model: negativeModel, controls: { quantity: () => {}, unitCost: () => {} } }));
    const controlledCost = /<input\b[^>]*id="[^"]+-cost"[^>]*>/.exec(controlled)?.[0];
    expect(controlledCost).toBeDefined();
    expect(controlledCost).not.toContain('aria-invalid="true"');
    const negativeCost = htmlOf(createElement(ContractView, { model: negativeModel }));
    const cost = /<input\b[^>]*id="[^"]+-cost"[^>]*>/.exec(negativeCost)?.[0];
    expect(cost).toContain('aria-invalid="true"');
    const errorId = /\bid="([^"]+-error)"/.exec(negativeCost)?.[1];
    expect(errorId).toBeDefined();
    const descriptions = /aria-describedby="([^"]+)"/.exec(cost!)?.[1].split(/\s+/);
    expect(descriptions).toContain(errorId);
    expect(negativeCost).toMatch(/<button[^>]*disabled[^>]*>Save contract<\/button>/);
    const exponentQuantity = htmlOf(createElement(ContractView, { model: { ...contractEdit, quantity: "1e3" } }));
    const quantity = /<input\b[^>]*id="[^"]+-quantity"[^>]*>/.exec(exponentQuantity)?.[0];
    expect(quantity).toContain('aria-invalid="true"');
    expect(exponentQuantity).toMatch(/<button[^>]*disabled[^>]*>Save contract<\/button>/);
  });

  it("the contract's inline field pairs render without a React key warning (E.inline owns the keys)", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    htmlOf(createElement(ContractView, { model: contractEdit }));
    const errors = error.mock.calls.flat().join(" ");
    error.mockRestore();

    expect(errors).not.toContain('unique "key" prop');
  });

  it("the live contract form mounts the shared controlled body", () => {
    const form = src("app/(app)/vendors/contract-form.tsx");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/contract"/);
    expect(form).toMatch(/<ContractView\b/);
    expect(form).toMatch(/controls=\{controls\}/);
    expect(form).not.toMatch(/<Label\b|<Input\b|<Select\b/);
  });

  it("the live vendors page mounts the shared vendor and contract views", () => {
    const page = src("app/(app)/vendors/page.tsx");
    expect(page).toMatch(/<VendorsView\b/);
    expect(page).toMatch(/<ContractsView\b/);
    expect(page).toMatch(/<VendorForm\b/);
    expect(page).toMatch(/<ContractForm\b/);
    // Edit is named with the row's own title, so two vendors' contracts for one material read apart.
    expect(page).toContain("<ContractForm contract={contract} rowTitle={row.title}");
  });
});

// #994: an empty search is not an empty list.
describe("Vendors and Materials on hand search", () => {
  it("say nothing matches, not nothing yet, when a search is on", () => {
    expect(toVendorsViewProps({ rows: [], filtered: true }).empty).toEqual({ title: "No vendors match" });
    expect(toVendorsViewProps({ rows: [] }).empty?.title).toBe("No vendors yet");
    expect(toMaterialsOnHandViewProps({ rows: [], filtered: true }).empty).toEqual({ title: "No materials match" });
    expect(toMaterialsOnHandViewProps({ rows: [] }).empty?.title).toBe("No materials yet");
    // A vendor search narrows Contracts too, so its empty footer is a no-match, not no contracts.
    expect(toContractsViewProps({ rows: [], filtered: true }).empty).toEqual({ title: "No contracts match" });
    expect(toContractsViewProps({ rows: [] }).empty?.title).toBe("No contracts yet");
  });
});

describe("New PO lines", () => {
  // One check decides which rows count: the form saves only when newPoReason
  // finds nothing missing, and the view marks the same bad values per field.
  it("a line counts only with a material and a positive quantity", () => {
    const counts = (line: { materialId?: string; qty: number | string }) => newPoReason({ vendor: "v", lines: [{ ...line, cost: "" }] }) === null;
    expect(counts({ materialId: "malt", qty: "4" })).toBe(true);
    expect(counts({ materialId: "malt", qty: 0.5 })).toBe(true);
    expect(counts({ materialId: "malt", qty: "0" })).toBe(false);
    expect(counts({ materialId: "malt", qty: "" })).toBe(false);
    expect(counts({ materialId: "", qty: "4" })).toBe(false);
    expect(counts({ qty: 4 })).toBe(false);
  });

  it("every row is required, removable when there is more than one, and a zero quantity is flagged once left", () => {
    const model = {
      vendor: "vendor", vendors: [{ id: "vendor", name: "Fictional Malt Supply" }],
      materials: [{ id: "malt", name: "2-row", purchase_uom: "bag", lot_tracked: false }], expected: "",
      lines: [
        { key: "0", materialId: "malt", qty: "4", cost: "" },
        { key: "1", materialId: "malt", qty: "0", cost: "" },
      ],
    };
    const html = renderToStaticMarkup(createElement(NewPoView, { controls: draftControls(), model }));
    const line = (n: number) => html.slice(html.indexOf(`Line ${n} material`), html.indexOf(`Line ${n} unit cost`));
    expect(line(1)).toContain("required");
    // Field errors wait for the quantity's blur.
    expect(html).not.toContain('aria-invalid="true"');
    expect(html.match(/>Remove</g)).toHaveLength(2);
    const single = renderToStaticMarkup(createElement(NewPoView, { controls: draftControls(), model: { ...model, lines: model.lines.slice(0, 1) } }));
    expect(single).not.toContain(">Remove<");
  });

  it("a complete New PO offers Remove on every line without field errors", () => {
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(), model: newPoDraft }));
    expect(html.match(/>Remove</g)).toHaveLength(newPoDraft.lines.length);
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("picking a material keeps a typed cost; only a blank or contract-filled cost takes the new contract's", () => {
    // (cost on the line, old material's contract cost, new material's contract cost)
    expect(costOnMaterialPick("171.82", "", "")).toBe("171.82");
    expect(costOnMaterialPick("171.82", "", "9.40")).toBe("171.82");
    expect(costOnMaterialPick("", "", "9.40")).toBe("9.40");
    expect(costOnMaterialPick("28.50", "28.50", "9.40")).toBe("9.40");
    expect(costOnMaterialPick("28.50", "28.50", "")).toBe("");
    const form = src("app/(app)/purchase-orders/new-po-form.tsx");
    expect(form).toMatch(/costOnMaterialPick\(/);
  });

  it("allows a fractional-cent cost on Save draft and rounds only the line total", () => {
    const html = htmlOf(createElement(NewPoView, {
      controls: draftControls(),
      model: { ...newPoDraft, lines: [{ ...newPoDraft.lines[0], qty: 100, cost: "1.005" }] },
    }));
    expect(html.match(/<input[^>]*aria-label="Line 1 unit cost"[^>]*>/)?.[0]).toContain('step="any"');
    expect(html).toContain("PO total $100.50");
  });

  it("totals a price under a cent per unit once, to the cent", () => {
    expect(poLineCents({ qty: "3120", cost: "0.0825" })).toBe(25740);
    expect(poLineCents({ qty: "2880", cost: "0.0825" })).toBe(23760);
    // 0.0007 × 714.2857 cents is exactly 0.49999999 cents: eight decimals, which rounds down.
    expect(poLineCents({ qty: "0.0007", cost: "7.142857" })).toBe(0);
    // Past $100k a float product misses a true half cent; 5000 × 8192.4533 cents is exactly 40,962,266.5.
    expect(poLineCents({ qty: "5000", cost: "81.924533" })).toBe(40962267);
    expect(poLineCents({ qty: "5000", cost: "165.634609" })).toBe(82817305);
    // A seventh decimal is a field error, not a throw: the price rounds to six places first.
    expect(poLineCents({ qty: "2", cost: "0.0825004" })).toBe(17);
    const lines = [{ key: "a", materialId: "label", qty: "3120", cost: "0.0825" }, { key: "b", materialId: "label", qty: "2880", cost: "0.0825" }];
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(), model: { ...newPoDraft, lines } }));
    expect(html).toContain("Line total $257.40");
    expect(html).toContain("Line total $237.60");
    expect(html).toContain("PO total $495.00");
  });

  it("a line's amount is quantity times unit cost; the PO total needs every line priced", () => {
    expect(poLineCents({ qty: "40", cost: "28.50" })).toBe(114000);
    expect(poLineCents({ qty: "1.15", cost: "0.50" })).toBe(58);
    expect(poLineCents({ qty: 1.1499, cost: "0.50" })).toBe(57);
    expect(poLineCents({ qty: "0.00015", cost: "40.00" })).toBe(1);
    expect(poLineCents({ qty: "0.000149", cost: "40.00" })).toBe(0);
    expect(poTotalCents([{ qty: 1.15, cost: "0.50" }, { qty: "0.0005", cost: "10" }])).toBe(59);
    expect(poLineCents({ qty: 0.5, cost: "9.41" })).toBe(471);
    expect(poLineCents({ qty: "4", cost: "" })).toBeUndefined();
    expect(poLineCents({ qty: "", cost: "9.40" })).toBeUndefined();
    expect(poLineCents({ qty: "-4", cost: "9.40" })).toBeUndefined();
    expect(poTotalCents([{ qty: "40", cost: "28.50" }, { qty: 4, cost: "9.40" }])).toBe(117760);
    expect(poTotalCents([{ qty: "40", cost: "28.50" }, { qty: 4, cost: "" }])).toBeUndefined();
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(), model: newPoDraft }));
    expect(html).toContain("Line total $1,140.00");
    expect(html).toContain("PO total $1,181.32");
  });

  it("says Expected came from the vendor's lead time while it still does", () => {
    const vendor = { name: "Fictional Hops", lead_time_days: 7 };
    expect(leadTimeNote("2026-12-10", "2026-12-21", vendor)).toBe("Today plus 7 business days: the lead time set on Fictional Hops.");
    expect(leadTimeNote("2026-12-10", "2026-12-11", { ...vendor, lead_time_days: 1 })).toBe("Today plus 1 business day: the lead time set on Fictional Hops.");
    expect(leadTimeNote("2026-12-16", "2026-12-23", { name: "Fictional Label Works", lead_time_days: 5 }))
      .toBe("Today plus 5 business days: the lead time set on Fictional Label Works.");
    expect(leadTimeNote("2026-12-10", "2026-12-17", vendor)).toBeUndefined();
    expect(leadTimeNote("2026-12-10", "", { ...vendor, lead_time_days: null })).toBeUndefined();
    expect(leadTimeNote("2026-12-10", "2026-12-21", undefined)).toBeUndefined();
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(), model: { ...newPoDraft, expectedNote: "Today plus 7 business days: the lead time set on Fictional Hops." } }));
    expect(html).toContain("Today plus 7 business days: the lead time set on Fictional Hops.");
    expect(html).toMatch(/aria-describedby="[^"]*expected-note/);
  });

  it("the live form saves only when every line counts, through the shared check", () => {
    const form = src("app/(app)/purchase-orders/new-po-form.tsx");
    expect(form).toMatch(/remove: index =>/);
    expect(src("components/mgr/views/new-po.tsx")).not.toMatch(/const started\b/);
  });
});


it("shows exact signed lot adjustments with base units before material-count confirmation", () => {
  const markup = htmlOf(createElement(CycleCountView, { model: { lines: [{
    key: "hops", material: "Hops", qty: "45", units: ["lb"], unitIndex: 0, preview: "system 60 · variance -15",
    adjustments: [
      { key: "lot-1", lot: "S-24", expected: 10, counted: 0, delta: -10, unit: "lb" },
      { key: "lot-2", lot: "S-25", expected: 20, counted: 15, delta: -5, unit: "lb" },
    ],
  }] }, footer: null }));
  expect(markup).toContain("S-24");
  expect(markup).toContain("S-25");
  expect(markup).toContain("-10 lb");
  expect(markup).toContain("before 20 · after 15 lb");
  expect(markup).not.toContain("allocation preview");
});


it("preserves four-decimal base quantities in the exact count preview", () => {
  const markup = renderToStaticMarkup(createElement(CycleCountView, { model: { lines: [{
    key: "hops", material: "Hops", qty: "1.0001", units: ["lb"], unitIndex: 0, preview: "system 1",
    adjustments: [{ key: "tiny", lot: "Lot tiny", expected: 1, counted: 1.0001, delta: 0.0001, unit: "lb" }],
  }] } }));
  expect(markup).toContain("after 1.0001 lb");
  expect(markup).toContain("adjustment +0.0001 lb");
});

it("receipt history uses frozen units and names and exposes explicit revision links", () => {
  const snapshot = {
    id: "po", po_no: 1, status: "partially_received",
    lines: [{ id: "line", qty_open: 2, material: { name: "Renamed", purchase_uom: "kg", purchase_uom_factor: 99, base_uom: "kg" } }],
    receipts: [{ id: "old", received_on: "2026-09-20", corrected_by_receipt_id: "new", correction_reason: null,
      receipt_lines: [{ po_line_id: "line", qty_counted: 3, variance: -1, material_name: "Original malt", purchase_uom: "each", purchase_uom_factor: 5, base_uom: "lb", lot_code: "MALT-A", lot_best_by: "2027-01-01" }] }],
  };
  const model = toPostedReceiptViewProps(snapshot, "old", "/purchase-orders/po")!;
  expect(model.tape[0][0]).toBe("+15 lb Original malt · receipt");
  expect(model.tape[0][1]).toContain("MALT-A · best by Jan 1, 2027");
  expect(model.title).toContain("receipt Sep 20, 2026");
  expect(model.info).toBe("A newer correction replaced this receipt.");
});

// Labels are priced per thousand, so a purchase price may carry four decimals of a cent (8.25 cents).
describe("a purchase price with a fraction of a cent", () => {
  const parse = (command: string, input: unknown) => getCommandDefinition(command)!.input.safeParse(input);
  const issue = (command: string, input: unknown, path: (string | number)[]) => {
    const parsed = parse(command, input);
    return parsed.success ? undefined : parsed.error.issues.find(i => JSON.stringify(i.path) === JSON.stringify(path))?.message;
  };
  const priceFields: [string, (cents: number) => unknown, (string | number)[]][] = [
    ["upsert_material", cents => ({ purchaseUnitCostCents: cents }), ["purchaseUnitCostCents"]],
    ["create_purchase_order", cents => ({ lines: [{ unitCostCents: cents }] }), ["lines", 0, "unitCostCents"]],
    ["update_purchase_order", cents => ({ lines: [{ unitCostCents: cents }] }), ["lines", 0, "unitCostCents"]],
    ["receive_purchase_order", cents => ({ lines: [{ unitCostCents: cents }] }), ["lines", 0, "unitCostCents"]],
    ["correct_purchase_receipt", cents => ({ lines: [{ unitCostCents: cents }] }), ["lines", 0, "unitCostCents"]],
  ];

  it.each(priceFields)("%s takes 8.25 cents and refuses -1 and a fifth decimal", (command, input, path) => {
    expect(issue(command, input(8.25), path)).toBeUndefined();
    expect(issue(command, input(1250), path)).toBeUndefined();
    expect(issue(command, input(-1), path)).toBeDefined();
    expect(issue(command, input(8.25001), path)).toBe("Enter cents with at most four decimal places.");
    expect(issue(command, input(0.1 + 0.2), path)).toBeDefined();
  });

  it("a contract's cost stays whole cents", () => {
    expect(issue("upsert_material_contract", { unitCostCents: 8.25 }, ["unitCostCents"])).toBeDefined();
    expect(issue("upsert_material_contract", { unitCostCents: 8 }, ["unitCostCents"])).toBeUndefined();
  });

  it("the price fields read dollars to six decimal places without float drift", () => {
    expect(toCents("0.0825", PRICE_DECIMALS)).toBe(8.25);
    expect(toCents("12.50", PRICE_DECIMALS)).toBe(1250);
    expect(toCents("1.005", PRICE_DECIMALS)).toBe(100.5);
    expect(toCents("", PRICE_DECIMALS)).toBeUndefined();
    // Every other dollars field still rounds to whole cents.
    expect(toCents("0.0825")).toBe(8);
    expect(toCents("1.005")).toBe(101);
  });

  it("a stored price shows back in its field exactly, and a whole-cent price as today", () => {
    expect(dollarsInput(8.25)).toBe("0.0825");
    expect(dollarsInput(12.5)).toBe("0.1250");
    expect(dollarsInput(8.2501)).toBe("0.082501");
    expect(dollarsInput(1250)).toBe("12.50");
    expect(dollarsInput(0)).toBe("0.00");
    expect(dollarsInput(null)).toBe("");
  });

  it("a price field allows six decimal places and says so beyond them", () => {
    const tooFine = "Enter a price with at most six decimal places, such as 0.0825.";
    expect(optionalMoneyError("0.0825", PRICE_DECIMALS)).toBeUndefined();
    expect(optionalMoneyError("0.082501", PRICE_DECIMALS)).toBeUndefined();
    expect(optionalMoneyError("0.0825001", PRICE_DECIMALS)).toBe(tooFine);
    expect(optionalMoneyError("21474836.4701", PRICE_DECIMALS)).toBe("Enter an amount no greater than $21,474,836.47.");
    expect(optionalMoneyError("0.0825")).toBe("Enter dollars and cents, with at most two decimal places.");
    expect(poLineErrors({ qty: 1, cost: "0.0825" }, PRICE_DECIMALS)).toEqual({});
    expect(poLineErrors({ qty: 1, cost: "0.0825001" }, PRICE_DECIMALS)).toEqual({ cost: tooFine });
    expect(poLineErrors({ qty: 1, cost: "21474836.4701" }, PRICE_DECIMALS)).toEqual({ cost: "Enter a cost no greater than $21,474,836.47." });
    // A contract cost still rounds to cents, as before.
    expect(poLineErrors({ qty: 1, cost: "0.0825001" })).toEqual({});
    expect(newPoReason({ vendor: "v", lines: [{ materialId: "m", qty: "1", cost: "0.0825001" }] })).toContain("at most six decimal places");
  });

  it("Receive PO takes a price under a cent and refuses a seventh decimal", () => {
    const model = { title: "PO-0001", state: "sent", locationId: "loc", binId: "bin", receivedOn: "2026-12-14",
      lines: [{ key: "line", title: "Labels", qty: "3120", detail: "", cost: "0.0825" }] };
    expect(receiveReason(model)).toBeNull();
    expect(receiveReason({ ...model, lines: [{ ...model.lines[0], cost: "0.0825001" }] }))
      .toContain("a unit cost from $0 to $21,474,836.47, with at most six decimal places, for Labels");
  });

  it("the price fields let the browser take a fraction of a cent", () => {
    const material = htmlOf(createElement(MaterialView, { model: { ...materialCitra, price: "0.0825" } }));
    expect(material.match(/<input[^>]*value="0.0825"[^>]*>/)?.[0]).toContain('step="any"');
    const receive = htmlOf(createElement(ReceivePoView, { model: { ...receivePoSent, lines: receivePoSent.lines!.map(line => ({ ...line, qty: "1", cost: "0.0825" })) }, controls: receiptControls() }));
    expect(receive.match(/<input[^>]*value="0.0825"[^>]*>/)?.[0]).toContain('step="any"');
  });
});

describe("past PO Expected date (#1489)", () => {
  const html = (expected: string) => htmlOf(createElement(NewPoView, { controls: draftControls(), model: { ...newPoDraft, expected, today: "2026-10-23" } }));
  it("warns before the brewery's today without blocking Save draft", () => {
    expect(html("2026-10-03")).toContain("This date is in the past. You can still save the PO.");
    expect(html("2026-10-24")).not.toContain("in the past");
    expect(html("")).not.toContain("in the past");
  });
});

describe("a lot's crop year", () => {
  it("is read off a hop lot code that carries a two-digit year after its prefix, and left blank for any other", () => {
    for (const { code, year } of CROP_YEAR_CASES) expect(cropYearFromLotCode(code), code).toBe(year);
  });
  it("is named beside the lot code in the lot picker when known", () => {
    expect(lotOptionLabel({ lot_code: "AUGA-1402", crop_year: 2025, qty: 44 }, "lb")).toBe("AUGA-1402 · 2025 crop · 44 lb");
    expect(lotOptionLabel({ lot_code: "L-0790", crop_year: null, qty: 22 }, "lb")).toBe("L-0790 · 22 lb");
  });
});

describe("Label prices and label lines", () => {
  const bird3 = { name: "Bird #3", alias: null };

  it("reads a price per label in cents per 1,000, and nothing for a missing or invalid one", () => {
    expect(per1000(8.25)).toBe("$82.50 per 1,000");
    expect(per1000(7.5)).toBe("$75.00 per 1,000");
    for (const cents of [undefined, null, Number.NaN, -1]) expect(per1000(cents)).toBeUndefined();
    expect(per1000Hint("0.0825")).toBe("= $82.50 per 1,000");
    for (const typed of ["", " ", "abc", "-0.01", "1e3", "0.0000001"]) expect(per1000Hint(typed)).toBeUndefined();
  });

  it("titles a label line by its beer and ends its detail with the price per 1,000", () => {
    const line = { id: "l1", qty_ordered: 3264, qty_received: 0, qty_open: 3264, expected_lot_code: null, unit_cost_cents: 7.5,
      material: { name: "Label · Old Bird", purchase_uom: "each", label_for: bird3 } };
    expect(poLineTitle(line)).toBe("Bird #3 label");
    expect(poLineDetail(line)).toBe("ordered 3264 each · received 0 each · still due 3264 each · $75.00 per 1,000");
    expect(poLineDetail({ ...line, unit_cost_cents: 3750, material: { ...line.material, purchase_uom_factor: 500 } }))
      .toBe("ordered 3264 each · received 0 each · still due 3264 each · $75.00 per 1,000");
    expect(poLineDetail({ ...line, unit_cost_cents: null })).toBe("ordered 3264 each · received 0 each · still due 3264 each");
    const malt = { ...line, unit_cost_cents: 7.5, material: { name: "Pale malt", purchase_uom: "lb", label_for: null } };
    expect(poLineTitle(malt)).toBe("Pale malt");
    expect(poLineDetail(malt)).toBe("ordered 3264 lb · received 0 lb · still due 3264 lb · $0.0750/lb");
    expect(poLineTitle({ id: "l2", material: null })).toBe("Line l2");
  });

  it("combines packed and loose labels at the exact break, including unpriced quantities but not other materials", () => {
    const prices = { label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 };
    const lines = [
      { qty: 18, factor: 500, costCents: 3750, label: true },
      { qty: 500, factor: 1, costCents: 8.25, label: true },
      { qty: 1, factor: 500, costCents: null, label: true },
      { qty: 100, factor: 100, costCents: 900, label: false },
    ];
    expect(labelBreakNote(prices, lines))
      .toBe("10,000 labels is at or over the 10,000 break. 1 line is priced above the break price of $75.00 per 1,000.");
  });

  it("says when label lines are priced against the quantity break", () => {
    const prices = { label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 };
    const lines = (qty: number[], cost: number) => qty.map(n => ({ qty: n, costCents: cost, label: true }));
    expect(labelBreakNote(prices, lines([2450, 2450, 2450, 2450], 7.5)))
      .toBe("9,800 labels is under the 10,000 break. 4 lines are priced at the break price; the regular price is $82.50 per 1,000.");
    expect(labelBreakNote(prices, [...lines([4000, 4000, 4000], 8.25), { qty: 50, costCents: 9, label: false }]))
      .toBe("12,000 labels is at or over the 10,000 break. 3 lines are priced above the break price of $75.00 per 1,000.");
    expect(labelBreakNote(prices, [...lines([9000], 7.5), ...lines([800], 8.25)]))
      .toBe("9,800 labels is under the 10,000 break. 1 line is priced at the break price; the regular price is $82.50 per 1,000.");
    expect(labelBreakNote(prices, lines([2450, 2450, 2450, 2450], 8.25))).toBeUndefined();
    expect(labelBreakNote(prices, lines([4000, 4000, 4000], 7.5))).toBeUndefined();
    expect(labelBreakNote({ ...prices, label_break_qty: null, label_break_price_per_1000_cents: null }, lines([9800], 7.5))).toBeUndefined();
    // A line's other material, even at the break price, is not a label.
    expect(labelBreakNote(prices, [{ qty: 9800, costCents: 7.5, label: false }])).toBeUndefined();
  });

  it("starts a label line's cost at the label's typed price, and a contract still wins", () => {
    const label = { label: true, purchase_unit_cost_cents: 8.25 };
    const malt = { label: false, purchase_unit_cost_cents: 82 };
    expect(costOnMaterialPick("", prefillCost(undefined, malt), prefillCost(undefined, label))).toBe("0.0825");
    expect(prefillCost(undefined, malt)).toBe("");
    expect(prefillCost(800, label)).toBe("8.00");
    // Picking another material clears the label's prefilled price.
    expect(costOnMaterialPick("0.0825", prefillCost(undefined, label), prefillCost(undefined, malt))).toBe("");
  });

  it("shows the per-1,000 reading under a label's price box on New and Edit purchase order", () => {
    const model = { ...newPoDraft, materials: [...newPoDraft.materials, { id: "bird3", name: "Label · Bird #3", purchase_uom: "each", lot_tracked: false, label: true }],
      lines: [{ key: "a", materialId: "bird3", qty: 3264, cost: "0.0825" }, { key: "b", materialId: "malt", qty: 40, cost: "0.0825" }],
      breakNote: "9,800 labels is under the 10,000 break." };
    const html = htmlOf(createElement(NewPoView, { controls: draftControls(), model }));
    expect(html.match(/= \$82\.50 per 1,000/g)).toHaveLength(1);
    expect(html).toMatch(/aria-describedby="[^"]*-cost-0-per1000"/);
    expect(html).toContain("9,800 labels is under the 10,000 break.");
    const blank = htmlOf(createElement(NewPoView, { controls: draftControls(), model: { ...model, lines: [{ ...model.lines[0], cost: "" }] } }));
    expect(blank).not.toContain("per 1,000");
  });

  it("shows the per-1,000 reading under a label's cost on Receive and Correct receipt", () => {
    const line = { key: "bird3", title: "Bird #3 label", detail: "", qty: "3", ordered: 3, received: 0, due: 3, unit: "each", cost: "37.50", label: true, factor: 500 };
    for (const base of [receivePoSent, correctReceiptPo]) {
      const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...base, lines: [line, { ...line, key: "malt", title: "Malt", label: undefined }] } }));
      expect(html.match(/= \$75\.00 per 1,000/g)).toHaveLength(1);
      expect(html).toContain('id="receipt-bird3-cost"');
      expect(html).toMatch(/aria-describedby="receipt-bird3-cost-per1000"/);
    }
  });

  it("shows the per-1,000 reading under a label item's own price", () => {
    expect(htmlOf(createElement(MaterialView, { model: { ...materialCitra, baseUnits: "1", price: "0.0825", label: true } }))).toContain("= $82.50 per 1,000");
    expect(htmlOf(createElement(MaterialView, { model: { ...materialCitra, baseUnits: "500", price: "41.25", label: true } }))).toContain("= $82.50 per 1,000");
    expect(htmlOf(createElement(MaterialView, { model: { ...materialCitra, price: "0.0825" } }))).not.toContain("per 1,000");
  });

  it("puts Email in a ghost button, with the label art line on a label order, and the break note on the draft", () => {
    const html = htmlOf(createElement(ReceivePoView, { controls: receiptControls(), model: { ...draftPoCanSource,
      email: { label: "Email Northside Labels", href: "mailto:orders@labels.example?subject=PO", after: "Attach the label art in your mail program and send it, then Mark sent." },
      breakNote: "12,000 labels is at or over the 10,000 break." } }));
    expect(html).toMatch(/<a href="mailto:orders@labels\.example\?subject=PO"[^>]*data-slot="button" data-variant="ghost"[^>]*>Email Northside Labels<\/a>/);
    expect(html).toMatch(/<p data-slot="field-description"[^>]*id="po-email-after"[^>]*>Attach the label art/);
    expect(html).toMatch(/<a href="mailto:[^"]*" aria-describedby="po-email-after"/);
    expect(html).toContain("Attach the label art in your mail program and send it, then Mark sent.");
    expect(html).toContain("12,000 labels is at or over the 10,000 break.");
  });
});

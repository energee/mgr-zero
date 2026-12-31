import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CycleCountFooter } from "@/components/mgr/views/cycle-count";
import { WeeklyCountDraftView, WeeklyCountView } from "@/components/mgr/views/weekly-count";
import { KegBalanceView } from "@/components/mgr/views/keg-balance";
import { contractRowView } from "@/lib/mgr/contracts-view";
import { toFinishedGoodsViewProps } from "@/lib/mgr/finished-goods-view";
import { toPlanningViewProps, type MaterialRequirementSnapshot } from "@/lib/mgr/planning-view";
import { purchaseOrderNext } from "@/lib/mgr/purchase-orders-view";
import { toPostedReceiptViewProps, type ReceiptSnapshot } from "@/lib/mgr/receipt-view";
import { weeklyCount } from "./fixtures/taproom";
import type { WorkflowDecision } from "@/lib/mgr/workflow";
import {
  canDraftMaterialRequirement, canReturnKegs, kegEventSetupWorkflow,
  materialCountWorkflow, purchaseOrderWorkflow,
  receiptCorrectionIssue, supplyWorkflow, tapIntervalWorkflow, taproomCountWorkflow, taproomExpectationWorkflow,
} from "@/lib/mgr/supply-workflow";

const receipt: ReceiptSnapshot = { id: "original", received_on: "2026-12-10", corrected_by_receipt_id: null, receipt_lines: [] };
const po = { status: "sent", lines: [{ qty_open: 4 }], receipts: [] as ReceiptSnapshot[] };
const action = (decision: WorkflowDecision | undefined, command: string) => decision?.actions?.find(item => item.command === command);
const gap: MaterialRequirementSnapshot = {
  material_id: "material", material_name: "Material", base_uom: "lb", purchase_uom: "bag",
  required: 20, projected: 0, on_hand: 0, on_order: 0, short: 20, purchase_units_short: 1,
  needed_by: "2026-12-20", vendor_id: "vendor", vendor_name: "Supplier", lead_time_days: 2,
  buy_by: "2026-12-18", out_of_reach: false, label: false,
};

describe("purchase order and receipt decisions", () => {
  it("keeps draft, sent and closed next steps consistent on lists and detail", () => {
    const draft = purchaseOrderWorkflow({ ...po, status: "draft" });
    expect(action(draft, "send_purchase_order")).toMatchObject({ label: purchaseOrderNext("draft")?.verb });
    expect(action(draft, "update_purchase_order")).toBeDefined();
    expect(action(draft, "receive_purchase_order")).toBeUndefined();
    for (const status of ["sent", "partially_received"]) {
      expect(purchaseOrderNext(status)?.verb).toBe("Receive");
      expect(action(purchaseOrderWorkflow({ ...po, status }), "receive_purchase_order")?.blockedBy).toBeUndefined();
    }
    for (const status of ["received", "cancelled"]) {
      expect(purchaseOrderNext(status)).toBeUndefined();
      expect(action(purchaseOrderWorkflow({ ...po, status }), "receive_purchase_order")).toBeUndefined();
      expect(action(purchaseOrderWorkflow({ ...po, status }), "cancel_purchase_order")).toBeUndefined();
    }
  });

  it("offers only aggregate next steps for the returned purchase-order list", () => {
    const result = supplyWorkflow("list_purchase_orders", [{ status: "received" }, { status: "draft" }, { status: "partially_received" }]);
    expect(result?.state).toBe("purchase_orders_open");
    expect(result?.attention).toEqual(["outstanding_materials"]);
    expect(result?.actions?.map(item => [item.command, item.blockedBy])).toEqual([
      ["send_purchase_order", "select_purchase_order"], ["receive_purchase_order", "select_purchase_order"],
    ]);
    expect(supplyWorkflow("list_purchase_orders", [{ status: "sent" }])?.actions?.map(item => item.command)).toEqual(["receive_purchase_order"]);
    expect(supplyWorkflow("list_purchase_orders", [{ status: "received" }, { status: "cancelled" }])).toMatchObject({ state: "purchase_orders_closed", actions: [] });
    expect(supplyWorkflow("list_purchase_orders", [])).toMatchObject({ state: "no_purchase_orders", actions: [] });
  });

  it("never cancels a purchase order with a posted receipt, even one counted as zero", () => {
    const decision = purchaseOrderWorkflow({ ...po, receipts: [receipt] });
    expect(action(decision, "cancel_purchase_order")).toBeUndefined();
    expect(action(decision, "close_purchase_order_short")).toBeDefined();
    expect(action(decision, "correct_purchase_receipt")?.blockedBy).toBe("select_receipt");
    expect(action(purchaseOrderWorkflow({ ...po, lines: [{ qty_open: 0 }] }), "receive_purchase_order")?.blockedBy).toBe("no_open_lines");
  });

  it("resolves correction eligibility from the selected raw receipt and its revisions", () => {
    const replacement = { ...receipt, id: "replacement", corrects_receipt_id: receipt.id };
    // get_purchase_order's correction_receipt is raw: only receipts has the derived superseded link.
    const selected = { ...po, correction_receipt: { id: receipt.id }, receipts: [receipt, replacement] };
    expect(supplyWorkflow("get_purchase_order", selected)).toMatchObject({ state: "receipt_superseded", actions: [{ blockedBy: "receipt_superseded" }] });
    expect(purchaseOrderWorkflow({ ...selected, correction_receipt: { id: replacement.id } }).state).toBe("receipt_correctable");
    expect(receiptCorrectionIssue("cancelled", receipt)?.blockedBy).toBe("purchase_order_cancelled");
  });

  it("keeps the original receipt readable without offering its correction form again", () => {
    const original = { ...receipt, corrected_by_receipt_id: "replacement" };
    const model = toPostedReceiptViewProps({ id: "po", po_no: 1, status: "received", lines: [], receipts: [original] }, original.id, "/purchase-orders/po");
    expect(model?.correction).toBeUndefined();
    expect(model?.info).toContain("A newer correction replaced this receipt.");
    expect(model?.revisions).toContainEqual({ label: "Corrected receipt", href: "/purchase-orders/po?receipt=replacement" });
  });
});

describe("material decisions", () => {
  it("uses the same supplier and timing verdict for Planning draft ids and query guidance", () => {
    const requirements = [gap, { ...gap, material_id: "late", out_of_reach: true }, { ...gap, material_id: "unassigned", vendor_id: null, out_of_reach: true }];
    expect(toPlanningViewProps({ requirements }).groups.flatMap(group => group.draftIds)).toEqual([gap.material_id]);
    const mixed = supplyWorkflow("get_material_requirements", requirements);
    expect(action(mixed, "draft_purchase_order_from_requirements")?.blockedBy).toBeUndefined();
    expect(mixed?.attention).toEqual(["buy_by_passed", "vendor_required"]);
    expect(action(supplyWorkflow("get_material_requirements", requirements.slice(1)), "draft_purchase_order_from_requirements")?.blockedBy).toBe("no_draftable_requirements");
    expect(supplyWorkflow("get_material_requirements", [{ ...gap, short: 0 }])?.state).toBe("materials_covered");
  });

  it("never drafts a label, which is ordered from the packaging schedule", () => {
    const label = { ...gap, material_id: "label", label: true };
    expect(canDraftMaterialRequirement(label)).toBe(false);
    expect(action(supplyWorkflow("get_material_requirements", [label]), "draft_purchase_order_from_requirements")?.blockedBy).toBe("no_draftable_requirements");
  });

  it("does not offer a material again while a draft holds it", () => {
    const held = { ...gap, drafts: [{ poId: "po", poNumber: "PO-0012", qty: 1 }] };
    expect(canDraftMaterialRequirement(held)).toBe(false);
    expect(canDraftMaterialRequirement({ ...held, drafts: [] })).toBe(true);
  });

  it("does not subtract open orders from a contract's already-net available commitment again", () => {
    const contract = { id: "contract", contract_no: null, material_name: "Hops", qty_committed: 100, qty_received: 20, qty_on_order: 70, qty_available: 10 };
    expect(contractRowView(contract).warning).toBe(false);
    expect(contractRowView({ ...contract, qty_available: 0 }).warning).toBe(true);
    expect(supplyWorkflow("list_vendors_and_contracts", [{ contracts: [contract] }, { contracts: [{ ...contract, qty_available: 0 }] }])?.attention).toEqual(["no_available_commitment"]);
  });

  it("allows a reviewed zero or matching count, but requires a preview before recording", () => {
    const plan = { revision: "captured", lines: [{ material_id: "m", material_name: "Salt", base_uom: "lb", qty_expected: 0, qty_counted: 0, adjustments: [] }] };
    expect(materialCountWorkflow(plan).state).toBe("count_reviewed");
    expect(action(supplyWorkflow("get_material_count_preview", plan), "record_material_count")?.blockedBy).toBeUndefined();
    expect(materialCountWorkflow(null).actions?.[0].blockedBy).toBe("preview_required");
    const html = renderToStaticMarkup(createElement(CycleCountFooter, { disabled: true, reason: "Preview the current quantities before recording." }));
    expect(html).toContain("Preview the current quantities before recording.");
    expect(html).toContain("disabled");
  });
});

describe("inventory decisions", () => {
  it("does not confuse physical stock with stock still available to promise", () => {
    const rows = [{ qty: "5" }];
    expect(supplyWorkflow("get_on_hand", rows)).toMatchObject({ state: "stock_available", actions: [{ command: "get_atp" }] });
    const shortage = supplyWorkflow("get_atp", [{ qty: "20" }, { qty: "-2" }]);
    expect(shortage).toMatchObject({ state: "stock_shortfall", attention: ["allocations_exceed_stock"] });
    expect(shortage?.recovery).toContain("net of open allocations and of our own kegs on tap");
    expect(supplyWorkflow("get_atp", [{ qty: 0 }])?.state).toBe("no_stock");
    expect(toFinishedGoodsViewProps({ skus: [{ id: "sku", name: "Case", on_hand: 5, atp: 0 }] }).rows[0].short).toBe(false);
    expect(toFinishedGoodsViewProps({ skus: [{ id: "sku", name: "Case", on_hand: 5, atp: -1 }] }).rows[0].short).toBe(true);
  });

  it("retains inactive SKU history without offering a new movement and preserves uncosted units", () => {
    expect(supplyWorkflow("get_inventory_sku", { active: false })).toMatchObject({ state: "inactive_sku", actions: [{ blockedBy: "inactive_sku" }] });
    expect(supplyWorkflow("get_inventory_sku", { active: true })).toMatchObject({ state: "active_sku", actions: [{ blockedBy: "movement_details_required" }] });
    expect(supplyWorkflow("get_inventory_value", { value_cents: 0, uncosted_qty: "4" })).toMatchObject({ state: "inventory_cost_incomplete", attention: ["uncosted_stock"] });
    expect(toFinishedGoodsViewProps({ skus: [], value: { cents: 100, uncostedUnits: 4 } }).valueLine).toContain("4 units without cost");
    expect(toFinishedGoodsViewProps({ skus: [], value: { cents: 0, uncostedUnits: 4 } }).valueLine).toBe("4 units without cost");
  });

  it("keeps reversal at the standalone movement owner and never chooses a list's first entry", () => {
    const standalone = { type: "loss", ref: null, source_movement_id: null, compensates_id: null, reversed_by: null };
    const history = supplyWorkflow("list_movements", { rows: [{ ...standalone, type: "sale_removal", ref: "order" }, standalone] });
    expect(action(history, "reverse_inventory_movement")?.blockedBy).toBe("select_movement");
    expect(action(supplyWorkflow("list_movements", { rows: [], nextCursor: "next-page" }), "list_movements")?.blockedBy).toBe("next_cursor_required");
    expect(action(supplyWorkflow("list_movements", { rows: [], nextCursor: null }), "list_movements")).toBeUndefined();
    expect(supplyWorkflow("get_material_on_hand", [{ qty: -1 }])?.state).toBe("negative_material_stock");
  });
});

describe("keg and taproom decisions", () => {
  it("requires an in-service pool without inferring event details or a location from fleet rows", () => {
    expect(supplyWorkflow("get_keg_fleet", { pools: [{ active: false }], shortages: [] })).toMatchObject({ state: "keg_pool_required", actions: [{ blockedBy: "active_pool_required" }] });
    expect(supplyWorkflow("get_keg_fleet", { pools: [{ active: true }], shortages: [{ short: 2 }] })).toMatchObject({ state: "shell_shortage", attention: ["shell_shortage"], actions: [{ blockedBy: "event_details_required" }] });
    expect(kegEventSetupWorkflow({ activePools: 0, locations: 0 }).recovery).toBe("Recording a keg event needs a keg pool in service and a location.");
  });

  it("flags missing shells on the report and still requires event details and an active pool", () => {
    const report = { activePools: 1, bySize: [{}], customers: [{ over_90: 1 }], mismatches: [{}], shortages: [{ short: 2 }] };
    expect(supplyWorkflow("get_keg_report", report)).toMatchObject({
      state: "keg_report", attention: ["shell_shortage", "overdue_kegs", "deposit_mismatch"],
      actions: [{ command: "record_keg_event", blockedBy: "event_details_required" }],
    });
    expect(action(supplyWorkflow("get_keg_report", { ...report, activePools: 0 }), "record_keg_event")?.blockedBy).toBe("active_pool_required");
    expect(action(supplyWorkflow("get_keg_report", { ...report, shortages: [] }), "record_keg_event")).toBeUndefined();
  });

  it("never offers a shell return just because a deposit-only balance is mismatched", () => {
    const decision = supplyWorkflow("get_customer_keg_balance", { rows: [{ mismatch: true, kegs_out: 0 }] });
    expect(decision).toMatchObject({ state: "deposit_mismatch", attention: ["deposit_mismatch"] });
    expect(decision?.actions).toBeUndefined();
    expect(canReturnKegs(0)).toBe(false);
    expect(canReturnKegs(1)).toBe(true);
    const html = renderToStaticMarkup(createElement(KegBalanceView, { model: { customer: "Customer", kegs: "0", deposits: "$20", rows: [{ key: "balance", title: "Pool", detail: "0 out", trailing: "$20", warning: true }] } }));
    expect(html).toContain("Check the deposit refund and the returned kegs");
  });

  it("withholds returns from retired pools while preserving their outstanding shells", () => {
    const row = { mismatch: false, kegs_out: 2, pool_active: false };
    expect(supplyWorkflow("get_customer_keg_balance", { rows: [row] })).toMatchObject({ state: "kegs_out", actions: [{ blockedBy: "active_pool_required" }] });
    expect(supplyWorkflow("get_customer_keg_balance", { rows: [row, { ...row, pool_active: true }] })).toMatchObject({ actions: [{ blockedBy: "return_details_required" }] });
    const html = renderToStaticMarkup(createElement(KegBalanceView, { model: {
      customer: "Customer", kegs: "2", deposits: "$0",
      rows: [{ key: "retired", title: "Retired pool", detail: "2 out", trailing: "$0", verb: "Record return", returnBlockedReason: "Put this pool back in service before recording a return." }],
    }, rowActions: { retired: createElement("button", null, "Record return") } }));
    expect(html).toContain("2 out");
    expect(html).toContain("Put this pool back in service");
    expect(html).not.toMatch(/>Record return</);
  });

  it("does not turn an observed tap or a guest interval into inventory or inferred yield", () => {
    const guest = tapIntervalWorkflow({ sku_id: null, not_in_inventory: false });
    expect(guest.attention).toEqual(["guest_yield_unavailable"]);
    expect(action(guest, "swap_keg")?.blockedBy).toBe("incoming_guest_identity_required");
    const board = supplyWorkflow("list_open_taps", [{ sku_id: "own", not_in_inventory: true }, { sku_id: null, not_in_inventory: false }]);
    expect(board?.attention).toEqual(["tap_stock_missing", "guest_yield_unavailable"]);
    expect(action(board, "kick_keg")?.blockedBy).toBe("select_open_tap");
    expect(board?.recovery).toContain("removes one keg from stock");
    expect(action(supplyWorkflow("list_open_taps", []), "kick_keg")).toBeUndefined();
    expect(supplyWorkflow("get_keg_report", { activePools: 1, bySize: [], customers: [], mismatches: [], shortages: [] })?.state).toBe("no_kegs_recorded");
  });

  it("uses saved correction eligibility rather than assuming the newest visible receipt is correctable", () => {
    expect(taproomCountWorkflow({ correction_eligible: true }).state).toBe("count_correctable");
    expect(taproomCountWorkflow({ correction_eligible: false, corrected_at: null }).actions?.[0].blockedBy).toBe("count_not_eligible");
    expect(taproomCountWorkflow({ correction_eligible: false, corrected_at: "2026-12-10" }).actions?.[0].blockedBy).toBe("count_already_corrected");
    const html = renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, roles: ["admin"], receipt: { ...weeklyCount.receipt!, canCorrect: false } }, draft: null }));
    expect(html).toContain("Only the latest eligible count can be corrected once");
    expect(html).not.toMatch(/>Correct count</);
  });

  it("keeps missing POS coverage advisory and distinguishes an observed zero from missing expectation", () => {
    const missing = taproomExpectationWorkflow({ expected_bbl: null, reason: "missing_baseline" });
    expect(missing.state).toBe("expectation_unavailable");
    expect(missing.recovery).toContain("Physical counting can continue");
    expect(taproomExpectationWorkflow({ expected_bbl: 0, reason: null, coverage_complete: true }).state).toBe("comparable");
    expect(taproomExpectationWorkflow({ expected_bbl: 1, reason: "incomplete_pos_coverage", coverage_complete: false, unmapped_lines: 1 })).toMatchObject({ state: "partial_comparison", attention: ["incomplete_pos_coverage", "unmapped_pos_lines"] });
    expect(action(supplyWorkflow("get_taproom_count_snapshot", { lines: [{ qty_before: 0 }] }), "record_taproom_count")?.blockedBy).toBe("explicit_bucket_counts_required");
    expect(action(supplyWorkflow("get_taproom_count_snapshot", { lines: [] }), "record_taproom_count")?.blockedBy).toBeUndefined();
  });

  it("labels a nonzero expected total as partial when POS coverage is incomplete", () => {
    const projection = { ...(weeklyCount.draft!.projection as object), expected_bbl: 1.5, reason: "incomplete_pos_coverage", coverage_complete: false, unmapped_lines: 0 };
    const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, {
      state: { ...weeklyCount.draft!, projection }, roles: weeklyCount.roles, lotLabels: weeklyCount.lotLabels, timeZone: weeklyCount.timeZone,
    }));
    expect(html).toContain("Expected total");
    expect(html).toContain("POS sales data covers only part of this period");
    expect(taproomExpectationWorkflow({ expected_bbl: 1, coverage_complete: false })).toMatchObject({
      state: "partial_comparison", attention: ["incomplete_pos_coverage"], recovery: expect.stringContaining("only part"),
    });
    expect(taproomExpectationWorkflow({ expected_bbl: 1, unmapped_lines: 2 }).recovery).toContain("Some POS items still need mapping");
    expect(supplyWorkflow("get_taproom_variance", { reason: "missing_baseline", periods: [] })?.recovery).toContain("Save physical counts");
  });
});

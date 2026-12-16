import type { WorkflowDecision } from "@/lib/mgr/workflow";
import { canReverseMovement, type InventoryMovement } from "./inventory-detail-view";
import { OPEN_PO_STATUSES, receiveMode } from "./receive-po-view";
import type { ReceiptSnapshot } from "./receipt-view";
import type { MaterialCountPreview } from "./cycle-count-view";
import { varianceReason } from "./taproom-variance-view";
import type { KegReport } from "./keg-report-view";
import type { TapInterval } from "./tap-board-state";

type PurchaseOrder = {
  status: string;
  lines: { qty_open: number }[];
  receipts: ReceiptSnapshot[];
  correction_receipt?: { id: string } | null;
};

/** A posted receipt is corrected through its latest revision, never by cancelling its PO. */
export function receiptCorrectionIssue(status: string, receipt: Pick<ReceiptSnapshot, "corrected_by_receipt_id">) {
  if (receipt.corrected_by_receipt_id) return { blockedBy: "receipt_superseded", recovery: "Open the corrected receipt to make another correction." };
  if (status === "cancelled") return { blockedBy: "purchase_order_cancelled", recovery: "A cancelled purchase order cannot receive a receipt correction." };
  return undefined;
}

function receiptCorrectionDecision(issue: ReturnType<typeof receiptCorrectionIssue>): WorkflowDecision {
  return {
    state: issue?.blockedBy ?? "receipt_correctable",
    actions: [{ command: "correct_purchase_receipt", label: "Correct receipt", ...(issue ? { blockedBy: issue.blockedBy } : {}) }],
    ...(issue ? { recovery: issue.recovery } : {}),
  };
}

export function receiptCorrectionWorkflow(status: string, receipt: Pick<ReceiptSnapshot, "corrected_by_receipt_id">): WorkflowDecision {
  return receiptCorrectionDecision(receiptCorrectionIssue(status, receipt));
}

/** The correction query selects a revision; later receipts determine whether it is superseded. */
export function purchaseOrderCorrectionIssue(po: PurchaseOrder) {
  const receiptId = po.correction_receipt?.id;
  const replacement = receiptId ? po.receipts.find(receipt => receipt.corrects_receipt_id === receiptId) : undefined;
  return receiptCorrectionIssue(po.status, { corrected_by_receipt_id: replacement?.id ?? null });
}

export function purchaseOrderClosure(status: string, receiptCount: number): "short" | "cancel" | undefined {
  if (!(OPEN_PO_STATUSES as readonly string[]).includes(status)) return undefined;
  return receiptCount ? "short" : "cancel";
}

/** Lifecycle verbs depend on the document and effective receipts, not just its displayed status. */
export function purchaseOrderWorkflow(po: PurchaseOrder): WorkflowDecision {
  if (po.correction_receipt) return receiptCorrectionDecision(purchaseOrderCorrectionIssue(po));
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  const mode = receiveMode(po.status);
  if (mode === "draft") actions.push({ command: "update_purchase_order", label: "Edit draft" }, { command: "send_purchase_order", label: "Mark sent" });
  if (mode === "receive") actions.push({ command: "receive_purchase_order", label: "Receive purchase order", ...(po.lines.some(line => line.qty_open > 0) ? {} : { blockedBy: "no_open_lines" }) });
  const closure = purchaseOrderClosure(po.status, po.receipts.length);
  if (closure) {
    actions.push(closure === "short" ? { command: "close_purchase_order_short", label: "Close short" } : { command: "cancel_purchase_order", label: "Cancel purchase order" });
  }
  if (po.receipts.some(receipt => !receipt.corrected_by_receipt_id) && po.status !== "cancelled") {
    actions.push({ command: "correct_purchase_receipt", label: "Correct receipt", blockedBy: "select_receipt" });
  }
  return { state: po.status, actions, ...(po.status === "partially_received" ? { attention: ["outstanding_materials"] } : {}) };
}

type Requirement = { short: number; vendor_id: string | null; out_of_reach: boolean };

export function materialRequirementBlocker(row: Requirement): "vendor_required" | "buy_by_passed" | undefined {
  if (!row.vendor_id) return "vendor_required";
  if (row.out_of_reach) return "buy_by_passed";
  return undefined;
}

export function canDraftMaterialRequirement(row: Requirement): boolean {
  return row.short > 0 && materialRequirementBlocker(row) === undefined;
}

/** Planning and automatic drafting use the database's resolved vendor and buy-by verdict. */
export function materialRequirementWorkflow(row: Requirement): WorkflowDecision {
  if (row.short <= 0) return { state: "covered" };
  const attention = [...(!row.vendor_id ? ["vendor_required"] : []), ...(row.out_of_reach ? ["buy_by_passed"] : [])];
  const blockedBy = materialRequirementBlocker(row);
  return {
    state: blockedBy ?? "purchase_required",
    ...(blockedBy ? { attention, recovery: blockedBy === "vendor_required" ? "Set a default vendor or a usable contract for the material." : "Review the needed-by date and supplier lead time; this gap is left off automatic purchase orders." } : {}),
    actions: [{ command: "draft_purchase_order_from_requirements", label: "Draft purchase order", ...(blockedBy ? { blockedBy } : {}) }],
  };
}

/** Available commitment is already net of received and on-order amounts. */
export const contractExhausted = (qtyAvailable: number): boolean => qtyAvailable <= 0;

export function contractWorkflow(qtyAvailable: number): WorkflowDecision {
  return contractExhausted(qtyAvailable) ? { state: "commitment_exhausted", attention: ["no_available_commitment"] } : { state: "commitment_available" };
}

/** Previewed material counts may post unchanged, including all-zero counts and matching stock. */
export function materialCountWorkflow(plan: MaterialCountPreview | null): WorkflowDecision {
  return {
    state: plan ? "count_reviewed" : "preview_required",
    actions: [{ command: "record_material_count", label: "Record count", ...(plan ? {} : { blockedBy: "preview_required" }) }],
    recovery: plan ? "Record the reviewed quantities with this preview revision. If stock changes, preview the count again." : "Enter a material count and preview it before recording.",
  };
}

/** Zero available stock is fully allocated, not an allocation shortfall. */
export const inventoryAvailability = (qty: number) => qty < 0 ? "stock_shortfall" : qty > 0 ? "stock_available" : "no_stock";

/** Physical stock and promiseable stock deliberately have different next reads. */
export function inventoryStockWorkflow(rows: readonly { qty: number | string }[], promiseable = false): WorkflowDecision {
  const negative = rows.some(row => inventoryAvailability(Number(row.qty)) === "stock_shortfall");
  let state = "no_stock";
  if (negative) state = promiseable ? "stock_shortfall" : "negative_stock";
  else if (rows.some(row => Number(row.qty) > 0)) state = "stock_available";
  return {
    state,
    ...(negative ? { attention: [promiseable ? "allocations_exceed_stock" : "negative_on_hand"] } : {}),
    actions: [{ command: promiseable ? "get_on_hand" : "get_atp", label: promiseable ? "Check physical stock" : "Check available to promise" }],
    recovery: promiseable ? "Available to promise is net of open allocations. Check physical stock by location before fulfilling an order." : "Physical on-hand stock does not account for open allocations. Check available to promise before committing stock.",
  };
}

export function inventorySkuWorkflow(active: boolean): WorkflowDecision {
  return {
    state: active ? "active_sku" : "inactive_sku",
    actions: [{ command: "record_movement", label: "Record movement", blockedBy: active ? "movement_details_required" : "inactive_sku" }],
    ...(!active ? { recovery: "Inactive SKUs retain their inventory history but cannot receive a new staff-entered movement." } : {}),
  };
}

/** Missing frozen costs are not a zero valuation for those units. */
export const hasUncostedStock = (uncostedQty: number): boolean => uncostedQty !== 0;

export function inventoryCostWorkflow(uncostedQty: number): WorkflowDecision {
  return hasUncostedStock(uncostedQty) ? {
    state: "inventory_cost_incomplete",
    attention: ["uncosted_stock"],
    recovery: "Inventory value includes only stock with a frozen packaging-close cost; some units have no cost.",
  } : { state: "inventory_cost_complete" };
}

/** The ledger's existing reversal policy stays authoritative for standalone entries. */
export function inventoryMovementWorkflow(movement: Pick<InventoryMovement, "type" | "ref" | "source_movement_id" | "compensates_id" | "reversed_by">): WorkflowDecision {
  let blockedBy: string | undefined;
  if (!canReverseMovement(movement)) {
    if (movement.compensates_id) blockedBy = "compensating_entry";
    else if (movement.reversed_by) blockedBy = "already_reversed";
    else blockedBy = "original_workflow_required";
  }
  return {
    state: blockedBy ?? "movement_reversible",
    actions: [{ command: "reverse_inventory_movement", label: "Reverse movement", ...(blockedBy ? { blockedBy } : {}) }],
    ...(blockedBy ? { recovery: movement.compensates_id ? "Open the original entry to see its correction." : movement.reversed_by ? "Open the existing correction; this movement is already reversed." : "Correct this entry through the original workflow, not by reversing an individual movement." } : {}),
  };
}

type KegEventSetup = { activePools: number; locations?: number };

/** Entry needs an in-service pool and a location; the read alone never chooses the event's bucket. */
export function kegEventSetupIssue({ activePools, locations }: KegEventSetup) {
  if (activePools && locations !== 0) return undefined;
  const missing = [activePools ? null : "a keg pool in service", locations === 0 ? "a location" : null].filter(Boolean);
  return {
    blockedBy: !activePools ? "active_pool_required" : "location_required",
    recovery: `Recording a keg event needs ${missing.join(" and ")}.`,
  };
}

export function kegEventSetupWorkflow(setup: KegEventSetup): WorkflowDecision {
  const issue = kegEventSetupIssue(setup);
  return {
    state: issue ? "keg_setup_required" : "keg_event_details_required",
    actions: [{ command: "record_keg_event", label: "Record keg event", blockedBy: issue?.blockedBy ?? "event_details_required" }],
    ...(issue ? { recovery: issue.recovery } : {}),
  };
}

type KegFleet = { pools: { active: boolean }[]; shortages: { short: number }[] };
export function kegFleetWorkflow(fleet: KegFleet): WorkflowDecision {
  const activePools = fleet.pools.reduce((total, pool) => total + Number(pool.active), 0);
  const setup = kegEventSetupWorkflow({ activePools });
  const active = activePools > 0;
  const shortages = fleet.shortages.some(row => row.short > 0);
  let state = "fleet_ready";
  if (!active) state = "keg_pool_required";
  else if (shortages) state = "shell_shortage";
  return {
    state,
    attention: [...(!active ? ["no_active_keg_pool"] : []), ...(shortages ? ["shell_shortage"] : [])],
    actions: setup.actions,
    ...(setup.recovery ? { recovery: setup.recovery } : {}),
  };
}

export const KEG_DEPOSIT_RECOVERY = "Review the deposit refund and returned-shell records separately; recording one does not record the other.";
export const canReturnKegs = (kegsOut: number) => kegsOut > 0;
export const KEG_RETURN_POOL_RECOVERY = "This keg pool is out of service. Put it back in service on Keg fleet before recording a return.";

/** Deposits and returned shells remain separate ledger facts; never suggest one fixes the other. */
export function kegBalanceWorkflow(rows: readonly { mismatch: boolean; kegs_out: number; pool_active: boolean }[]): WorkflowDecision {
  const mismatch = rows.some(row => row.mismatch);
  const hasReturns = rows.some(row => canReturnKegs(row.kegs_out));
  const activeReturn = rows.some(row => canReturnKegs(row.kegs_out) && row.pool_active);
  let state = "no_kegs_out";
  if (mismatch) state = "deposit_mismatch";
  else if (rows.some(row => row.kegs_out !== 0)) state = "kegs_out";
  return {
    state,
    ...(hasReturns ? { actions: [{ command: "record_keg_event", label: "Record returned shells", blockedBy: activeReturn ? "return_details_required" : "active_pool_required" }] } : {}),
    ...(mismatch ? { attention: ["deposit_mismatch"], recovery: KEG_DEPOSIT_RECOVERY }
      : hasReturns && !activeReturn ? { recovery: KEG_RETURN_POOL_RECOVERY } : {}),
  };
}

export function kegReportState(report: Pick<KegReport, "activePools" | "bySize">): "keg_report" | "no_kegs_recorded" | "keg_pool_required" {
  if (report.bySize.length) return "keg_report";
  return report.activePools ? "no_kegs_recorded" : "keg_pool_required";
}

export function kegReportWorkflow(report: Pick<KegReport, "activePools" | "bySize" | "customers" | "mismatches">): WorkflowDecision {
  return {
    state: kegReportState(report),
    attention: [
      ...(report.customers.some(customer => customer.over_90 > 0) ? ["overdue_kegs"] : []),
      ...(report.mismatches.length ? ["deposit_mismatch"] : []),
    ],
    ...(report.mismatches.length ? { recovery: KEG_DEPOSIT_RECOVERY } : {}),
  };
}

const TAP_INTERVAL_RECOVERY = "Tap, kick and swap record keg intervals without moving inventory. Count physical stock separately.";

/** Tap intervals are observations, never a stock movement or an estimate of guest yield. */
export function tapIntervalWorkflow(tap: Pick<TapInterval, "not_in_inventory" | "sku_id">): WorkflowDecision {
  return {
    state: tap.not_in_inventory ? "tap_stock_missing" : "tap_open",
    attention: [
      ...(tap.not_in_inventory ? ["tap_stock_missing"] : []),
      ...(tap.sku_id === null ? ["guest_yield_unavailable"] : []),
    ],
    actions: [
      { command: "kick_keg", label: "Kick keg", blockedBy: "closing_details_required" },
      { command: "swap_keg", label: "Swap keg", blockedBy: tap.sku_id === null ? "incoming_guest_identity_required" : "closing_details_required" },
    ],
    recovery: TAP_INTERVAL_RECOVERY,
  };
}

/** Trust the database's correction eligibility, which includes downstream stock use. */
export function taproomCountWorkflow(count: { correction_eligible: boolean; corrected_at?: string | null }): WorkflowDecision {
  return {
    state: count.correction_eligible ? "count_correctable" : "saved_count",
    actions: [{ command: "correct_taproom_count", label: "Correct count", ...(count.correction_eligible ? {} : { blockedBy: count.corrected_at ? "count_already_corrected" : "count_not_eligible" }) }],
    ...(!count.correction_eligible ? { recovery: "Only the latest eligible count can be corrected once. Use the current worksheet for a new physical count." } : {}),
  };
}

type TaproomExpectation = { reason?: string | null; expected_bbl: number | null; unmapped_lines?: number; coverage_complete?: boolean };
/** POS expectation is advisory: missing coverage never blocks a physical recount. */
export function taproomExpectationWorkflow(projection: TaproomExpectation): WorkflowDecision {
  const reason = projection.reason ?? (projection.coverage_complete === false && projection.expected_bbl !== null ? "incomplete_pos_coverage" : undefined);
  const attention = [...(reason ? [reason] : []), ...((projection.unmapped_lines ?? 0) > 0 && reason !== "unmapped_pos_lines" ? ["unmapped_pos_lines"] : [])];
  let state = "comparable";
  if (projection.expected_bbl === null) state = "expectation_unavailable";
  else if (attention.length || projection.coverage_complete === false) state = "partial_comparison";
  return {
    state,
    ...(attention.length ? { attention } : {}),
    actions: [{ command: "get_taproom_count_snapshot", label: "Open count worksheet" }],
    ...(attention.length ? { recovery: `${attention.map(varianceReason).join(". ")}. Physical counting can continue without a POS expectation.` } : {}),
  };
}

/** These are successful registered query results, not unvalidated request input.
 * Lists are aggregate, never first-row selection; no query or write runs here. */
export function supplyWorkflow(name: string, data: unknown): WorkflowDecision | undefined {
  if (data === null || typeof data !== "object") return undefined;
  switch (name) {
    case "get_purchase_order": return purchaseOrderWorkflow(data as PurchaseOrder);
    case "list_purchase_orders": {
      const orders = data as { status: string }[];
      const actions: NonNullable<WorkflowDecision["actions"]> = [];
      if (orders.some(order => receiveMode(order.status) === "draft")) {
        actions.push({ command: "send_purchase_order", label: "Mark a draft sent", blockedBy: "select_purchase_order" });
      }
      if (orders.some(order => receiveMode(order.status) === "receive")) {
        actions.push({ command: "receive_purchase_order", label: "Receive purchase order", blockedBy: "select_purchase_order" });
      }
      return {
        state: actions.length ? "purchase_orders_open" : orders.length ? "purchase_orders_closed" : "no_purchase_orders",
        actions,
        ...(orders.some(order => order.status === "partially_received") ? { attention: ["outstanding_materials"] } : {}),
      };
    }
    case "get_material_count_preview": return materialCountWorkflow(data as MaterialCountPreview);
    case "get_on_hand":
    case "get_bin_on_hand": return inventoryStockWorkflow(data as { qty: number | string }[]);
    case "get_atp": return inventoryStockWorkflow(data as { qty: number | string }[], true);
    case "get_inventory_sku": {
      const sku = data as { active: boolean };
      return inventorySkuWorkflow(sku.active);
    }
    case "get_inventory_value": {
      const value = data as { uncosted_qty: number | string };
      return inventoryCostWorkflow(Number(value.uncosted_qty));
    }
    case "get_material_on_hand": {
      const rows = data as { qty: number | string }[];
      return { state: rows.some(row => Number(row.qty) < 0) ? "negative_material_stock" : rows.some(row => Number(row.qty) > 0) ? "materials_on_hand" : "no_material_stock", actions: [{ command: "get_material_count_preview", label: "Preview a material count", blockedBy: "count_details_required" }] };
    }
    case "get_material_requirements": {
      const rows = data as Requirement[];
      const attention = new Set<string>();
      let shortages = false;
      let draftable = false;
      for (const row of rows) {
        if (row.short <= 0) continue;
        shortages = true;
        if (canDraftMaterialRequirement(row)) draftable = true;
        if (!row.vendor_id) attention.add("vendor_required");
        if (row.out_of_reach) attention.add("buy_by_passed");
      }
      return {
        state: shortages ? "material_shortages" : "materials_covered",
        attention: [...attention],
        ...(shortages ? { actions: [{
          command: "draft_purchase_order_from_requirements", label: "Draft purchase orders",
          ...(draftable ? {} : { blockedBy: "no_draftable_requirements" }),
        }] } : {}),
      };
    }
    case "list_vendors_and_contracts": {
      const vendors = data as { contracts: { qty_available: number }[] }[];
      const exhausted = vendors.some(vendor => vendor.contracts.some(contract => contractExhausted(Number(contract.qty_available))));
      return { state: exhausted ? "commitments_need_review" : "supplier_contracts", ...(exhausted ? { attention: ["no_available_commitment"] } : {}) };
    }
    case "list_movements": {
      const { rows, nextCursor } = data as { rows: InventoryMovement[]; nextCursor?: string | null };
      return {
        state: "movement_history",
        actions: [
          ...(rows.some(canReverseMovement) ? [{ command: "reverse_inventory_movement", label: "Reverse a standalone adjustment or loss", blockedBy: "select_movement" }] : []),
          ...(nextCursor ? [{ command: "list_movements", label: "Read the next movement page", blockedBy: "next_cursor_required" }] : []),
        ],
        recovery: "Correct compound movements through the document that created them.",
      };
    }
    case "get_keg_fleet": return kegFleetWorkflow(data as KegFleet);
    case "get_customer_keg_balance": {
      const balance = data as { rows: { mismatch: boolean; kegs_out: number; pool_active: boolean }[] };
      return kegBalanceWorkflow(balance.rows);
    }
    case "get_keg_report": return kegReportWorkflow(data as KegReport);
    case "list_open_taps": {
      const taps = data as TapInterval[];
      const attention = new Set<string>();
      for (const tap of taps) {
        for (const reason of tapIntervalWorkflow(tap).attention ?? []) attention.add(reason);
      }
      return {
        state: taps.length ? "open_taps" : "no_open_taps",
        attention: [...attention],
        actions: [
          { command: "tap_keg", label: "Tap keg", blockedBy: "keg_details_required" },
          ...(taps.length ? [{ command: "kick_keg", label: "Kick keg", blockedBy: "select_open_tap" }, { command: "swap_keg", label: "Swap keg", blockedBy: "select_open_tap" }] : []),
        ],
        recovery: TAP_INTERVAL_RECOVERY,
      };
    }
    case "get_taproom_count": return taproomCountWorkflow(data as { correction_eligible: boolean; corrected_at: string | null });
    case "get_taproom_count_snapshot": {
      const snapshot = data as { lines: unknown[] };
      return { state: "count_prepared", actions: [{ command: "record_taproom_count", label: "Record count", ...(snapshot.lines.length ? { blockedBy: "explicit_bucket_counts_required" } : {}) }], recovery: "Count every bucket explicitly, including zero. A partial keg counts as one until gone." };
    }
    case "get_taproom_draft_projection": return taproomExpectationWorkflow(data as TaproomExpectation);
    case "get_taproom_variance": {
      const report = data as { reason: string | null; periods: { reason: string | null; expected_bbl: number | null; unmapped_lines: number; coverage_complete: boolean }[] };
      const attention = [...new Set(report.periods.flatMap(period => taproomExpectationWorkflow(period).attention ?? []))];
      return {
        state: report.periods.length ? "taproom_variance" : "no_comparison_periods",
        attention,
        actions: [{ command: "get_taproom_count_snapshot", label: "Open count worksheet" }],
        ...(!report.periods.length ? { recovery: "Save physical counts to establish completed comparison periods. Physical counting can continue without a POS expectation." } : {}),
      };
    }
    default: return undefined;
  }
}

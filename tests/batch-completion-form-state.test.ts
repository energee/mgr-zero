import { readFileSync } from "node:fs";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BatchCompletionView, type BatchCompletionPreview } from "@/components/mgr/views/batch-completion";
import { canCloseBatchCompletion, isCurrentBatchCompletionReview, batchCompletionAcknowledgement } from "@/lib/mgr/batch-completion-state";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";

function completionSubmit(node: ReactNode): { disabled?: boolean; reason?: string | null } | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = completionSubmit(child);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode; disabled?: boolean; reason?: string | null }>(node)) return undefined;
  return node.type === IrreversibleSubmit ? node.props : completionSubmit(node.props.children);
}

describe("batch completion form attempt ownership", () => {
  it("#1401 announces a saved completion neutrally", () => {
    const view = BatchCompletionView({
      batches: [], open: true, onOpenChange: () => {}, batchId: "", preview: null, phase: "saved", error: null,
      confirmInTank: false, onConfirmInTank: () => {}, emptiedOn: "2026-12-12", onEmptiedOn: () => {}, onReview: () => {}, onSubmit: () => {},
    });
    function status(node: ReactNode): ReactNode {
      if (Array.isArray(node)) return node.map(status);
      if (!isValidElement<{ role?: string; children?: ReactNode }>(node)) return null;
      return node.props.role === "status" ? node : status(node.props.children);
    }
    const html = renderToStaticMarkup(status(view));
    expect(html).toContain('role="status"');
    expect(html).toContain("Batch completed and saved.");
    expect(html).not.toContain("text-warning-foreground");
  });

  it("renders a recovered pre-upgrade receipt without asking to acknowledge saved tank metadata", () => {
    const legacyReceipt = {
      batchId: "batch", closedAt: "2026-10-12T00:00:00Z", baselineBbl: 10,
      packagedBbl: 9.5, attributedBbl: 0, residualBbl: 0.5, thresholdBbl: 0.05, adjustmentId: "adjustment",
    } as BatchCompletionPreview;
    expect(() => BatchCompletionView({
      batches: [{ id: "batch", label: "Batch" }], open: true, onOpenChange: () => {},
      batchId: "batch", preview: legacyReceipt, phase: "saved", error: null,
      confirmInTank: false, onConfirmInTank: () => {}, emptiedOn: "2026-12-12", onEmptiedOn: () => {}, onReview: () => {}, onSubmit: () => {},
    })).not.toThrow();
  });
  it("names the exact beer and tanks being acknowledged at the threshold", () => {
    expect(batchCompletionAcknowledgement({ inTankRequiresConfirmation: true, inTank: [{ vesselName: "FV-2", bbl: 3.2 }] })).toBe("Write off 3.2 bbl in FV-2 as loss");
    expect(batchCompletionAcknowledgement({ inTankRequiresConfirmation: true, inTank: [{ vesselName: "BT-1", bbl: 0.03 }, { vesselName: "FV-2", bbl: 0.02 }] })).toBe("Write off 0.03 bbl in BT-1 and 0.02 bbl in FV-2 as loss");
    expect(batchCompletionAcknowledgement({ inTankRequiresConfirmation: false, inTank: [{ vesselName: "FV-2", bbl: 0.04 }] })).toBeNull();
    expect(batchCompletionAcknowledgement({})).toBeNull();
  });
  it("withholds completion and explains review after a preview fails or belongs to another batch", () => {
    const stale: BatchCompletionPreview = {
      batchId: "other", closedAt: null, baselineBbl: 10, packagedBbl: 9.5,
      attributedBbl: 0, residualBbl: 0.5, thresholdBbl: 0.05, adjustmentId: null, today: "2026-12-12",
      inTankBbl: 0.5, inTankRequiresConfirmation: true, inTank: [],
    };
    for (const preview of [null, stale]) {
      const view = BatchCompletionView({
        batches: [{ id: "selected", label: "Selected batch" }], open: true, onOpenChange: () => {},
        batchId: "selected", preview, phase: "ready", error: null,
        confirmInTank: true, onConfirmInTank: () => {}, emptiedOn: "2026-12-12", onEmptiedOn: () => {}, onReview: () => {}, onSubmit: () => {},
      });
      expect(completionSubmit(view)).toMatchObject({ disabled: true, reason: expect.stringContaining("a current completion preview") });
    }
  });

  it("requires acknowledgement of the reviewed tank loss even when a preview has loaded", () => {
    const preview: BatchCompletionPreview = {
      batchId: "batch", closedAt: null, baselineBbl: 10, packagedBbl: 9.5,
      attributedBbl: 0, residualBbl: 0.5, thresholdBbl: 0.05, adjustmentId: null, today: "2026-12-12",
      inTankBbl: 0.5, inTankRequiresConfirmation: true,
      inTank: [{ occupancyId: "stay", vesselId: "tank", vesselName: "FV1", bbl: 0.5 }],
    };
    const view = (confirmed: boolean) => BatchCompletionView({
      batches: [{ id: "batch", label: "Batch" }], open: true, onOpenChange: () => {},
      batchId: "batch", preview, phase: "ready", error: null,
      confirmInTank: confirmed, onConfirmInTank: () => {}, emptiedOn: "2026-12-12", onEmptiedOn: () => {}, onReview: () => {}, onSubmit: () => {},
    });
    expect(completionSubmit(view(false))?.reason).toContain("Write off 0.5 bbl in FV1 as loss");
    expect(completionSubmit(view(true))?.reason).toBeNull();
  });

  it("asks for the day the tanks were emptied until the completion saves", () => {
    const preview: BatchCompletionPreview = {
      batchId: "batch", closedAt: null, baselineBbl: 10, packagedBbl: 9.5,
      attributedBbl: 0, residualBbl: 0.5, thresholdBbl: 0.05, adjustmentId: null, today: "2026-12-12",
      inTankBbl: 0, inTankRequiresConfirmation: false, inTank: [],
    };
    const view = (emptiedOn: string, phase: "ready" | "saved" = "ready") => BatchCompletionView({
      batches: [{ id: "batch", label: "Batch" }], open: true, onOpenChange: () => {},
      batchId: "batch", preview, phase, error: null,
      confirmInTank: false, onConfirmInTank: () => {}, emptiedOn, onEmptiedOn: () => {}, onReview: () => {}, onSubmit: () => {},
    });
    const field = (node: ReactNode): Record<string, unknown> | undefined => {
      if (Array.isArray(node)) return node.map(field).find(Boolean);
      if (!isValidElement<{ children?: ReactNode; label?: string }>(node)) return undefined;
      return node.props.label === "Emptied on" ? node.props : field(node.props.children);
    };
    expect(field(view("2026-12-09"))).toMatchObject({ value: "2026-12-09", max: "2026-12-12", required: true });
    // The date decides which report the loss lands in, and a completion cannot be undone.
    const caution = "Closes this batch’s tanks and reports any loss on this day. This cannot be undone.";
    expect(JSON.stringify(view("2026-12-09"))).toContain(caution);
    expect(JSON.stringify(view("2026-12-09", "saved"))).not.toContain(caution);
    expect(completionSubmit(view(""))?.reason).toBe("Still needed: an emptied date.");
    expect(completionSubmit(view("2026-12-09"))?.reason).toBeNull();
    expect(field(view("2026-12-09", "saved"))).toBeUndefined();
  });

  it("keeps an in-flight or unknown command open so its exact request can be recovered", () => {
    expect(canCloseBatchCompletion("submitting")).toBe(false);
    expect(canCloseBatchCompletion("unknown")).toBe(false);
    expect(canCloseBatchCompletion("ready")).toBe(true);
    expect(canCloseBatchCompletion("saved")).toBe(true);
  });

  it("accepts a preview only for the latest request and selected batch", () => {
    expect(isCurrentBatchCompletionReview(2, 2, "batch-b", "batch-b")).toBe(true);
    expect(isCurrentBatchCompletionReview(1, 2, "batch-a", "batch-b")).toBe(false);
    expect(isCurrentBatchCompletionReview(2, 2, "batch-a", "batch-b")).toBe(false);
  });

  it("#1480 refreshes the page behind the dialog as soon as completion saves, keeping the receipt's batch listed", () => {
    const form = readFileSync("app/(app)/cellar/batch-completion-form.tsx", "utf8");
    expect(form).toMatch(/setPhase\("saved"\);\s*router\.refresh\(\);/);
    expect(form).toMatch(/batches=\{open \? listed : batches\}/);
  });
});

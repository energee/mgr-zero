import { describe, expect, it } from "vitest";
import { qboInvoicePresentation, qboMappingVersion, qboPushConfirmation } from "@/lib/mgr/qbo-ui";

describe("QuickBooks invoice presentation", () => {
  it("keeps an uncertain push on its exact retry", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pending", localPaidCents: 0, hasPendingPush: true }))
      .toEqual({ detail: "push result unknown · retry uses the same request", actions: ["retry"] });
  });

  it.each(["invoice", "credit_memo"] as const)("keeps exact retry ahead of changed mappings for a %s", kind => {
    for (const syncStatus of ["pending", "push_failed"] as const) {
      expect(qboInvoicePresentation({ kind, roles: ["sales"], connected: true, syncStatus, localPaidCents: 0, hasPendingPush: true, missingMappings: true, canFixMappings: false }))
        .toEqual({ detail: "push result unknown · retry uses the same request", actions: ["retry"] });
    }
  });

  it.each(["invoice", "credit_memo"] as const)("offers one mapping action before a new or corrected %s", kind => {
    for (const syncStatus of ["pending", "push_failed"] as const) {
      expect(qboInvoicePresentation({ kind, roles: ["sales"], connected: true, syncStatus, localPaidCents: 0, missingMappings: true }).actions)
        .toEqual(["fix_mapping"]);
    }
  });

  it("shows Sales guidance rather than a repair action when only Admin can fix the missing items", () => {
    expect(qboInvoicePresentation({ kind: "credit_memo", roles: ["sales"], connected: true, syncStatus: "pending", localPaidCents: 0, missingMappings: true, canFixMappings: false }))
      .toEqual({ detail: "mapping required before push", actions: [], showMappings: true });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pending", localPaidCents: 0, missingMappings: true, canFixMappings: true }).actions)
      .toEqual(["fix_mapping"]);
  });

  it("does not offer recreation until today's mappings are complete", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["admin"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "deleted", missingMappings: true }).actions)
      .toEqual(["fix_mapping", "write_off"]);
  });

  it("keeps a deleted document's unfinished recreation on exact retry, never a second recreation", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["admin"], connected: true, syncStatus: "pending", remoteState: "deleted", localPaidCents: 0, hasPendingPush: true, missingMappings: true }))
      .toEqual({ detail: "push result unknown · retry uses the same request", actions: ["retry"] });
    expect(qboInvoicePresentation({ kind: "credit_memo", roles: ["sales"], connected: false, syncStatus: "push_failed", localPaidCents: 0, hasPendingPush: true, missingMappings: true }))
      .toEqual({ detail: "push result unknown · reconnect QuickBooks to retry the exact saved request", actions: [] });
  });

  // An outage and a conflict leave the same state, so the text claims neither.
  it("says only that nothing was sent, suggests the retry first, and offers Start over to an Admin only", () => {
    const stuck = { kind: "invoice", connected: true, syncStatus: "pending", localPaidCents: 0, hasPendingPush: true, pushNeverSent: true } as const;
    expect(qboInvoicePresentation({ ...stuck, roles: ["admin"] }))
      .toEqual({ detail: "nothing was sent to QuickBooks · retry first · if that reports a conflict, start over", actions: ["retry", "start_over"] });
    expect(qboInvoicePresentation({ ...stuck, roles: ["sales"] }))
      .toEqual({ detail: "nothing was sent to QuickBooks · retry first · if that reports a conflict, an Admin can start over", actions: ["retry"] });
    expect(qboInvoicePresentation({ ...stuck, roles: ["warehouse"], connected: false }))
      .toEqual({ detail: "nothing was sent to QuickBooks · Admin or Sales can retry", actions: [] });
    expect(qboInvoicePresentation({ ...stuck, roles: ["admin"], connected: false }))
      .toEqual({ detail: "nothing was sent to QuickBooks · reconnect QuickBooks to continue", actions: [] });
  });

  it("requires a corrected attempt after a definitive mapping failure", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "push_failed", localPaidCents: 0, syncError: "QuickBooks item mapping required" }))
      .toEqual({ detail: "push failed · QuickBooks item mapping required", actions: ["fix_mapping", "corrected_push"] });
  });

  it("offers a new push only for a remotely deleted invoice", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["admin"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "deleted" }))
      .toEqual({ detail: "deleted in QuickBooks", actions: ["repush", "write_off"] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["admin"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "voided" }))
      .toEqual({ detail: "voided in QuickBooks · not paid", actions: ["write_off"] });
  });

  it("never offers invoice write-off for a credit memo", () => {
    expect(qboInvoicePresentation({ kind: "credit_memo", roles: ["admin"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "deleted" }))
      .toEqual({ detail: "deleted in QuickBooks", actions: ["repush"] });
    expect(qboInvoicePresentation({ kind: "credit_memo", roles: ["admin"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "voided" }))
      .toEqual({ detail: "voided in QuickBooks · not paid", actions: [] });
  });

  it("does not expose financial actions to Warehouse", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["warehouse"], connected: true, syncStatus: "pending", localPaidCents: 0 }))
      .toEqual({ detail: "not pushed", actions: [] });
  });

  it.each([
    [0, 10000, "credit balance in QuickBooks · $5.00"],
    [6000, 10000, "credit balance in QuickBooks · $5.00 · $60.00 cash received"],
    [0, null, "credit balance in QuickBooks · $5.00"],
  ] as const)("shows an invoice credit instead of money due with %s cash and %s total", (cashCollectedCents, totalCents, detail) => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pushed",
      localPaidCents: 0, remoteState: "live", totalCents, balanceCents: -500, cashCollectedCents }))
      .toEqual({ detail, actions: [] });
  });

  it("distinguishes a partial payment from a merely pushed invoice", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "live", totalCents: 10000, balanceCents: 4000, cashCollectedCents: 6000 }))
      .toEqual({ detail: "partially paid in QuickBooks · $60.00 cash received · $40.00 due", actions: [] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "live", totalCents: 10000, balanceCents: 4000, cashCollectedCents: 0 }))
      .toEqual({ detail: "$40.00 due in QuickBooks · no cash payment recorded", actions: [] });
  });

  it("calls a zero-balance invoice paid only with positive cash evidence", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "live", balanceCents: 0, cashCollectedCents: 0 }))
      .toEqual({ detail: "settled in QuickBooks · no cash payment recorded", actions: [] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "live", balanceCents: 0, cashCollectedCents: 4000 }))
      .toEqual({ detail: "settled in QuickBooks · $40.00 cash received", actions: [] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pushed", localPaidCents: 0, remoteState: "live", totalCents: 10000, balanceCents: 0, cashCollectedCents: 10000 }))
      .toEqual({ detail: "paid in QuickBooks", actions: [], paidStatusShown: true });
  });

  it("keeps stored invoice status and local write-off available after disconnect", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["admin"], connected: false, syncStatus: "pushed", localPaidCents: 0, remoteState: "deleted" }))
      .toEqual({ detail: "deleted in QuickBooks", actions: ["write_off"] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["admin"], connected: false, syncStatus: "pushed", localPaidCents: 0, remoteState: "voided" }))
      .toEqual({ detail: "voided in QuickBooks · not paid", actions: ["write_off"] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: false, syncStatus: "pushed", localPaidCents: 0, remoteState: "live", accountantDrift: true }))
      .toEqual({ detail: "edited in QuickBooks · review there", actions: [] });
  });

  it("offers no QuickBooks push to any role while MGR holds an unvoided payment", () => {
    for (const roles of [["admin"], ["sales"], ["warehouse"]] as const) {
      // Push, corrected push and exact retry, in that order.
      for (const state of [{ syncStatus: "pending" }, { syncStatus: "push_failed" }, { syncStatus: "pending", hasPendingPush: true }] as const) {
        expect(qboInvoicePresentation({ kind: "invoice", roles, connected: true, ...state, localPaidCents: 2500 }))
          .toEqual({ detail: "Payments recorded in MGR · not sent to QuickBooks", actions: [] });
      }
    }
  });

  it.each([
    ["has an unvoided MGR payment", { creditedSalePaid: true }, "Payments recorded in MGR for the credited sale · not sent to QuickBooks"],
    ["was written off, voided or deleted", { creditedSaleClosed: true }, "The credited sale was written off, voided or deleted · not sent to QuickBooks"],
  ] as const)("offers no new push of a credit memo whose sale %s", (_sale, block, detail) => {
    const memo = { kind: "credit_memo", roles: ["admin"], connected: true, localPaidCents: 0, ...block } as const;
    for (const state of [{ syncStatus: "pending" }, { syncStatus: "pending", missingMappings: true }, { syncStatus: "push_failed" }, { syncStatus: "pushed", remoteState: "deleted" }] as const) {
      expect(qboInvoicePresentation({ ...memo, ...state }))
        .toEqual({ detail, actions: [] });
    }
    // A pending push may already be in QuickBooks, so its exact retry stays; a memo already there reads as pushed.
    expect(qboInvoicePresentation({ ...memo, syncStatus: "pending", hasPendingPush: true }).actions).toEqual(["retry"]);
    expect(qboInvoicePresentation({ ...memo, syncStatus: "pushed" })).toEqual({ detail: "pushed to QuickBooks", actions: [] });
  });

  it("returns today's push actions once every MGR payment is voided (Q8)", () => {
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "pending", localPaidCents: 0 }))
      .toEqual({ detail: "ready to push", actions: ["push"] });
    expect(qboInvoicePresentation({ kind: "invoice", roles: ["sales"], connected: true, syncStatus: "push_failed", localPaidCents: 0 }))
      .toEqual({ detail: "push failed", actions: ["fix_mapping", "corrected_push"] });
  });

  it("names every remote-create confirmation and preserves exact-retry language", () => {
    for (const action of ["push", "retry", "corrected_push", "repush"] as const) {
      const confirmation = qboPushConfirmation(action, "INV-0042");
      expect(confirmation.title).toContain("INV-0042");
      expect(confirmation.confirmLabel).toMatch(/^Confirm/);
    }
    expect(qboPushConfirmation("retry", "INV-0042").detail).toMatch(/exact saved request/i);
  });

  it("changes a mapping form's version when the saved server value changes or clears", () => {
    expect(qboMappingVersion(null)).not.toBe(qboMappingVersion("QB-42"));
    expect(qboMappingVersion("QB-42")).not.toBe(qboMappingVersion(null));
  });
});

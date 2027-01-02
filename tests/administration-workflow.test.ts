import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  administrationWorkflow, brandSellingWorkflow, brewerySelectionWorkflow, customerSetupWorkflow,
  firstRunWorkflow, importOutcomeWorkflow, membershipWorkflow, permissionDeniedWorkflow,
} from "@/lib/mgr/administration-workflow";
import { toCustomerViewProps } from "@/lib/mgr/customer-view";
import { CustomerView } from "@/components/mgr/views/customer";
import { customerRidgeline } from "./fixtures/customers";
import { PortalFulfillmentView } from "@/components/mgr/views/portal-fulfillment";
import { AccountInvitationsView } from "@/components/mgr/views/account-invitations";
import { ImportView } from "@/components/mgr/views/import";
import { importPreview } from "./fixtures/import";

const workflow = administrationWorkflow;

describe("proposal outcomes", () => {
  it("does not treat approved as committed or offer a second write while the outcome is unknown", () => {
    const result = workflow("get_proposal_status", { status: "approved", command: "create_location", failure: "private failure" })!;
    expect(result.state).toBe("approved");
    expect(result.attention).toContain("proposal_outcome_unknown");
    expect(result.actions).toEqual([{ command: "get_proposal_status", label: "Check approval status" }]);
    expect(result.recovery).toContain("Check the record before trying again");
    expect(JSON.stringify(result)).not.toContain("private failure");
    expect(JSON.stringify(result)).not.toContain("create_location");
    expect(workflow("get_proposal_status", { status: "committed" })?.state).toBe("committed");
  });

  it.each(["failed", "expired", "declined", "committed"])("does not suggest approving or replaying a %s proposal", status => {
    expect(workflow("get_proposal_status", { status })?.actions).toBeUndefined();
  });

  it("waits for human consent on a pending proposal and preserves an unknown state", () => {
    expect(workflow("get_proposal_status", { status: "pending" })?.attention).toContain("human_approval_required");
    expect(workflow("get_proposal_status", { status: "new_future_status" })).toBeUndefined();
  });
});

describe("entry and tenant boundaries", () => {
  it("keeps staff and portal membership separate and gives signed-out accounts no membership access", () => {
    expect(membershipWorkflow({ signedIn: false, hasStaff: true, hasCustomer: true }).state).toBe("sign_in_required");
    expect(membershipWorkflow({ signedIn: true, hasStaff: true, hasCustomer: true }).state).toBe("staff_access");
    expect(membershipWorkflow({ signedIn: true, hasStaff: false, hasCustomer: true }).state).toBe("customer_access");
    expect(membershipWorkflow({ signedIn: true, hasStaff: false, hasCustomer: false }).attention).toContain("membership_required");
  });

  it("requires an explicit brewery selection and does not infer a customer membership from a staff list", () => {
    expect(brewerySelectionWorkflow([]).state).toBe("no_staff_breweries");
    expect(brewerySelectionWorkflow([{ agentsEnabled: false }]).state).toBe("agent_access_disabled");
    const selected = workflow("list_my_agent_breweries", [{ id: "not-selected", agentsEnabled: true }])!;
    expect(selected.state).toBe("brewery_selection_required");
    expect(JSON.stringify(selected)).not.toContain("not-selected");
  });

  it("keeps consent invitations distinct from invited staff who have not signed in", () => {
    expect(workflow("list_my_invitations", [{ id: "invite" }])?.attention).toContain("invitation_acceptance_required");
    expect(workflow("list_pending_invitations", [{ id: "invite", expired: false }])).toMatchObject({ state: "staff_invitations_pending", attention: ["invitation_acceptance_required"] });
    // An expired invitation cannot be accepted, so the next step is the inviter's (#2782).
    const expired = workflow("list_pending_invitations", [{ id: "invite", expired: true }]);
    expect(expired).toMatchObject({ state: "staff_invitations_pending", attention: ["invitation_expired"] });
    expect(expired?.recovery).toContain("cannot be accepted");
    expect(workflow("list_pending_invitations", [{ expired: true }, { expired: false }])?.attention).toEqual(["invitation_acceptance_required", "invitation_expired"]);
    expect(workflow("list_team_members", [{ invited: true }])?.attention).toContain("staff_first_sign_in_pending");
    expect(workflow("list_team_members", [{ invited: false }])?.attention).toBeUndefined();
    const html = renderToStaticMarkup(createElement(AccountInvitationsView, { invitations: [] }));
    expect(html).toContain("Ask the brewery for a new invitation if yours expired");
    expect(html).not.toContain("Accept invitation");
  });

  it("describes the existing admin recovery without suggesting a role change to an unauthorized person", () => {
    const denied = permissionDeniedWorkflow(["admin", "sales"]);
    expect(denied.state).toBe("permission_denied");
    expect(denied.recovery).toContain("An admin can change your role");
    expect(denied.actions).toBeUndefined();
  });
});

describe("setup facts and missing guards", () => {
  it("finishes setup with a brand and location, without making optional staff or stock a blocker", () => {
    expect(firstRunWorkflow({ hasLocation: true, hasBrand: true }).state).toBe("setup_complete");
    expect(workflow("get_first_run_state", { hasLocation: true, hasBrand: true, hasStaff: false, hasMovement: false })?.state).toBe("setup_complete");
    expect(firstRunWorkflow({ hasLocation: true, hasBrand: false }).attention).toEqual(["brand_required"]);
    expect(workflow("get_first_run_state", { hasLocation: true })).toBeUndefined();
  });

  it("shares the missing delivery-address explanation without mistaking false usage for complete delete eligibility", () => {
    const result = workflow("get_customer", { customer: { id: "customer" }, shipTos: [], inUse: false })!;
    const model = toCustomerViewProps({ ...customerRidgeline, shipTos: [] });
    expect(result.attention).toEqual(["ship_to_required"]);
    expect(model.setupReason).toBe(result.recovery);
    // A role with no Add ship-to control is not told to add one.
    expect(renderToStaticMarkup(createElement(CustomerView, { model, detail: { shipTos: [] } }))).not.toContain(result.recovery!);
    expect(renderToStaticMarkup(createElement(CustomerView, { model, detail: { shipTos: [], addShipTo: "Add ship-to" } }))).toContain(result.recovery!);
    expect(result.actions?.find(action => action.command === "delete_customer")).toBeUndefined();
    expect(customerSetupWorkflow({ shipTos: [], inUse: true }).actions).toContainEqual({ command: "delete_customer", label: "Delete customer", blockedBy: "customer_in_use" });
    expect(customerSetupWorkflow({ shipTos: [{}] }).attention).toEqual([]);
  });

  it("does not mistake saved inactive packages or a missing price group for selling readiness", () => {
    expect(brandSellingWorkflow({ price_group_id: null, skus: [{ active: false }], pours: [] }).attention)
      .toEqual(["price_group_required", "selling_format_required"]);
    expect(brandSellingWorkflow({ price_group_id: "group", skus: [], pours: [{}] }).attention).toEqual([]);
    expect(brandSellingWorkflow({}).attention).toEqual([]);
    expect(brandSellingWorkflow({ price_group_id: "group", skus: [{ active: true }], pours: [] }).state).not.toBe("ready_to_sell");
  });

  it("summarizes a catalog list without selecting its first brand or emitting per-record mutations", () => {
    const result = workflow("list_brands", [
      { id: "first-brand", price_group_id: "group", skus: [{ active: true }], pours: [] },
      { id: "second-brand", price_group_id: null, skus: [], pours: [] },
    ])!;
    expect(result.attention).toEqual(["price_group_required", "selling_format_required"]);
    expect(result.actions?.map(action => action.command)).toEqual(["list_price_groups", "list_formats"]);
    expect(JSON.stringify(result)).not.toContain("first-brand");
    expect(workflow("list_brands", [])?.state).toBe("no_matching_brands");
  });

  it("explains an unset portal warehouse in Settings without guessing that a known id still has Warehouse use", () => {
    expect(workflow("get_brewery", {})?.state).toBeUndefined();
    expect(workflow("get_brewery", { portal_fulfillment_location_id: null })?.attention).toContain("portal_fulfillment_source_required");
    expect(workflow("get_brewery", { portal_fulfillment_location_id: "warehouse" })?.actions).toBeUndefined();
    const html = renderToStaticMarkup(createElement(PortalFulfillmentView, { locations: [], currentId: null }));
    expect(html).toContain("Choose a portal fulfillment warehouse");
    expect(html).toContain("No location has Warehouse in its Uses");
  });

  it("uses the existing format-composition policy instead of converting a fixed-volume or child format", () => {
    const action = (bbl: string | null, usedAsChild: boolean) => workflow("get_format_composition", {
      format: { basis: "packaged", bbl_per_unit: bbl }, components: [], usedAsChild,
    })?.actions?.find(candidate => candidate.command === "replace_format_components");
    expect(action(null, false)?.blockedBy).toBeUndefined();
    expect(action("0.5", false)?.blockedBy).toBe("format_volume_already_set");
    expect(action(null, true)?.blockedBy).toBe("format_used_as_component");
    expect(workflow("get_format_composition", { format: { basis: "poured" }, components: [], usedAsChild: false })?.state).toBe("poured_format");
  });

  it("does not equate portal email presence with a message being sent", () => {
    expect(workflow("count_customers_missing_portal_email", 2)?.attention).toContain("portal_login_email_required");
    expect(workflow("count_customers_missing_portal_email", 0)?.state).toBe("no_missing_portal_emails");
    expect(workflow("list_customer_users", [{ email: "buyer@example.com" }])?.recovery).toContain("not proof of delivery or sending");
    expect(workflow("list_customer_users", [])?.state).toBe("portal_email_missing");
  });

  it("declines unknown queries and absent record payloads without inventing setup facts", () => {
    expect(workflow("unrelated_query", { status: "pending" })).toBeUndefined();
    expect(workflow("get_customer", { shipTos: [] })).toBeUndefined();
    expect(workflow("get_proposal_status", null)).toBeUndefined();
  });
});

describe("CSV batch outcomes", () => {
  it("keeps unresolved retries on the same batch and keeps committed rows out of correction batches", () => {
    expect(importOutcomeWorkflow(null).state).toBe("import_outcome_unknown");
    const result = { committed: 1, blocked: 1, outcomes: [{ row: 1, status: "committed" as const }, { row: 2, status: "blocked" as const, error: "Missing channel" }] };
    expect(importOutcomeWorkflow(result).state).toBe("import_partially_committed");
    const html = renderToStaticMarkup(createElement(ImportView, { model: { ...importPreview, step: 3, result, batchId: "batch" } }));
    expect(html).toContain("Correct blocked rows in a new batch");
    expect(html).toContain("Rows already imported must not be imported again");
    expect(html).not.toContain("Retry same batch");
    expect(importOutcomeWorkflow({ committed: 0, blocked: 1, outcomes: [] }).state).toBe("import_blocked");
    expect(importOutcomeWorkflow({ committed: 2, blocked: 0, outcomes: [] }).state).toBe("import_committed");
  });
});

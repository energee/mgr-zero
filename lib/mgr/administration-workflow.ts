import type { WorkflowDecision } from "@/lib/mgr/workflow";
import type { ImportResult } from "@/lib/import-csv";
import { canComposeFormat } from "@/lib/format-edit-rules";

export type ProposalBlock = "proposal_unavailable" | "proposal_role_required";

/** Approval records consent, not a successful write. Never turn an unknown outcome into a retry. */
export function proposalWorkflow(status: string, block?: ProposalBlock): WorkflowDecision | undefined {
  switch (status) {
    case "pending":
      if (block) return {
        state: "pending", attention: [block],
        recovery: block === "proposal_role_required"
          ? "Your current roles cannot approve this change. Ask an admin about access or decline it."
          : "This operation is not available to agents. Decline this change.",
      };
      return { state: "pending", attention: ["human_approval_required"], actions: [{ command: "get_proposal_status", label: "Check approval status" }] };
    case "approved":
      return {
        state: "approved", attention: ["proposal_outcome_unknown"],
        actions: [{ command: "get_proposal_status", label: "Check approval status" }],
        recovery: "This change was approved, but its result is unknown. Check the record before trying again.",
      };
    case "committed":
      return { state: "committed", recovery: "Approved and saved." };
    case "declined":
      return { state: "declined", recovery: "You declined this change." };
    case "expired":
      return { state: "expired", attention: ["proposal_expired"], recovery: "This request has expired. Ask your agent to propose it again." };
    case "failed":
      return { state: "failed", attention: ["proposal_failed"], recovery: "This change did not complete. Review the failure and current record before proposing a corrected change." };
  }
}

/** Staff and opening stock are optional; only a location and a brand keep the first-run checklist open. */
export function firstRunNeedsSetup(state: { hasLocation: boolean; hasBrand: boolean }): boolean {
  return !state.hasLocation || !state.hasBrand;
}

export function firstRunWorkflow(state: { hasLocation: boolean; hasBrand: boolean }): WorkflowDecision {
  if (!firstRunNeedsSetup(state)) return { state: "setup_complete" };
  const attention: string[] = [];
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  if (!state.hasLocation) {
    attention.push("location_required");
    actions.push({ command: "create_location", label: "Add a location" });
  }
  if (!state.hasBrand) {
    attention.push("brand_required");
    actions.push({ command: "upsert_brand", label: "Add a brand" });
  }
  return { state: "setup_required", attention, actions };
}

type MembershipState = "sign_in_required" | "staff_access" | "customer_access" | "membership_required";

/** Staff membership and customer membership are separate. Staff takes precedence only on the staff entry path. */
export function membershipWorkflow(facts: { signedIn: boolean; hasStaff: boolean; hasCustomer: boolean }): WorkflowDecision & { state: MembershipState } {
  if (!facts.signedIn) return { state: "sign_in_required", recovery: "Sign in to continue." };
  if (facts.hasStaff) return { state: "staff_access" };
  if (facts.hasCustomer) return { state: "customer_access" };
  return { state: "membership_required", attention: ["membership_required"], recovery: "Contact your brewery administrator about access." };
}

/** A brewery list is not permission to choose its first row, even when only one row is returned. */
export function brewerySelectionWorkflow(breweries: { agentsEnabled: boolean }[]): WorkflowDecision {
  if (!breweries.length) return {
    state: "no_staff_breweries", attention: ["staff_membership_required"],
    recovery: "No staff brewery is available. Ask a brewery administrator about access. Customer portal membership is separate.",
  };
  if (!breweries.some(brewery => brewery.agentsEnabled)) return {
    state: "agent_access_disabled", attention: ["agent_access_disabled"],
    recovery: "Outside-agent access is disabled for these breweries. Ask a brewery administrator about access.",
  };
  return { state: "brewery_selection_required", recovery: "Choose the brewery explicitly before reading or proposing changes." };
}

export function invitationWorkflow(count: number): WorkflowDecision & { recovery: string } {
  return count > 0
    ? { state: "invitations_pending", attention: ["invitation_acceptance_required"], recovery: "Accept an invitation to join the brewery or customer account shown. Your existing password stays the same." }
    : { state: "no_pending_invitations", recovery: "No pending invitations. Ask the brewery for a new invitation if yours expired." };
}

/** New-account members awaiting first sign-in and existing-account consent invitations are different states. */
export function staffInvitationState(invited: boolean): "first_sign_in_pending" | "staff_joined" {
  return invited ? "first_sign_in_pending" : "staff_joined";
}

export function brandHasPriceGroup(brand: { price_group_id?: string | null }): boolean {
  return Boolean(brand.price_group_id);
}

/** These facts establish setup gaps, not stock availability or a price on every sale channel. */
export function brandSellingWorkflow(brand: { price_group_id?: string | null; skus?: { active?: boolean }[]; pours?: unknown[] }): WorkflowDecision {
  const attention: string[] = [];
  const actions: NonNullable<WorkflowDecision["actions"]> = [];
  if (brand.price_group_id !== undefined && !brandHasPriceGroup(brand)) {
    attention.push("price_group_required");
    actions.push({ command: "upsert_brand", label: "Choose a price group" });
  } else if (typeof brand.price_group_id === "string") {
    actions.push({ command: "list_channel_prices", label: "Review channel prices" });
  }
  if (brand.skus && brand.pours && !brand.skus.some(sku => sku.active) && !brand.pours.length) {
    attention.push("selling_format_required");
    actions.push({ command: "list_formats", label: "Review selling formats" });
  }
  return { state: attention.length ? "selling_setup_required" : "selling_setup_review", attention, actions };
}

/** get_customer reports some deletion blockers, but does not read portal memberships or pending invitations. */
export function customerSetupWorkflow(snapshot: { shipTos: unknown[]; inUse?: boolean }): WorkflowDecision {
  const missingAddress = snapshot.shipTos.length === 0;
  const actions: NonNullable<WorkflowDecision["actions"]> = [
    { command: "upsert_customer", label: "Edit customer" },
    { command: "upsert_ship_to", label: "Add a ship-to address" },
  ];
  if (snapshot.inUse === true) actions.push({
    command: "delete_customer", label: "Delete customer", blockedBy: "customer_in_use",
  });
  return {
    state: missingAddress ? "customer_setup_required" : "customer_setup_present",
    attention: missingAddress ? ["ship_to_required"] : [], actions,
    ...(missingAddress ? { recovery: "Add a delivery address before placing an order." } : {}),
  };
}

/** A row outcome is final for this batch. Corrections belong in a new batch containing only blocked rows. */
export function importOutcomeWorkflow(result: ImportResult | null | undefined): WorkflowDecision {
  if (!result) return {
    state: "import_outcome_unknown", attention: ["import_results_required"],
    recovery: "Retry same batch sends the same rows again and shows their first results, so no row is imported twice. Keep this tab open until the results show. If you reload the tab, this batch comes back. To fix blocked rows, import only those rows in a new batch.",
  };
  if (result.blocked > 0) return {
    state: result.committed > 0 ? "import_partially_committed" : "import_blocked", attention: ["import_rows_blocked"],
    recovery: "Correct only blocked rows in a new batch. Rows already imported must not be imported again.",
  };
  return { state: "import_committed" };
}

/** Inviting a buyer establishes access, not email deliverability or an email having been sent. */
export function portalEmailWorkflow(missing: boolean): WorkflowDecision {
  return missing
    ? { state: "portal_email_missing", attention: ["portal_login_email_required"], recovery: "Open a customer and use Invite to add buyer access; Remove access replaces an obsolete login. Email presence is a readiness check, not proof of delivery or sending." }
    : { state: "portal_login_present", recovery: "Email presence is a readiness check, not proof of delivery or sending." };
}

/** A successful brewery read does not prove its warehouse still has Warehouse use; review locations before choosing it. */
export function portalFulfillmentWorkflow(source: string | null): WorkflowDecision {
  if (source !== null) return { state: "portal_fulfillment_source_set" };
  return {
    state: "portal_fulfillment_source_required", attention: ["portal_fulfillment_source_required"],
    actions: [{ command: "list_locations", label: "Review fulfillment locations" }],
    recovery: "Choose a portal fulfillment warehouse in Settings before buyers place portal orders.",
  };
}

/** Called only after an existing permission guard refused access; this describes recovery, never grants a role. */
export function permissionDeniedWorkflow(needs: readonly string[]): WorkflowDecision & { recovery: string } {
  return {
    state: "permission_denied", attention: ["staff_role_required"],
    recovery: needs.includes("admin") && needs.length === 1
      ? "Ask an admin at your brewery." : "An admin can change your role in Settings, then Team.",
  };
}

function record(data: unknown): Record<string, unknown> | undefined {
  return data !== null && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
}

/** One flag per invitation. The person can accept an open one; an expired one waits for the inviter. */
function pendingStaffInvitationsWorkflow(expired: boolean[]): WorkflowDecision {
  if (expired.length === 0) return { state: "no_pending_staff_invitations" };
  const attention: string[] = [];
  if (expired.includes(false)) attention.push("invitation_acceptance_required");
  if (expired.includes(true)) attention.push("invitation_expired");
  return { state: "staff_invitations_pending", attention, recovery: "Existing-account invitations must be accepted before access starts. An expired one cannot be accepted: resend or cancel it. Resending replaces the old invitation; cancelling withdraws it." };
}

/** Called only with successful authorized reads. Lists describe their scope, never an arbitrary first record. */
export function administrationWorkflow(name: string, data: unknown): WorkflowDecision | undefined {
  const row = record(data);
  switch (name) {
    case "get_proposal_status":
      return typeof row?.status === "string" ? proposalWorkflow(row.status) : undefined;
    case "get_first_run_state":
      return typeof row?.hasLocation === "boolean" && typeof row.hasBrand === "boolean"
        ? firstRunWorkflow({ hasLocation: row.hasLocation, hasBrand: row.hasBrand }) : undefined;
    case "get_customer":
      return record(row?.customer) && Array.isArray(row?.shipTos)
        ? customerSetupWorkflow({ shipTos: row.shipTos, inUse: typeof row.inUse === "boolean" ? row.inUse : undefined }) : undefined;
    case "list_my_invitations":
      return Array.isArray(data) ? invitationWorkflow(data.length) : undefined;
    case "list_my_agent_breweries":
      return Array.isArray(data) ? brewerySelectionWorkflow(data as { agentsEnabled: boolean }[]) : undefined;
    case "list_pending_invitations":
      return Array.isArray(data) ? pendingStaffInvitationsWorkflow(data.map(invitation => record(invitation)?.expired === true)) : undefined;
    case "list_team_members":
      return Array.isArray(data) ? {
        state: "staff_roster",
        ...(data.some(member => staffInvitationState(record(member)?.invited === true) === "first_sign_in_pending")
          ? { attention: ["staff_first_sign_in_pending"], recovery: "Invited staff who have not signed in yet appear as pending invitations, separately from existing-account invitations awaiting acceptance." } : {}),
      } : undefined;
    case "list_customer_users":
      return Array.isArray(data) ? portalEmailWorkflow(data.length === 0) : undefined;
    case "count_customers_missing_portal_email":
      if (typeof data !== "number") return;
      return data > 0 ? portalEmailWorkflow(true) : { state: "no_missing_portal_emails" };
    case "list_brands": {
      if (!Array.isArray(data)) return undefined;
      const attention = new Set<string>();
      for (const brand of data) {
        const facts = record(brand);
        if (!facts) continue;
        const decision = brandSellingWorkflow({
          price_group_id: typeof facts.price_group_id === "string" || facts.price_group_id === null ? facts.price_group_id : undefined,
          skus: Array.isArray(facts.skus) ? facts.skus as { active?: boolean }[] : undefined,
          pours: Array.isArray(facts.pours) ? facts.pours : undefined,
        });
        for (const code of decision.attention ?? []) attention.add(code);
      }
      return { state: data.length ? "catalog_setup_review" : "no_matching_brands", attention: [...attention],
        actions: [{ command: "list_price_groups", label: "Review price groups" }, { command: "list_formats", label: "Review selling formats" }] };
    }
    case "get_brewery":
      return typeof row?.portal_fulfillment_location_id === "string" || row?.portal_fulfillment_location_id === null
        ? portalFulfillmentWorkflow(row.portal_fulfillment_location_id) : undefined;
    case "get_format_composition": {
      const format = record(row?.format);
      if (!format || typeof row?.usedAsChild !== "boolean" || !Array.isArray(row.components)) return undefined;
      if (format.basis === "poured") return { state: "poured_format", recovery: "Poured formats are not held as stock." };
      if (format.basis !== "packaged" || (format.bbl_per_unit !== null && typeof format.bbl_per_unit !== "number" && typeof format.bbl_per_unit !== "string")) return undefined;
      const composable = canComposeFormat({ basis: format.basis, bbl_per_unit: format.bbl_per_unit }, row.usedAsChild);
      return {
        state: row.components.length ? "composed_format" : "packaged_format",
        actions: [
          { command: "upsert_format", label: "Edit format" },
          { command: "replace_format_bom", label: "Edit packaging materials" },
          { command: "replace_format_components", label: "Edit package contents",
            ...(!composable ? { blockedBy: row.usedAsChild ? "format_used_as_component" : "format_volume_already_set" } : {}) },
        ],
      };
    }
  }
}

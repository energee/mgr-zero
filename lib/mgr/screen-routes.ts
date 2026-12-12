// lib/mgr/screen-routes.ts — which live page draws each ungated MGR screen
// record. tests/app-screen-parity.test.ts fails when the inventory promises a
// screen the app does not have: every name ungatedMgrScreens() returns must map
// here to its public page entry. Rows are added as pages land; a screen with no
// row is a missing page, not a typo. Header/dialog-only screens name their
// mounted component because they have no page. The map therefore covers every
// public product page without hiding route-level wrappers from parity checks;
// additionalFiles records another public route for the same screen contract.
import { SCREENS, type Screen } from "@/components/mgr/screens";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/all";

export const SCREEN_ROUTES: { name: string; file: string; additionalFiles?: string[] }[] = [
  { name: "Reverse movement", file: "app/(app)/inventory/reversal-form.tsx" },
  { name: "Reattribute loss", file: "app/(app)/compliance/[period]/loss-review-form.tsx" },
  { name: "SKU detail", file: "app/(app)/inventory/[id]/page.tsx" },
  { name: "Invite staff", file: "app/(app)/settings/team/invite-form.tsx" },
  { name: "Team member", file: "app/(app)/settings/team/member-form.tsx" },
  { name: "Invite portal user", file: "app/(app)/customers/[id]/page.tsx" },
  { name: "Import", file: "app/(app)/settings/import/page.tsx" },
  { name: "Create brewery", file: "app/(auth)/create-brewery/page.tsx" },
  { name: "Account invitations", file: "app/(auth)/invitations/page.tsx" },
  { name: "Connect agent", file: "app/(auth)/oauth/consent/page.tsx" },
  { name: "Connect agent blocked", file: "app/(auth)/oauth/consent/page.tsx" },
  { name: "Connect agent expired", file: "app/(auth)/oauth/consent/page.tsx" },
  { name: "Agents", file: "app/(app)/settings/agents/page.tsx" },
  { name: "Changes to approve", file: "app/(app)/proposals/page.tsx" },
  { name: "Review change", file: "app/(app)/proposals/[id]/page.tsx" },
  { name: "Agent activity", file: "app/(app)/settings/agents/activity/page.tsx" },
  { name: "Agent session", file: "app/(app)/settings/agents/activity/[id]/page.tsx" },
  { name: "Accept invite", file: "app/(auth)/accept/page.tsx" },
  { name: "Expired invite", file: "app/(auth)/invite-expired/page.tsx" },
  { name: "Expired reset", file: "app/(auth)/reset/page.tsx" },
  { name: "Today", file: "app/(app)/page.tsx" },
  { name: "First-run checklist", file: "app/(app)/page.tsx" },
  { name: "Beer", file: "app/(app)/beer/page.tsx" },
  { name: "Weekly count", file: "app/(app)/taproom/page.tsx" },
  { name: "Variance by brand", file: "app/(app)/taproom/variance/page.tsx" },
  { name: "Tap board", file: "app/(app)/taproom/board/page.tsx" },
  { name: "Kick keg", file: "app/(app)/taproom/board/tap-board.tsx" },
  { name: "Swap keg", file: "app/(app)/taproom/board/tap-board.tsx" },
  { name: "Work", file: "app/(app)/work/page.tsx" },
  { name: "More", file: "app/(app)/more/page.tsx" },
  { name: "Search", file: "components/mgr/search-palette.tsx" },
  { name: "Entity picker", file: "components/mgr/search-palette.tsx" },
  { name: "Composer proposal", file: "components/mgr/composer.tsx" },
  { name: "Composer setup", file: "components/mgr/composer.tsx" },
  { name: "Composer question", file: "components/mgr/composer.tsx" },
  { name: "Composer answer", file: "components/mgr/composer.tsx" },
  { name: "Unresolved requests", file: "components/mgr/command-recovery.tsx" },
  { name: "Offline outbox", file: "components/mgr/composer.tsx" },
  { name: "Me", file: "app/(app)/layout.tsx" },
  { name: "Chat disconnected", file: "app/(app)/settings/chat/page.tsx" },
  { name: "Chat settings", file: "app/(app)/settings/chat/page.tsx" },
  { name: "My notification preferences", file: "app/(app)/settings/chat/preferences/page.tsx" },
  { name: "Link your Slack", file: "app/(auth)/settings/chat/link/page.tsx" },
  { name: "Disconnect Slack", file: "app/(app)/settings/chat/disconnect/page.tsx" },
  { name: "Reauthorization", file: "app/(app)/settings/chat/health/page.tsx" },
  { name: "Settings", file: "app/(app)/settings/page.tsx" },
  { name: "Settings no warehouse", file: "app/(app)/settings/page.tsx" },
  { name: "Settings suggestions on", file: "app/(app)/settings/page.tsx" },
  { name: "Team", file: "app/(app)/settings/team/page.tsx" },
  { name: "Permission denied", file: "app/(app)/denied/page.tsx" },
  { name: "Page not found", file: "app/not-found.tsx" },
  { name: "Page load error", file: "app/(app)/error.tsx" },
  { name: "Portal page load error", file: "app/(portal)/error.tsx" },
  { name: "Entry page load error", file: "app/error.tsx" },
  { name: "Staff page not found", file: "app/(app)/[...missing]/page.tsx" },
  { name: "Portal page not found", file: "app/(portal)/portal/[...missing]/page.tsx" },
  { name: "No membership", file: "app/(auth)/no-membership/page.tsx" },
  { name: "Portal staff only", file: "app/(auth)/no-membership/page.tsx" },
  { name: "Session expired", file: "app/(auth)/login/page.tsx" },
  { name: "Reset password", file: "app/(auth)/reset/page.tsx" },
  { name: "Set new password", file: "app/(auth)/password/page.tsx" },
  { name: "Portal sign in", file: "app/(auth)/portal/login/page.tsx" },
  { name: "Portal forgot password", file: "app/(auth)/reset/page.tsx" },
  { name: "Portal set password", file: "app/(auth)/password/page.tsx" },
  { name: "Today empty", file: "app/(app)/page.tsx" },
  { name: "Sales", file: "app/(app)/page.tsx" },
  { name: "Brewer", file: "app/(app)/page.tsx" },
  { name: "Driver", file: "app/(app)/page.tsx" },
  { name: "Taproom", file: "app/(app)/page.tsx" },
  { name: "Locations", file: "app/(app)/locations/page.tsx" },
  { name: "Location detail", file: "app/(app)/locations/[id]/page.tsx" },
  { name: "Bin", file: "app/(app)/locations/[id]/page.tsx" },
  { name: "Sign in", file: "app/(auth)/login/page.tsx" },
  { name: "Finished goods", file: "app/(app)/inventory/page.tsx" },
  { name: "Finished goods empty", file: "app/(app)/inventory/page.tsx" },
  { name: "Record movement", file: "app/(app)/inventory/page.tsx" },
  { name: "Orders", file: "app/(app)/orders/page.tsx" },
  { name: "New order", file: "app/(app)/orders/new/page.tsx" },
  { name: "New order pricing loading", file: "app/(app)/orders/new/page.tsx" },
  { name: "New order unavailable SKU", file: "app/(app)/orders/new/page.tsx" },
  { name: "Confirm order", file: "app/(app)/orders/[id]/confirm/page.tsx" },
  { name: "Complete transfer", file: "app/(app)/orders/[id]/complete/page.tsx" },
  { name: "Order draft", file: "app/(app)/orders/[id]/page.tsx" },
  { name: "Order", file: "app/(app)/orders/[id]/page.tsx" },
  { name: "Order sheet", file: "app/(app)/orders/page.tsx" },
  { name: "Edit draft", file: "app/(app)/orders/[id]/edit/page.tsx" },
  { name: "Short pick", file: "app/(app)/orders/[id]/pick/page.tsx" },
  { name: "Pick", file: "app/(app)/orders/[id]/pick/page.tsx" },
  { name: "Ship and invoice", file: "app/(app)/orders/[id]/ship/page.tsx" },
  { name: "Shipment done", file: "app/(app)/orders/[id]/ship/page.tsx" },
  { name: "Ship on delivery", file: "app/(app)/orders/[id]/ship/page.tsx" },
  { name: "Return and credit", file: "app/(app)/invoices/[id]/return/page.tsx" },
  { name: "Put back", file: "app/(app)/orders/[id]/restock/page.tsx" },
  { name: "Transfers", file: "app/(app)/transfers/page.tsx" },
  { name: "New transfer", file: "app/(app)/transfers/page.tsx" },
  { name: "Transfer detail", file: "app/(app)/transfers/[id]/page.tsx" },
  { name: "Pick sheet", file: "app/(app)/pick/page.tsx" },
  { name: "Pars and allocation", file: "app/(app)/replenishment/page.tsx" },
  { name: "Release standing allocation", file: "app/(app)/replenishment/page.tsx", additionalFiles: ["app/(app)/replenishment/replenish-form.tsx"] },
  { name: "Invoice", file: "app/(app)/invoices/[id]/page.tsx" },
  { name: "Invoice ready to push", file: "app/(app)/invoices/[id]/page.tsx" },
  { name: "Invoice push result unknown", file: "app/(app)/invoices/[id]/page.tsx" },
  { name: "Invoice deleted in QuickBooks", file: "app/(app)/invoices/[id]/page.tsx" },
  { name: "Push invoice to QuickBooks", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Retry exact push", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Push corrected invoice", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Re-push deleted invoice", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Write off invoice", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Record payment", file: "app/(app)/invoices/[id]/payment-form.tsx" },
  { name: "Void payment", file: "app/(app)/invoices/[id]/payment-form.tsx" },
  { name: "Invoices", file: "app/(app)/invoices/page.tsx" },
  { name: "Invoices unavailable", file: "app/(app)/invoices/page.tsx" },
  { name: "Accounting", file: "app/(app)/settings/accounting/page.tsx" },
  { name: "Accounting connected", file: "app/(app)/settings/accounting/page.tsx" },
  { name: "Accounting unavailable", file: "app/(app)/settings/accounting/page.tsx" },
  { name: "Point of sale", file: "app/(app)/settings/pos/page.tsx" },
  { name: "Point of sale unavailable", file: "app/(app)/settings/pos/page.tsx" },
  { name: "Square locations", file: "app/(app)/settings/pos/locations/page.tsx" },
  { name: "Disconnect Square", file: "components/mgr/views/pos-controls.tsx" },
  { name: "POS sale detail", file: "app/(app)/settings/pos/sales/[id]/page.tsx" },
  { name: "Menu", file: "app/(app)/menu/page.tsx" },
  { name: "Menu setup", file: "app/(app)/menu/page.tsx" },
  { name: "Menu unmapped", file: "app/(app)/menu/page.tsx" },
  { name: "POS item", file: "app/(app)/menu/item/[formatId]/page.tsx" },
  { name: "Map to QuickBooks", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "QuickBooks mappings", file: "app/(app)/settings/accounting/mappings/page.tsx" },
  { name: "Invoice mappings", file: "app/(app)/invoices/[id]/mapping/page.tsx" },
  { name: "Disconnect QuickBooks", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Fix mapping", file: "app/(app)/settings/accounting/qbo-controls.tsx" },
  { name: "Customers", file: "app/(app)/customers/page.tsx" },
  { name: "Customers missing email", file: "app/(app)/customers/page.tsx" },
  { name: "Customer detail", file: "app/(app)/customers/[id]/page.tsx" },
  { name: "Ship-to form", file: "app/(app)/customers/[id]/page.tsx" },
  { name: "Catalog", file: "app/(app)/catalog/page.tsx" },
  { name: "Brand", file: "app/(app)/catalog/brands/[id]/page.tsx" },
  { name: "SKU", file: "app/(app)/catalog/brands/[id]/skus/page.tsx" },
  { name: "Formats", file: "app/(app)/catalog/page.tsx" },
  { name: "Format", file: "app/(app)/catalog/format-form.tsx" },
  { name: "Package BOM", file: "app/(app)/catalog/formats/[id]/page.tsx" },
  { name: "Mash schedule", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Ingredient", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Recipe numbers", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Recipe name", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "New brand", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Mash step", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Fermentation schedule", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Fermentation stage", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Water", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Water addition", file: "app/(app)/recipes/[id]/schedule-sheets.tsx" },
  { name: "Water profiles", file: "app/(app)/catalog/water-profiles/page.tsx" },
  { name: "Water profiles empty", file: "app/(app)/catalog/water-profiles/page.tsx" },
  { name: "Water profile", file: "app/(app)/catalog/water-profiles/water-profile-form.tsx" },
  { name: "SKU list", file: "app/(app)/catalog/brands/[id]/skus/page.tsx" },
  { name: "Release for ordering", file: "app/(app)/catalog/brands/[id]/page.tsx", additionalFiles: ["app/(app)/planning/page.tsx"] },
  { name: "Edit release", file: "app/(app)/catalog/brands/[id]/page.tsx" },
  { name: "Shop", file: "app/(portal)/portal/page.tsx" },
  { name: "Pre-order", file: "app/(portal)/portal/pre-order/page.tsx" },
  { name: "Review order", file: "app/(portal)/portal/cart.tsx" },
  { name: "Order history", file: "app/(portal)/portal/orders/page.tsx" },
  { name: "Order detail", file: "app/(portal)/portal/orders/[id]/page.tsx" },
  { name: "Invoice history", file: "app/(portal)/portal/invoices/page.tsx" },
  { name: "Pay invoice", file: "app/(portal)/portal/invoices/[id]/page.tsx" },
  { name: "Question invoice", file: "app/(portal)/portal/invoices/[id]/page.tsx" },
  { name: "Payment unavailable", file: "app/(portal)/portal/invoices/[id]/page.tsx" },
  { name: "Paid invoice", file: "app/(portal)/portal/invoices/[id]/page.tsx" },
  { name: "Account", file: "app/(portal)/portal/account/page.tsx" },
  { name: "Portal Me", file: "app/(portal)/layout.tsx" },
  { name: "Vessel detail", file: "app/(app)/cellar/vessels/[id]/page.tsx" },
  { name: "New vessel", file: "app/(app)/cellar/vessels/[id]/page.tsx" },
  { name: "Cellar map", file: "app/(app)/cellar/page.tsx" },
  { name: "Cellar transfer", file: "app/(app)/cellar/cellar-transfer-form.tsx" },
  { name: "Cellar addition", file: "app/(app)/cellar/cellar-addition-form.tsx" },
  { name: "Fermentation reading", file: "app/(app)/cellar/[occupancyId]/reading/page.tsx" },
  { name: "Batches", file: "app/(app)/batches/page.tsx" },
  { name: "New batch", file: "app/(app)/batches/page.tsx" },
  { name: "Brew day", file: "app/(app)/batches/[id]/page.tsx" },
  { name: "Brew prep", file: "app/(app)/batches/[id]/page.tsx" },
  { name: "Brew day timeline", file: "app/(app)/batches/[id]/page.tsx" },
  { name: "Packaging plan", file: "app/(app)/packaging/[id]/page.tsx" },
  { name: "Close packaging run", file: "app/(app)/packaging/[id]/page.tsx" },
  { name: "Run closed", file: "app/(app)/packaging/[id]/page.tsx" },
  { name: "Packaging runs", file: "app/(app)/packaging/page.tsx" },
  { name: "Schedule packaging run", file: "app/(app)/packaging/schedule-run-form.tsx" },
  { name: "Repack", file: "app/(app)/packaging/page.tsx" },
  { name: "Planning", file: "app/(app)/planning/page.tsx" },
  { name: "Planning empty", file: "app/(app)/planning/page.tsx" },
  { name: "Material lot trace", file: "app/(app)/compliance/material-lots/[id]/page.tsx" },
  { name: "Lot trace", file: "app/(app)/compliance/lots/[id]/page.tsx" },
  { name: "Purchase orders", file: "app/(app)/purchase-orders/page.tsx" },
  { name: "New PO", file: "app/(app)/purchase-orders/new/page.tsx" },
  { name: "New PO incomplete", file: "app/(app)/purchase-orders/new/page.tsx" },
  { name: "Receive PO", file: "app/(app)/purchase-orders/[id]/page.tsx" },
  { name: "Draft PO", file: "app/(app)/purchase-orders/[id]/page.tsx" },
  { name: "Edit PO", file: "app/(app)/purchase-orders/[id]/edit/page.tsx" },
  { name: "Correct receipt", file: "app/(app)/purchase-orders/[id]/page.tsx" },
  { name: "Receipt", file: "app/(app)/purchase-orders/[id]/page.tsx" },
  { name: "Materials on hand", file: "app/(app)/materials/page.tsx" },
  { name: "Materials empty", file: "app/(app)/materials/page.tsx" },
  { name: "Cycle count", file: "app/(app)/materials/page.tsx" },
  { name: "Count sheet", file: "app/(app)/materials/page.tsx" },
  { name: "Add material", file: "app/(app)/materials/page.tsx" },
  { name: "Kind suggested", file: "app/(app)/materials/page.tsx" },
  { name: "Edit material", file: "app/(app)/materials/page.tsx" },
  { name: "Vendors", file: "app/(app)/vendors/page.tsx" },
  { name: "Vendor detail", file: "app/(app)/vendors/[id]/page.tsx" },
  { name: "Vendor", file: "app/(app)/vendors/page.tsx" },
  { name: "Vendor similar name", file: "app/(app)/vendors/page.tsx" },
  { name: "Contracts", file: "app/(app)/vendors/page.tsx" },
  { name: "Contract", file: "app/(app)/vendors/page.tsx" },
  { name: "Recipes", file: "app/(app)/recipes/page.tsx" },
  { name: "Recipe", file: "app/(app)/recipes/[id]/page.tsx", additionalFiles: ["app/(app)/recipes/new/page.tsx"] },
  { name: "Final recipe", file: "app/(app)/recipes/[id]/page.tsx" },
  { name: "Compliance months", file: "app/(app)/compliance/page.tsx" },
  { name: "Monthly compliance", file: "app/(app)/compliance/[period]/page.tsx" },
  { name: "Report does not balance", file: "app/(app)/compliance/[period]/page.tsx" },
  { name: "Filed period needs amendment", file: "app/(app)/compliance/[period]/page.tsx" },
  { name: "Period in progress", file: "app/(app)/compliance/[period]/page.tsx" },
  { name: "Period before the books opened", file: "app/(app)/compliance/[period]/page.tsx" },
  { name: "Licenses", file: "app/(app)/compliance/licenses/page.tsx" },
  { name: "Brand approval", file: "app/(app)/catalog/brands/[id]/compliance-forms.tsx" },
  { name: "Bulk process COLAs", file: "app/(app)/catalog/cola-review.tsx" },
  { name: "State registration", file: "app/(app)/catalog/brands/[id]/compliance-forms.tsx" },
  { name: "License", file: "app/(app)/compliance/licenses/license-form.tsx" },
  { name: "Keg fleet", file: "app/(app)/kegs/page.tsx" },
  { name: "Customer keg balance", file: "app/(app)/kegs/customers/[customerId]/page.tsx" },
  { name: "Keg report", file: "app/(app)/kegs/report/page.tsx" },
  { name: "Keg event history", file: "app/(app)/kegs/history/page.tsx" },
  { name: "Changes after confirm", file: "app/(app)/orders/changes/page.tsx" },
  { name: "Routes", file: "app/(app)/routes/page.tsx" },
  { name: "Route", file: "app/(app)/routes/[id]/page.tsx", additionalFiles: ["app/(app)/routes/new/page.tsx"] },
  { name: "Return route", file: "app/(app)/routes/[id]/page.tsx" },
  { name: "Driver route", file: "app/(app)/routes/[id]/page.tsx" },
  { name: "Check in refused beer", file: "app/(app)/work/deliveries/[id]/return/page.tsx" },
  { name: "Confirm delivery", file: "app/(app)/work/deliveries/[id]/page.tsx" },
  { name: "Delivery recorded", file: "app/(app)/work/deliveries/[id]/page.tsx" },
  { name: "Delivery not departed", file: "app/(app)/work/deliveries/[id]/page.tsx" },
  { name: "Delivery other driver", file: "app/(app)/work/deliveries/[id]/page.tsx" },
  { name: "Delivery transfer in transit", file: "app/(app)/work/deliveries/[id]/page.tsx" },
  { name: "No refused beer", file: "app/(app)/work/deliveries/[id]/return/page.tsx" },
  { name: "Refused beer invoiced at ship", file: "app/(app)/work/deliveries/[id]/return/page.tsx" },
  { name: "Sale channels", file: "app/(app)/settings/channels/page.tsx" },
  { name: "Channel", file: "app/(app)/settings/channels/page.tsx" },
  { name: "Price groups", file: "app/(app)/pricing/page.tsx" },
  { name: "Price group", file: "app/(app)/pricing/page.tsx" },
];

/** A gate keeps the token out until the named program lifts it. */
const GATE = /(SCHEMA\/RLS-GATE|SCHEMA-GATE|IMPLEMENTATION-GATE)/;
/** Tokens that are not registry commands: auth platform calls and client state. */
const NOT_A_COMMAND = /\[(platform|client state)/;

/**
 * Every operation a `reads`/`writes` string names, with the tag covering it.
 * The inventory tags a list once at its end ("create_bin · update_bin ·
 * delete_bin [SCHEMA-GATE …]"), so a part inherits the tag of the next tagged
 * part. That inheritance rule is subtle and tests/screen-command-gates.test.ts
 * needs it too, so it is written once here; each caller brings its own
 * predicate for which tags disqualify a name.
 */
export function taggedOperations(text: unknown): { name: string; tag: string }[] {
  if (typeof text !== "string") return [];
  const out: { name: string; tag: string }[] = [];
  let tag = "";
  for (const part of text.split("·").map((p) => p.trim()).reverse()) {
    if (/\[/.test(part)) tag = part.slice(part.indexOf("["));
    const name = part.match(/^([a-z_]+)/)?.[1];
    if (name && name.includes("_")) out.push({ name, tag });
  }
  return out;
}

/** The commands a record names, each with whether the live app can call it. */
const liveCommands = (text: unknown) =>
  taggedOperations(text)
    .filter((t) => !NOT_A_COMMAND.test(t.tag))
    .map((t) => ({ name: t.name, live: !GATE.test(t.tag) && Boolean(getCommandDefinition(t.name)), designed: /\[design/.test(t.tag) }));

/** Whether the live app can draw this record today: another program does not
 * own it outright (`gatedBy`), no read is blocked, and — when the record writes
 * anything — at least one write is live. A read blocks when it is gate-tagged,
 * or unregistered without a `[design]` tag (a `[view]` the page cannot exist
 * without); a `[design]` read another program owns (Invoice's QuickBooks reads)
 * leaves the rest of the page drawable. A screen with mixed live and gated
 * writes is in; one whose only writes wait on a gate is out until it lifts. */
export function isUngated(s: Screen): boolean {
  if (s.venue || s.gatedBy) return false;
  const writes = liveCommands(s.writes);
  const blocked = liveCommands(s.reads).some((t) => !t.live && !t.designed);
  return !blocked && (writes.length === 0 || writes.some((t) => t.live));
}

/** The MGR screens the parity test holds the app to. */
export const ungatedMgrScreens = (): Screen[] => SCREENS.filter(isUngated);

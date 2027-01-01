// tests/nav-page-roles.test.ts — a rail link a role can see must open. Each
// production page is a server component that runs several registry queries
// before it renders; if one of them refuses the role, the page throws to the
// error boundary instead of drawing (final review 2026-09-07, finding 1: the
// brewer-only Recipes/Batches/Cellar/Packaging links hit catalog and inventory
// reads that admitted only admin/sales/warehouse). The page → queries map below
// is written by hand from the page sources so a page that gains a read has to
// come back here.
import { describe, expect, it } from "vitest";
import "../lib/commands/all";
import { canRun, getCommandDefinition, type Ctx, type StaffRole, STAFF_ROLES } from "../lib/commands/registry";
import { STAFF_NAV, navFor, shippedNav, type NavItem } from "../lib/mgr/nav";

/** href → every registry operation the page (and its detail page) calls. */
const PAGE_QUERIES: Record<string, readonly string[]> = {
  "/beer": ["get_beer_overview"],
  "/work": ["list_work"],
  "/settings": ["get_brewery", "list_locations", "list_team_members", "get_qbo_connection", "get_pos_integration_health", "get_chat_integration_health"],
  "/recipes": ["list_recipes", "list_brands", "get_recipe", "get_recipe_outcomes", "list_materials", "get_gravity_unit"],
  "/batches": ["list_batches", "list_batch_history", "list_brands", "list_recipes", "list_vessels", "get_brew_day", "list_occupancies"],
  "/cellar": ["list_occupancies", "list_vessels", "get_gravity_unit"],
  "/packaging": [
    "list_packaging_runs", "list_packaging_history", "list_brands", "list_locations", "list_bins", "list_skus",
    "get_packaging_run", "get_packaging_tanks", "list_label_needs", "get_packaging_output_corrections",
  ],
  "/materials": ["list_materials", "get_material_on_hand", "list_vendors", "list_locations", "list_bins"],
  "/vendors": ["list_vendors_and_contracts", "list_materials"],
  "/purchase-orders": ["list_purchase_orders", "list_vendors", "list_vendors_and_contracts", "list_materials", "get_purchase_order", "list_locations", "list_bins", "get_material_on_hand", "get_brewery"],
  "/planning": ["get_material_requirements"],
  "/routes": ["list_routes"],
  "/compliance": ["list_compliance_reports", "list_compliance_active_periods", "list_lots", "generate_compliance_report", "get_compliance_registry", "trace_lot"],
  "/kegs": ["get_keg_fleet", "list_locations", "list_bins", "list_customers", "list_vendors", "list_keg_events", "list_keg_pools", "get_customer_keg_balance"],
  "/taproom": ["list_locations", "get_taproom_count_snapshot", "get_taproom_draft_projection", "list_taproom_counts", "get_taproom_count"],
  "/taproom/board": ["list_locations", "list_skus", "list_open_taps", "list_tap_history", "list_bins", "get_beer_overview"],
  "/taproom/variance": ["list_locations", "get_taproom_variance"],
};

const flatten = (items: readonly NavItem[]): NavItem[] => items.flatMap((i) => [i, ...(i.children ?? [])]);
const entry = (href: string) => flatten(STAFF_NAV).find((i) => i.href === href);

describe("production pages open for every role the rail offers them to", () => {
  for (const [href, queries] of Object.entries(PAGE_QUERIES)) {
    it(`${href}`, () => {
      const item = entry(href);
      expect(item, `${href} is missing from STAFF_NAV`).toBeDefined();
      // Omitted roles means every role; admin always sees everything.
      const roles = (item!.roles ?? (["admin", "sales", "warehouse", "brewer"] as const)) as readonly StaffRole[];
      for (const role of [...roles, "admin" as const]) {
        for (const name of queries) {
          const def = getCommandDefinition(name);
          expect(def, `${name} is not registered`).toBeDefined();
          expect.soft(def!.roles, `${href} as ${role}: ${name}`).toContain(role);
        }
      }
    });
  }
});

describe("multi-role page authorization", () => {
  for (const first of STAFF_ROLES) for (const second of STAFF_ROLES) {
    it(`opens each offered page as ${first}+${second}`, () => {
      const roles = [first, second];
      // canRun never reads db: this test exercises the real registry gate only.
      const ctx = { roles, breweryId: "brewery" } as Ctx;
      const paths = new Set(flatten(navFor(shippedNav(STAFF_NAV), roles)).map(item => item.href));
      for (const [href, queries] of Object.entries(PAGE_QUERIES)) {
        if (!paths.has(href)) continue;
        for (const name of queries) expect.soft(canRun(ctx, name), `${href}: ${name}`).toBe(true);
      }
    });
  }
});

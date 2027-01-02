import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { UNCATEGORIZED } from "@/lib/mgr/catalog-view";
import type { BinMoveStock } from "@/lib/commands/inventory";
import { toBinCount } from "@/lib/mgr/bin-count-view";
import { CommandQueryProvider } from "@/components/mgr/query-provider";
import { BreweryProvider } from "@/lib/brewery-provider";
// These pages live under app/(app), whose layout mounts BreweryProvider and
// CommandQueryProvider; the tests render the page subtree on its own, so they
// supply both here (Add material reads its kind suggestion through the query cache).
const render = (node: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "actor" },
    createElement(CommandQueryProvider, { scope: { actorId: "actor", breweryId: "brewery" } }, node)));
const state = vi.hoisted(() => ({ roles: ["admin"], inUse: false, noCustomers: false, calls: [] as string[], customerInput: {} as Record<string, unknown>, brandInput: {} as Record<string, unknown>, inputs: {} as Record<string, unknown>, stock: undefined as BinMoveStock[] | undefined }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", roles: state.roles, timeZone: "America/New_York" }) }));
// The real command registry loads (the pages import @/lib/commands/all), so canRun
// answers each role the way it does live.
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery", roles: state.roles }) }));
vi.mock("@/lib/uuid", () => ({ isUuid: () => true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }), usePathname: () => "/catalog", useSearchParams: () => new URLSearchParams(), notFound() { throw new Error("not found"); } }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: "", fieldErrors: {}, run() {} }), useCommandForm: () => ({ open: false, setOpen() {}, busy: false, error: "", fieldErrors: {}, submit() {} }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query, requirePagePermission() {} }));
const brand = { id: "brand", name: "Hazy", abv: 6.8, description: "Juicy", category: "Core", price_group_id: "group", hops: "Citra", styles: { name: "IPA" }, skus: [{ id: "sku", name: "Hazy keg", format_id: "keg", active: false, upc: "123456" }] };
const customer = { id: "buyer", name: "Buyer", type: "retailer", country: "US", state: "PA", sale_channel_id: "channel", license_no: "license", payment_terms: "net30", tax_treatment: "research", sale_channels: { name: "Wholesale" } };
const shipTo = { id: "ship", label: "Dock", country: "US", address1: "1 Main", address2: null, city: "Town", state: "PA", zip: "12345", is_default: true };
async function query(name: string, input?: { basis?: string; missingPortalEmail?: boolean }) {
  state.calls.push(name);
  switch (name) {
    case "list_brands": state.brandInput = input ?? {}; return [{ ...brand, colas: [], pours: [{ id: "pour", name: "Pint", ounces: 16 }] }];
    case "get_format_composition": return { format: { id: "pour", name: "Pint", basis: "poured", ounces: 16, price_group_id: "group", price_groups: { name: "Core" } } };
    case "list_catalog_categories": return [{ name: "Core" }, { name: "Barrel & Wood" }];
    case "list_skus": state.inputs[name] = input; return brand.skus.map(sku => ({ ...sku, brand_id: brand.id, formats: { name: "Half keg", bbl_per_unit: ".5" } }));
    case "list_formats": return [{ id: "keg", name: "Half keg", basis: "packaged", bbl_per_unit: ".5", brand_id: null }, { id: "pour", name: "Pint", basis: "poured", ounces: 16, brand_id: null, price_group_id: "group", price_groups: { name: "Core" } }].filter(f => !input?.basis || f.basis === input.basis);
    case "list_keg_pools": return [];
    case "list_price_groups": return [{ id: "group", name: "Core", position: 1, cost_ceiling_cents: null }];
    case "list_channel_prices": return [];
    case "list_price_group_barcodes": return [];
    case "list_releases": return [];
    case "list_release_batches": return [];
    case "list_sale_channels": return [{ id: "channel", name: "Wholesale", tax_treatment: "taxable" }];
    case "get_customer": return { customer, shipTos: [shipTo, { ...shipTo, id: "back", label: "Back door", address1: null, is_default: false }, { ...shipTo, id: "foreign", label: "Japan office", country: "JP", state: null, address1: null, city: null, zip: null, is_default: false }], inUse: state.inUse };
    case "list_customer_users": return [{ userId: "user", email: "jo@buyer.test", createdAt: "2026-09-01T00:00:00Z" }];
    case "list_customer_invitations": return [
      { userId: "invited", inviteId: null, email: "new@buyer.test", sentAt: "2026-09-01T00:00:00Z", expired: true },
      { userId: null, inviteId: "invite", email: "known@buyer.test", sentAt: "2026-09-01T00:00:00Z", expired: false },
    ];
    // One unpaid pushed invoice with a QuickBooks balance: Open balance reads $250.00 (#1585).
    case "list_invoices": return { rows: [{ id: "inv", kind: "invoice", qbo_invoice_id: "qbo", paid_at: null, qbo_balance_cents: 25000, has_pending_qbo_push: false, was_pushed_to_qbo: true, local_paid_cents: 0, local_credit_cents: 0, total_cents: 25000 }], nextCursor: null };
    case "list_customers": state.customerInput = input ?? {}; return state.noCustomers ? [] : [customer];
    case "list_locations": return [{ id: "location", name: "Cold room", uses: ["warehouse"] }];
    case "list_bins": return [{ id: "bin", name: "Cold" }];
    case "get_bin_move_stock": return state.stock ?? [{ bin_id: "bin", skuId: "sku", qty: 4 }];
    case "get_inventory_sku": return { id: "sku", name: "Hazy keg", active: true };
    case "get_on_hand": return [{ location_id: "location", qty: 4, locations: { name: "Cold room" } }];
    // #994: the searched lists record their input and find nothing, so the no-match copy shows.
    case "list_recipes": case "list_vendors_and_contracts": case "list_materials": state.inputs[name] = input; return [];
    case "list_packaging_runs": case "list_occupancies": case "list_repack_parents": case "list_label_needs": return [];
    case "get_packaging_tanks": return { occupancies: [], ready: [], planned: [] };
    case "list_packaging_history": return { rows: [], nextCursor: null, total: 0 };
    case "get_bin_on_hand": return [{ location_id: "location", bin_id: "bin", qty: 4 }];
    case "list_vendors": case "get_material_on_hand": case "list_material_lots": case "get_atp": return [];
    case "list_movements": return { rows: [], nextCursor: null, total: 0 };
    case "get_inventory_value": return { rows: [] };
    case "get_brewery": return { portal_fulfillment_location_id: "location" };
    case "list_routes": return { routes: [
      { id: "planned", name: "North loop", delivery_date: "2026-09-11", driver_user_id: "driver-1", driver_email: "sam@example.test", vehicle: null, note: null, departed_at: null, returned_at: null, stops: [] },
      { id: "gone", name: "Hill route", delivery_date: "2026-09-10", driver_user_id: "driver-1", driver_email: "sam@example.test", vehicle: null, note: null, departed_at: "2026-09-10T14:00:00Z", returned_at: null, stops: [{ id: "s1", stop_no: 1, delivered_at: null }] },
      { id: "done", name: "Mill route", delivery_date: "2026-09-09", driver_user_id: "driver-1", driver_email: "sam@example.test", vehicle: null, note: null, departed_at: "2026-09-09T14:00:00Z", returned_at: null, stops: [{ id: "s2", stop_no: 1, delivered_at: "2026-09-09T15:00:00Z" }] },
      { id: "nobody", name: "River run", delivery_date: "2026-09-12", driver_user_id: null, driver_email: null, vehicle: null, note: null, departed_at: null, returned_at: null, stops: [] },
      { id: "former", name: "Lake loop", delivery_date: "2026-09-13", driver_user_id: "driver-2", driver_email: null, vehicle: null, note: null, departed_at: null, returned_at: null, stops: [] },
    ], anyReturned: false, unassigned: [
      { id: "deferred", kind: "shipment", label: "ORD-0012 · Ridgeline", not_invoiced: true },
      { id: "billed", kind: "shipment", label: "ORD-0013 · Ridgeline", not_invoiced: false },
    ], drivers: [], today: "2026-09-10" };
    default: throw new Error(name);
  }
}
import CatalogPage from "@/app/(app)/catalog/page";
import SkuListPage from "@/app/(app)/catalog/brands/[id]/skus/page";
import FormatPage from "@/app/(app)/catalog/formats/[id]/page";
import CustomersPage from "@/app/(app)/customers/page";
import { CustomerDetail } from "@/app/(app)/customers/[id]/customer-detail";
import LocationPage from "@/app/(app)/locations/[id]/page";
import InventoryPage from "@/app/(app)/inventory/page";
import InventoryDetailPage from "@/app/(app)/inventory/[id]/page";
import PricingPage from "@/app/(app)/pricing/page";
import RoutesPage from "@/app/(app)/routes/page";
import NewRoutePage from "@/app/(app)/routes/new/page";
import RecipesPage from "@/app/(app)/recipes/page";
import VendorsPage from "@/app/(app)/vendors/page";
import MaterialsPage from "@/app/(app)/materials/page";
import { CatalogView } from "@/components/mgr/views/catalog";
import { canRun } from "@/lib/commands/registry";
import { STAFF_ROLES } from "@/lib/mgr/enums";
import { SkuListView } from "@/components/mgr/views/sku-list";
import { CustomersView } from "@/components/mgr/views/customers";
import { CustomerDetailForm } from "@/app/(app)/customers/customer-detail-form";
import { LocationBinsView } from "@/components/mgr/views/location-bins";
import { PriceGroupsView } from "@/components/mgr/views/price-groups";
import PackagingPage from "@/app/(app)/packaging/page";
import { ScheduleRunForm } from "@/app/(app)/packaging/schedule-run-form";
import { SchedulePackagingRunView } from "@/components/mgr/views/schedule-packaging-run";
import { toSchedulePackagingRunView } from "@/lib/mgr/schedule-packaging-run-view";
beforeEach(() => { state.roles = ["admin"]; state.inUse = false; state.noCustomers = false; state.calls = []; state.stock = undefined; });
it("assembles shared Catalog with the brand link and the shared format list", async () => {
  const page = await CatalogPage();
  expect(page.type).toBe(CatalogView);
  expect(state.brandInput).toEqual({ q: "", sort: "newest", category: "", uncategorized: false });
  const html = render(page);
  // Packages and pours are one tap further, on the brand's SKU list.
  // A brand opens in a sheet over Catalog (?brand=); a format opens its page.
  for (const text of ["/catalog?brand=brand", "/catalog/formats/keg"]) expect(html).toContain(text);
  for (const text of ["Edit brand", "Edit SKU", "UPC 123456", "New pour", "Edit pour"]) expect(html).not.toContain(text);
  expect(html).not.toContain("/catalog/formats/pour");
});
it.each([
  ["admin", true], ["sales", true], ["brewer", false], ["warehouse", false],
] as const)("Schedule run gives %s a brand creation link only with permission (#1256)", async (role, canCreate) => {
  state.roles = [role];
  const page = await PackagingPage({ searchParams: Promise.resolve({}) });
  const form = page.props.actions.props.children[0];
  expect(form.type).toBe(ScheduleRunForm);
  expect(form.props.catalogHref).toBe(canCreate ? "/catalog" : null);
  const model = toSchedulePackagingRunView({ brands: [], occupancies: [], skus: [] }, { brandId: "", occupancyId: "", plannedOn: "", qty: {} });
  const markup = render(createElement(SchedulePackagingRunView, { model, catalogHref: form.props.catalogHref }));
  expect(markup.includes('href="/catalog"')).toBe(canCreate);
  if (!canCreate) expect(markup).toContain("An admin or sales member can add a brand in Catalog.");
});
it.each([
  { roles: ["brewer"], allowed: false },
  { roles: ["warehouse"], allowed: true },
  { roles: ["brewer", "warehouse"], allowed: true },
  { roles: ["admin"], allowed: true },
])("gates the Repack action and its inputs for $roles", async ({ roles, allowed }) => {
  state.roles = roles;
  const page = await PackagingPage({ searchParams: Promise.resolve({}) });
  expect(render(page.props.actions).includes(">Repack<")).toBe(allowed);
  expect(state.calls.includes("list_repack_parents")).toBe(allowed);
});

// #2759: beer packaged into a switched-off package cannot be sold. Late packaging
// records what already happened, so it keeps reading the full list itself.
it("offers Schedule run only the packages the brewery sells", async () => {
  const page = await PackagingPage({ searchParams: Promise.resolve({}) });
  expect(state.inputs.list_skus).toEqual({ active: true });
  expect(page.props.pending.props).not.toHaveProperty("skus");
});

// #1062: Catalog links a brand, Price groups and Water profiles only for a role
// that page lets in (upsert_brand, the /pricing reads, list_water_profiles).
it.each([
  ["admin", ["/catalog?brand=brand", "/pricing?from=catalog", "/catalog/water-profiles"], []],
  ["sales", ["/catalog?brand=brand", "/pricing?from=catalog"], ["/catalog/water-profiles"]],
  ["warehouse", [], ["brand=", "/catalog/brands/", "/pricing", "/catalog/water-profiles"]],
])("Catalog links for %s only the pages that role may open", async (role, linked, inert) => {
  state.roles = [role];
  const html = render(await CatalogPage());
  const canPrice = role === "admin" || role === "sales";
  expect(state.calls.includes("list_channel_prices")).toBe(canPrice);
  expect(html.includes(">Price group<")).toBe(canPrice);
  for (const href of linked) expect(html).toContain(`href="${href}"`);
  for (const href of inert) expect(html).not.toContain(`href="${href}`);
  for (const text of [">Hazy<", "Price groups"]) expect(html).toContain(text);
  expect(html.includes("Water profiles")).toBe(role === "admin");
  if (role === "warehouse") expect(html).not.toMatch(/\sdata-tap[\s>=]/);
  // Every role that reaches Catalog may open a format.
  expect(html).toContain('href="/catalog/formats/keg"');
});
// A ?brand= link opened by a role that may not open Brand leaves the list as it is,
// rather than sending the viewer to No access.
it("Catalog opens no brand sheet for a role that may not open Brand", async () => {
  state.roles = ["warehouse"];
  const html = render(await CatalogPage({ searchParams: Promise.resolve({ brand: "00000000-0000-4000-8000-0000000000b1" }) }));
  expect(html).toContain(">Hazy<");
  expect(html).not.toContain('role="dialog"');
});
// #1062: the Price groups gate is the reads /pricing runs, so the two cannot drift
// apart. The real registry answers canRun for each staff role.
it.each(STAFF_ROLES)("Catalog links Price groups for %s exactly when it may run every /pricing read", async (role) => {
  state.roles = [role];
  await PricingPage();
  const reads = [...new Set(state.calls)];
  expect(reads).toContain("list_channel_prices");
  const ctx = { breweryId: "brewery", roles: [role] } as unknown as Parameters<typeof canRun>[0];
  const html = render(await CatalogPage());
  expect(html.includes('href="/pricing?from=catalog"')).toBe(reads.every(name => canRun(ctx, name)));
});
it("assembles the shared SKU list with the brand's packages and the edit sheet, but no New SKU", async () => {
  const page = await SkuListPage({ params: Promise.resolve({ id: "brand" }) });
  expect(page.type).toBe(SkuListView);
  const html = render(page);
  for (const text of ["Hazy · SKUs", "Half keg", "inactive", "Edit SKU"]) expect(html).toContain(text);
  expect(html).not.toMatch(/New SKU|Add SKU/);
  expect(html).toContain('href="/catalog/brands/brand#sells-as"');
});
it.each([
  { roles: ["sales"], editable: false },
  { roles: ["sales", "warehouse"], editable: false },
  { roles: ["sales", "pricing_manager"], editable: true },
  { roles: ["admin"], editable: true },
])("keeps pour editing separate from package editing on catalog links for $roles", async ({ roles, editable }) => {
  state.roles = roles;
  const skus = render(await SkuListPage({ params: Promise.resolve({ id: "brand" }) }));
  const format = render(await FormatPage({ params: Promise.resolve({ id: "pour" }) }));
  expect(skus).toContain("Edit SKU");
  for (const html of [skus, format]) {
    expect(html).toContain("16 oz");
    expect(html.includes("Edit pour")).toBe(editable);
  }
});

it.each(["warehouse", "taproom"])("keeps the saved SKU list read-only for %s", async role => {
  state.roles = [role];
  const readonly = render(await SkuListPage({ params: Promise.resolve({ id: "brand" }) }));
  expect(readonly).not.toMatch(/New SKU|>Edit<|Edit SKU|Edit pour|Add SKU|#sells-as/);
  expect(readonly).toContain("Half keg");
  expect(readonly).toContain('href="/beer"');
});
it.each(["warehouse", "brewer"])("shared catalog and customers suppress denied controls for %s", async role => {
  state.roles = [role];
  const catalog = await CatalogPage();
  const customers = await CustomersPage();
  expect(catalog.type).toBe(CatalogView);
  expect(customers.type).toBe(CustomersView);
  expect(catalog.props.createAction).toBeNull();
  expect(customers.props.createAction).toBeNull();
  expect(render(catalog)).not.toMatch(/New brand|Edit brand|Add SKU|Edit SKU|Add pour|Edit pour|Add format/);
  expect(render(customers)).not.toContain("New customer");
});
it("customer view keeps tax edit prefill, default ship-to, filtered Orders, Invite and Remove access", async () => {
  const page = await CustomerDetail({ id: "buyer" });
  expect(page.type).toBe(CustomerDetailForm);
  // Not keyed on the saved values: the refresh after a save would then remount the form and drop what was typed since.
  expect(page.key).toBe("buyer");
  expect(page.props.model.editValues.taxTreatment).toBe("research");
  expect(page.props.detail.shipTos[0].action.props.shipTo.is_default).toBe(true);
  // Only a non-default ship-to offers Delete: the default goes once another is the default (#1487).
  expect(page.props.detail.shipTos[0].remove).toBeNull();
  expect(page.props.detail.shipTos[1].remove.props).toMatchObject({ command: "delete_ship_to", input: { shipToId: "back" } });
  expect(page.props.detail.revokePortalUser.user.props).toMatchObject({ command: "revoke_customer_user", input: { customerId: "buyer", userId: "user" } });
  // Neither goes to another page, so the customer sheet stays open with what is typed (#2530).
  for (const removal of [page.props.detail.shipTos[1].remove, page.props.detail.revokePortalUser.user]) expect(removal.props.redirect).toBeUndefined();
  expect(page.props.detail.invitationActions.invited.props).toEqual({ customerId: "buyer", userId: "invited", email: "new@buyer.test", canResend: true });
  expect(page.props.detail.invitationActions.invite.props).toEqual({ inviteId: "invite", email: "known@buyer.test", canResend: true });
  const html = render(page);
  expect(html).toContain("Resend");
  // Resend is an Admin command; Sales can still cancel.
  state.roles = ["sales"];
  const sales = render(await CustomerDetail({ id: "buyer" }));
  expect(sales).toContain("new@buyer.test");
  expect(sales).toContain(">Cancel<");
  expect(sales).not.toContain("Resend");
  for (const text of ["Tax treatment", "Research", "Dock · default", "/orders?customerId=buyer", "/orders/new?customerId=buyer", "Invite portal user", "jo@buyer.test", "Remove access", "Delete Back door", "$250.00 · 1 unpaid invoice", "/invoices?customerId=buyer&amp;status=unpaid"]) expect(html).toContain(text);
  expect(html.match(/Street address not recorded/g)).toHaveLength(1);
  expect(html).toContain("Japan");
  expect(html.indexOf('aria-label="Customer activity"')).toBeLessThan(html.indexOf('aria-label="Account details"'));
  state.roles = ["warehouse"]; state.calls = [];
  const readonly = render(await CustomerDetail({ id: "buyer" }));
  expect(state.calls).not.toContain("list_customer_users");
  expect(state.calls).not.toContain("list_customer_invitations");
  expect(state.calls).not.toContain("list_invoices");
  expect(readonly).not.toMatch(/Open balance|Edit customer|New ship-to|Edit ship-to|Delete Back door|Invite portal user|invitations aren|Portal users|Remove access/);
  expect(readonly).toContain("Research");
  expect(readonly).not.toContain("/orders/new");
});
// delete_customer refuses a customer anything references, so its page offers no Delete.
it("offers Admin Delete customer only for a customer get_customer says is unused", async () => {
  expect((await CustomerDetail({ id: "buyer" })).props.deleteAction.props).toMatchObject({ command: "delete_customer", input: { customerId: "buyer" } });
  state.inUse = true;
  const used = await CustomerDetail({ id: "buyer" });
  expect(used.props.deleteAction).toBeNull();
  expect(render(used)).not.toContain("Delete customer");
});
it("Location detail's Bins section retains actual stock move inputs and suppresses Warehouse-only queries for sales (#1507)", async () => {
  const page = await LocationPage({ params: Promise.resolve({ id: "location" }), searchParams: Promise.resolve({}) });
  const bins = page.props.bins;
  expect(bins.type).toBe(LocationBinsView);
  expect(bins.props.footer.props.stock).toEqual([{ bin_id: "bin", skuId: "sku", qty: 4 }]);
  expect(bins.props.footer.props.bins[0].id).toBe("bin");
  // #1154: the page names the location and the row says what the bin holds.
  expect(page.props.headerAction.props.shipsPortalOrders).toBe(true);
  expect(render(page)).toMatch(/Cold room[\s\S]*Bins[\s\S]*Cold[\s\S]*1 kind of stock/);
  state.roles = ["sales"]; state.calls = [];
  const readonly = await LocationPage({ params: Promise.resolve({ id: "location" }), searchParams: Promise.resolve({}) });
  expect(state.calls).not.toContain("get_bin_move_stock");
  expect(state.calls).not.toContain("get_brewery");
  // Sales never reads bin stock, so the row claims neither a count nor Empty.
  expect(render(readonly)).not.toMatch(/Add bin|Edit bin|Move stock|of stock|Empty|Nothing is stored/);
});
it.each(["admin", "sales", "warehouse"])("SKU detail shows %s the location's bin balances without reading privileged move stock", async role => {
  state.roles = [role];
  const page = await InventoryDetailPage({ params: Promise.resolve({ id: "sku" }), searchParams: Promise.resolve({}) });
  expect(render(page)).toContain("Cold 4");
  expect(page.props.headerAction !== null).toBe(role !== "sales");
});

it("Contents and Move stock share name then lot order for beer, material and empty keg stock", async () => {
  const row = { bin_id: "bin", kind: "sku" as const, stock_id: "sku", lot_id: null, keg_size: null, lot_code: null, name: "Pils case", qty: 4, unit: "case" };
  state.stock = [
    { ...row, name: "Zebra keg pool", kind: "keg", keg_size: "half_bbl", unit: "keg" },
    { ...row, lot_id: "b", lot_code: "B" },
    { ...row, name: "Barley malt", kind: "material", unit: "lb" },
    { ...row, lot_id: "a", lot_code: "A" },
    row,
  ];
  const page = await LocationPage({ params: Promise.resolve({ id: "location" }), searchParams: Promise.resolve({}) });
  const section = page.props.bins.props;
  expect(section.footer.props.stock.map((s: BinMoveStock) => [s.name, s.lot_code])).toEqual([
    ["Barley malt", null], ["Pils case", null], ["Pils case", "A"], ["Pils case", "B"], ["Zebra keg pool", null],
  ]);
  expect(section.model.rows[0].contents).toEqual([
    { name: "Barley malt", lot: "Untracked stock", quantity: "4 lb" },
    { name: "Pils case", lot: "Untracked stock", quantity: "4 case" },
    { name: "Pils case", lot: "Lot A", quantity: "4 case" },
    { name: "Pils case", lot: "Lot B", quantity: "4 case" },
    { name: "Zebra keg pool", lot: "½ bbl", quantity: "4 keg" },
  ]);
  expect(toBinCount(section.footer.props.stock, "bin", {}, "2026-12-29").lines.map(line => [line.name, line.detail])).toEqual([
    ["Pils case", "Untracked stock · MGR has 4 · not counted"],
    ["Pils case", "Lot A · MGR has 4 · not counted"],
    ["Pils case", "Lot B · MGR has 4 · not counted"],
  ]);
});

it.each(["admin", "warehouse"])("material-only and empty-keg bins keep %s's Move stock without offering a beer count", async role => {
  state.roles = [role];
  state.stock = [
    { bin_id: "bin", kind: "material", stock_id: "malt", lot_id: "lot", keg_size: null, lot_code: "M1", name: "Malt", qty: 1.2345, unit: "lb" },
    { bin_id: "bin", kind: "keg", stock_id: "pool", lot_id: null, keg_size: "half_bbl", lot_code: null, name: "Empty kegs", qty: 6, unit: "keg" },
  ];
  const page = await LocationPage({ params: Promise.resolve({ id: "location" }), searchParams: Promise.resolve({}) });
  const html = render(page);
  expect(html).toContain("1.2345 lb");
  expect(html).toContain("6 keg");
  expect(html).not.toMatch(/>Count</);
  // This location has one bin: the section explains why Move stock needs another.
  expect(html).toContain("Moving stock needs at least two bins");
  expect(html).not.toContain("Nothing is stored");
});

it("opens Move stock from the taproom pages' link", async () => {
  for (const [moveStock, open] of [[undefined, false], ["1", true]] as const) {
    const page = await LocationPage({ params: Promise.resolve({ id: "location" }), searchParams: Promise.resolve({ moveStock }) });
    expect(page.props.bins.props.footer.props.autoOpen).toBe(open);
  }
});
it("pricing shared tables draw a group's pour as a column by its name, with a cell on that group", async () => {
  const page = await PricingPage();
  expect(page.type).toBe(PriceGroupsView);
  const html = render(page);
  expect(html).toMatch(/>Pour · Pint<\/th>/);
  expect(html.match(/placeholder="—"/g)).toHaveLength(2);
});
it.each([
  { roles: ["sales"], prices: false, pours: false },
  { roles: ["pricing_manager"], prices: true, pours: false },
  { roles: ["sales", "pricing_manager"], prices: true, pours: true },
  { roles: ["admin"], prices: true, pours: true },
])("pricing gives $roles the additive price and pour controls", async ({ roles, prices, pours }) => {
  state.roles = roles;
  const page = await PricingPage();
  const html = render(page);
  if (prices) {
    expect(html).toContain("New price group");
    expect(html).toContain('inputMode="decimal"');
    expect(state.calls).toContain("list_brands");
  } else {
    expect(html).not.toMatch(/New price group|<input/);
    expect(state.calls).not.toContain("list_brands");
  }
  const channel = page.props.model.channel;
  const row = channel.rows[0];
  const price = render(page.props.renderCell(channel, row, 0, "12.50"));
  if (!prices) {
    expect(price).toContain("$12.50");
    expect(price).not.toContain("<input");
  }
  const missingPour = page.props.renderAddPour(row, "Half");
  if (pours) {
    expect(render(missingPour)).toContain("Half pour to Core");
  } else {
    expect(missingPour).toBe("—");
  }
});

it("explicit null suppresses new shared view fixture actions", async () => {
  const catalog = await CatalogPage();
  const customers = await CustomersPage();
  expect(render(createElement(CatalogView, { model: catalog.props.model, createAction: null }))).not.toContain("New brand");
  expect(render(createElement(CustomersView, { model: customers.props.model, createAction: null }))).not.toContain("New customer");
});


it("asks the registered customer query for the missing-email subset", async () => {
  const page = await CustomersPage({ searchParams: Promise.resolve({ missingEmail: "1" }) });
  expect(state.customerInput).toEqual({ missingPortalEmail: true, q: "" });
  expect(page.type).toBe(CustomersView);
  expect(page.props.model.missingPortalEmail).toBe(true);
});

// #994: Customers, Recipes, Vendors and Materials on hand pass ?q= to their list query, as Catalog does.
it("passes the Customers search to list_customers and keeps ?missingEmail in the form", async () => {
  const html = render(await CustomersPage({ searchParams: Promise.resolve({ q: " buy ", missingEmail: "1" }) }));
  expect(state.customerInput).toEqual({ missingPortalEmail: true, q: "buy" });
  expect(html).toContain('value="buy"');
  expect(html).toContain('name="missingEmail" value="1"');
});
// #2877: Admin and Sales open the list from Customers. Search and filter keep each other.
it.each([
  { roles: ["admin"], shown: true }, { roles: ["sales"], shown: true },
  { roles: ["warehouse"], shown: false }, { roles: ["pricing_manager"], shown: false },
])("offers $roles the missing portal login filter on Customers: $shown", async ({ roles, shown }) => {
  state.roles = roles;
  const all = render(await CustomersPage({ searchParams: Promise.resolve({ q: "buy" }) }));
  expect(all.includes('href="/customers?q=buy&amp;missingEmail=1">Missing a portal login email<')).toBe(shown);
  expect(all).not.toContain("All customers<");
});
it("offers All customers while the missing portal login filter is on, even when it finds nobody", async () => {
  const filtered = render(await CustomersPage({ searchParams: Promise.resolve({ q: "buy", missingEmail: "1" }) }));
  expect(filtered).toContain('href="/customers?q=buy">All customers<');
  expect(filtered).not.toContain(">Missing a portal login email<");
  state.noCustomers = true;
  const empty = render(await CustomersPage({ searchParams: Promise.resolve({ missingEmail: "1" }) }));
  expect(empty).toContain("All customers have a portal login email");
  expect(empty).toContain('href="/customers">All customers<');
});
it("offers the missing portal login filter only when there are customers to filter or a search is on", async () => {
  state.noCustomers = true;
  const none = render(await CustomersPage());
  expect(none).toContain("No customers yet");
  expect(none).not.toContain(">Missing a portal login email<");
  const search = render(await CustomersPage({ searchParams: Promise.resolve({ q: "buy" }) }));
  expect(search).toContain("No customers match");
  expect(search).toContain(">Missing a portal login email<");
});
it.each([
  ["list_recipes", RecipesPage, { q: "west", sort: "newest" }, "No recipes match"],
  ["list_vendors_and_contracts", VendorsPage, { q: "west" }, "No vendors match"],
  ["list_materials", MaterialsPage, { includeInactive: true, q: "west" }, "No materials match"],
] as const)("passes the search to %s and says nothing matches", async (name, Page, input, empty) => {
  const html = render(await Page({ searchParams: Promise.resolve({ q: " west " }) }));
  expect(state.inputs[name]).toEqual(input);
  expect(html).toContain('value="west"');
  expect(html).toContain(empty);
});

it.each([
  { roles: ["admin"], mayOrder: true },
  { roles: ["warehouse"], mayOrder: true },
  { roles: ["brewer"], mayOrder: false },
  { roles: ["brewer", "warehouse"], mayOrder: true },
])("Materials empty recovery respects the actual page permissions for $roles", async ({ roles, mayOrder }) => {
  state.roles = roles;
  const page = await MaterialsPage({ searchParams: Promise.resolve({}) });
  const html = render(page);
  expect(html).toContain("No materials yet");
  expect(html).toContain("Add material");
  expect(html.includes('href="/purchase-orders"')).toBe(mayOrder);
  expect(page.props.model.purchaseOrdersHref).toBe(mayOrder ? "/purchase-orders" : null);
  const filtered = render(await MaterialsPage({ searchParams: Promise.resolve({ q: "missing" }) }));
  expect(filtered).toContain("No materials match");
  expect(filtered).not.toContain('href="/purchase-orders"');
});
// #1021 review: a search with text offers a way back to the whole list, keeping the other params.
it("offers Clear search while a search is on, and keeps the other params", async () => {
  const html = render(await CustomersPage({ searchParams: Promise.resolve({ q: "buy", missingEmail: "1" }) }));
  expect(html).toMatch(/href="\?missingEmail=1"[^>]*>Clear search</);
  expect(render(await CustomersPage({ searchParams: Promise.resolve({}) }))).not.toContain("Clear search");
});
// #1021 review: a list with no records and no search has nothing to search.
it.each([["Recipes", RecipesPage], ["Vendors", VendorsPage], ["Materials", MaterialsPage]] as const)("%s draws no search box while the list is empty and unsearched", async (_, Page) => {
  expect(render(await Page({ searchParams: Promise.resolve({}) }))).not.toContain('role="search"');
});
it("says no contracts match when a vendor search finds none", async () => {
  const html = render(await VendorsPage({ searchParams: Promise.resolve({ q: "west" }) }));
  expect(html).toContain("No contracts match");
  expect(html).not.toContain("No contracts yet");
});

// docs/plans/list-filters.md: the URL's search, sort and category reach list_brands; a bad or missing sort falls back to newest.
it("passes Catalog's URL filters to list_brands", async () => {
  const page = await CatalogPage({ searchParams: Promise.resolve({ q: " hazy ", sort: "bogus", category: "Core" }) });
  expect(state.brandInput).toEqual({ q: "hazy", sort: "newest", category: "Core", uncategorized: false });
  const html = render(page);
  expect(html).toContain('value="hazy"');
  // Sort and Category are ScopePick selects (#965): each option carries the
  // link that changes only that setting, keeping the search and the other one.
  const scopes = page.props.controls.props.scopes as { label: string; options: { value: string; href?: string }[] }[];
  const href = (label: string, value: string) => scopes.find((s) => s.label === label)?.options.find((o) => o.value === value)?.href;
  expect(href("Sort", "abv")).toBe("/catalog?q=hazy&sort=abv&category=Core");
  // Newest is the default, so only the other sorts appear in a link.
  expect(href("Sort", "name")).toBe("/catalog?q=hazy&sort=name&category=Core");
  expect(href("Sort", "newest")).toBe("/catalog?q=hazy&category=Core");
  expect(href("Category", "")).toBe("/catalog?q=hazy");
  // Uncategorized drops the category, and picking a category drops Uncategorized.
  expect(href("Category", UNCATEGORIZED)).toBe("/catalog?q=hazy&uncategorized=1");
  const uncategorized = await CatalogPage({ searchParams: Promise.resolve({ uncategorized: "1" }) });
  expect(state.brandInput).toEqual({ q: "", sort: "newest", category: "", uncategorized: true });
  const picked = (uncategorized.props.controls.props.scopes as typeof scopes).find((s) => s.label === "Category")?.options.find((o) => o.value === "Core")?.href;
  expect(picked).toBe("/catalog?category=Core");
});
it("routes list: an assigned route not yet departed is a row link; Resume and Assign stay verbs (#1026)", async () => {
  const html = render(await RoutesPage({ searchParams: Promise.resolve({}) }));
  expect(html).toMatch(/<a[^>]*href="\/routes\/planned"[^>]*>(?:(?!<\/a>)[\s\S])*North loop · Sep 11, 2026/);
  expect(html).toMatch(/<a[^>]*href="\/routes\/gone"[^>]*>Resume<span/);
  expect(html).toMatch(/<a[^>]*href="\/routes\/nobody"[^>]*>Assign<span/);
  // Every stop has an outcome: Return opens the route, where the driver records the truck back (#1505).
  expect(html).toMatch(/<a[^>]*href="\/routes\/done"[^>]*>Return<span/);
  // "Open" is the Status pick's value; the route row itself has no Open verb.
  expect(html).not.toMatch(/<(?:a|button)\b[^>]*>Open<\/(?:a|button)>/);
});
it("routes list: a planned route names its driver by roster email, or says the driver left the team (#1124)", async () => {
  const html = render(await RoutesPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain("0 stops · sam@example.test");
  expect(html).toContain("0 stops · driver not on the team");
  expect(html).not.toMatch(/driver driver-/);
});
it("offers only planned routes for an order still waiting for assignment", async () => {
  const open = (add: string) => NewRoutePage({ searchParams: Promise.resolve({ add }) });
  const html = render(await open("deferred"));
  expect(html).toContain('href="/routes/planned?add=deferred"');
  expect(html).toContain("North loop · Sep 11, 2026");
  expect(html).toContain("sam@example.test");
  expect(html).not.toMatch(/href="\/routes\/(gone|done)\?/);
  expect(render(await open("already-routed"))).not.toContain("North loop");
});
it("routes list: a waiting order says when its invoice still waits for a delivery", async () => {
  const text = render(await RoutesPage({ searchParams: Promise.resolve({}) })).replace(/<[^>]+>/g, " ");
  expect(text).toMatch(/ORD-0012 · Ridgeline\s+Not invoiced · no route yet/);
  expect(text).toMatch(/ORD-0013 · Ridgeline\s+No route yet/);
});
it("encodes a Catalog category with a space and an ampersand in its scope link", async () => {
  const page = await CatalogPage({ searchParams: Promise.resolve({ q: "hazy", sort: "abv" }) });
  const scopes = page.props.controls.props.scopes as { label: string; options: { value: string; href?: string }[] }[];
  const category = scopes.find((s) => s.label === "Category")?.options.find((o) => o.value === "Barrel & Wood");
  expect(category?.href).toBe("/catalog?q=hazy&sort=abv&category=Barrel+%26+Wood");
});

it("prefills Record movement from a link only with a real destination state", async () => {
  const prefilled = async (destState: string | string[]) => {
    const page = await InventoryPage({ searchParams: Promise.resolve({ recordMovement: "1", destState }) } as unknown as Parameters<typeof InventoryPage>[0]);
    return (page.props.createAction as { props: { initial: { destState?: string } } }).props.initial.destState;
  };
  expect(await prefilled("pa")).toBe("PA");
  expect(await prefilled("ZZ")).toBeUndefined();
  expect(await prefilled(["PA", "OH"])).toBeUndefined();
});

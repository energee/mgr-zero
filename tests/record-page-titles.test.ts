// Execute the real page and metadata declarations at their authorized read boundary.
// Next resolves not-found metadata only when metadata itself rejects the missing record.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { CommandError } from "@/lib/commands/registry";
import { isUuid } from "@/lib/uuid";
import { orNotFound, orNull } from "@/lib/mgr/not-found";
import { navTitle } from "@/lib/mgr/nav";
import { periodLabel, periodRange } from "@/lib/compliance-period";
import { basePickOptions, recipeCopyState, recipePageTitle } from "@/lib/mgr/recipe-view";
import { invoiceTitle } from "@/lib/mgr/invoice-view";
import { invoiceIsCreditable } from "@/lib/mgr/invoice-state";
import { docNo, poNo, runNo, trfNo } from "@/lib/mgr/doc-no";
import { nameWithAlias } from "@/lib/mgr/labels";
import { routeTitle } from "@/app/(app)/routes/labels";
import { toPostedReceiptViewProps } from "@/lib/mgr/receipt-view";
import { purchaseOrderCorrectionIssue } from "@/lib/mgr/supply-workflow";
import { noMembershipModel, portalStaffOnlyModel } from "@/lib/mgr/entry-view";
import { numberedHistoryPage, pageNumber, pageSize } from "@/lib/mgr/history-page";
import { breweryDate } from "@/lib/date-format";
import { batchLabel } from "@/lib/mgr/doc-no";

const ROOT = join(__dirname, "..");
const MISSING = "afffffff-ffff-4fff-8fff-ffffffffffff";
const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };
const require = createRequire(join(ROOT, "package.json"));
type Render = (props: { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
type PageModule = { default: Render; generateMetadata: Render; metadata?: { title: string } };

/** Compile actual declarations; omit imports so reads use the explicit test boundary, not a database. */
function loadPage(file: string, bindings: Record<string, unknown>): PageModule & Record<string, unknown> {
  const source = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = source.statements.filter((node) => !ts.isImportDeclaration(node)).map((node) => node.getText(source)).join("\n");
  const { outputText } = ts.transpileModule(declarations, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {} as PageModule & Record<string, unknown>;
  new Function("exports", "require", ...Object.keys(bindings), outputText)(exports, require, ...Object.values(bindings));
  return exports;
}


function requestBindings() {
  const calls: string[] = [];
  const query = async (name: string) => {
    calls.push(name);
    if (name === "list_routes") return { routes: [] };
    if (name === "get_compliance_registry") return { brands: [] };
    if (name === "get_gravity_unit") return { effective: "plato" };
    if (name === "list_movements") return { rows: [], nextCursor: null, total: 0 };
    if (name === "portal_catalog") return [];
    if (name === "portal_brands") return [];
    // The Shop page's other reads: planned batches, the buyer's limit and their usual order.
    if (name === "portal_schedule" || name === "portal_suggested_order") return [];
    if (name === "portal_release_share") return null;
    if (name === "get_portal_account") return { shipTos: [], membership: { userId: "actor" }, fulfillmentSource: null };
    if (name.startsWith("list_")) return [];
    throw new CommandError("record not found", 404, "not_found");
  };
  const ctx = { roles: ["admin"], userId: "actor", breweryId: "brewery" };
  const bindings: Record<string, unknown> = {
    cache, notFound, redirect, orNotFound, orNull, isUuid, navTitle, docNo, poNo, runNo, trfNo, nameWithAlias, routeTitle, toPostedReceiptViewProps, purchaseOrderCorrectionIssue, periodLabel, periodRange, recipePageTitle, invoiceTitle, invoiceIsCreditable, numberedHistoryPage, pageNumber, pageSize, breweryDate,
    getActiveBrewery: async () => ({ id: "brewery", roles: ["admin"], timeZone: "UTC" }),
    buildContext: async () => ctx,
    getPortalContext: async () => ({ customer: { customerId: "customer" }, ctx }),
    runPageQuery: query, runCommand: query,
    requirePagePermission: () => {}, canRun: () => true,
    optionalPageQuery: async () => undefined,
  };
  for (const file of ["orders/order-data.ts", "invoices/invoice-data.ts", "customers/customer-data.ts", "recipes/recipe-data.ts", "locations/location-data.ts", "vendors/vendor-data.ts"]) {
    Object.assign(bindings, loadPage(`app/(app)/${file}`, bindings));
  }
  return { bindings, calls };
}

const RECORDS = [
  ["batches/[id]", "id", "get_brew_day"],
  ["catalog/brands/[id]", "id", "list_brands"],
  ["catalog/brands/[id]/skus", "id", "list_brands"],
  ["catalog/formats/[id]", "id", "get_format_composition"],
  ["cellar/[occupancyId]/reading", "occupancyId", "list_occupancies"],
  ["cellar/vessels/[id]", "id", "list_vessels"],
  ["compliance/lots/[id]", "id", "trace_lot"],
  ["compliance/material-lots/[id]", "id", "trace_material_lot"],
  ["customers/[id]", "id", "get_customer"],
  ["inventory/[id]", "id", "get_inventory_sku"],
  ["invoices/[id]", "id", "get_invoice"],
  ["invoices/[id]/mapping", "id", "get_invoice"],
  ["invoices/[id]/return", "id", "get_invoice"],
  ["kegs/customers/[customerId]", "customerId", "get_customer"],
  ["locations/[id]", "id", "list_locations"],
  ["menu/item/[formatId]", "formatId", "list_pos_locations"],
  ["orders/[id]", "id", "get_order"],
  ["orders/[id]/complete", "id", "get_order"],
  ["orders/[id]/confirm", "id", "get_order"],
  ["orders/[id]/edit", "id", "get_order"],
  ["orders/[id]/pick", "id", "get_order"],
  ["orders/[id]/restock", "id", "get_order"],
  ["orders/[id]/ship", "id", "get_order"],
  ["packaging/[id]", "id", "get_packaging_run"],
  ["proposals/[id]", "id", "get_proposal_status"],
  ["settings/agents/activity/[id]", "id", "get_agent_session"],
  ["purchase-orders/[id]", "id", "get_purchase_order"],
  ["purchase-orders/[id]/edit", "id", "get_purchase_order"],
  ["recipes/[id]", "id", "get_recipe"],
  ["routes/[id]", "id", "list_routes"],
  ["settings/pos/sales/[id]", "id", "get_pos_sale"],
  ["transfers/[id]", "id", "get_stock_transfer"],
  ["vendors/[id]", "id", "list_vendors_and_contracts"],
  ["work/deliveries/[id]", "id", "get_delivery_stop"],
  ["work/deliveries/[id]/return", "id", "get_delivery_stop"],
] as const;

/** Pages whose body is a shared component (the page and a sheet both mount it): the page only returns the element, so the read boundary is the component. */
const DETAIL_BODY: Record<string, [file: string, name: string]> = {
  "catalog/brands/[id]": ["catalog/brands/[id]/brand-detail.tsx", "BrandDetail"],
  "customers/[id]": ["customers/[id]/customer-detail.tsx", "CustomerDetail"],
};

function dynamicPages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return dynamicPages(path);
    return entry.name === "page.tsx" && path.includes("[") ? [path] : [];
  });
}

describe("missing-record browser metadata", () => {
  it("covers every dynamic staff record route and the period and missing-address validators", () => {
    const root = join(ROOT, "app/(app)");
    const actual = dynamicPages(root).map((path) => path.slice(root.length + 1, -"/page.tsx".length)).sort();
    expect(actual).toEqual([...RECORDS.map(([route]) => route), "compliance/[period]", "[...missing]"].sort());
  });

  it.each(RECORDS)("%s rejects missing metadata and rendering at the authorized read boundary", async (route, parameter, primary) => {
    const { bindings, calls } = requestBindings();
    const body = route in DETAIL_BODY ? DETAIL_BODY[route] : undefined;
    if (body) Object.assign(bindings, loadPage(`app/(app)/${body[0]}`, bindings));
    const page = loadPage(`app/(app)/${route}/page.tsx`, bindings);
    const props = { params: Promise.resolve({ [parameter]: MISSING }), searchParams: Promise.resolve({}) };
    await expect(page.generateMetadata(props)).rejects.toMatchObject(NOT_FOUND);
    expect(calls).toContain(primary);
    const render = body ? () => (bindings[body[1]] as (p: { id: string }) => Promise<unknown>)({ id: MISSING }) : () => page.default(props);
    await expect(render()).rejects.toMatchObject(NOT_FOUND);
  });

  it.each(["portal/orders/[id]", "portal/invoices/[id]", "portal"])("%s rejects missing customer-owned records in metadata", async (route) => {
    const { bindings, calls } = requestBindings();
    const page = loadPage(`app/(portal)/${route}/page.tsx`, bindings);
    const props = { params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({ reorder: MISSING }) };
    await expect(page.generateMetadata(props)).rejects.toMatchObject(NOT_FOUND);
    await expect(page.default(props)).rejects.toMatchObject(NOT_FOUND);
    const primary = route.includes("invoices") ? "portal_invoice" : "portal_order";
    expect(calls).toContain(primary);
  });

  it("rejects malformed compliance periods during metadata resolution", async () => {
    const { bindings } = requestBindings();
    const page = loadPage("app/(app)/compliance/[period]/page.tsx", bindings);
    await expect(page.generateMetadata({ params: Promise.resolve({ period: "2026-13" }), searchParams: Promise.resolve({}) })).rejects.toMatchObject(NOT_FOUND);
  });

  it.each(["(app)", "(portal)"])("%s not-found metadata provides one canonical title without inline title elements", (group) => {
    const file = `app/${group}/not-found.tsx`;
    expect(loadPage(file, {}).metadata).toEqual({ title: "Not found" });
    expect(readFileSync(join(ROOT, file), "utf8")).not.toContain("<title");
  });
});

describe("successful record metadata", () => {
  it.each([
    ["cellar/vessels/[id]", "list_vessels", "Add vessel", "Saved record"],
    ["catalog/brands/[id]", "list_brands", "New brand", "Saved record · Series 7"],
  ])("distinguishes creation and saved records at %s", async (route, primary, creationTitle, savedTitle) => {
    const { bindings } = requestBindings();
    const query = bindings.runCommand as (name: string) => Promise<unknown>;
    // A list_brands row carries its SKUs, which the brand page reads for its releases.
    const read = async (name: string) => name === primary ? [{ id: MISSING, name: "Saved record", ...(primary === "list_brands" && { alias: "Series 7" }), skus: [] }] : query(name);
    const reading = { ...bindings, runCommand: read, runPageQuery: read };
    const body = route in DETAIL_BODY ? DETAIL_BODY[route] : undefined;
    const page = loadPage(`app/(app)/${route}/page.tsx`, body ? { ...reading, ...loadPage(`app/(app)/${body[0]}`, reading) } : reading);
    expect(await page.generateMetadata({ params: Promise.resolve({ id: "new" }), searchParams: Promise.resolve({}) })).toEqual({ title: creationTitle });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title: savedTitle });
  });

  it.each([
    ["catalog/formats/[id]", "get_format_composition", { format: { id: MISSING, name: "Half barrel" } }, "Half barrel"],
    ["catalog/formats/[id]", "get_format_composition", { format: { id: MISSING, name: "Pint", basis: "poured", price_groups: { name: "Core" } } }, "Core · Pint"],
    ["catalog/brands/[id]/skus", "list_brands", [{ id: MISSING, name: "Cedar pale", skus: [], pours: [] }], "Cedar pale · SKUs"],
  ])("names %s after its catalog record", async (route, primary, row, title) => {
    const { bindings } = requestBindings();
    const query = bindings.runCommand as (name: string) => Promise<unknown>;
    const read = async (name: string) => name === primary ? row : query(name);
    const page = loadPage(`app/(app)/${route}/page.tsx`, { ...bindings, runCommand: read, runPageQuery: read });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title });
  });

  it("names the recipe, whichever copy is selected, instead of its section", async () => {
    const { bindings } = requestBindings();
    const data = loadPage("app/(app)/recipes/recipe-data.ts", {
      ...bindings,
      runPageQuery: async (name: string, input: { recipeId: string; version?: number }) => {
        expect(name).toBe("get_recipe");
        expect(input.recipeId).toBe(MISSING);
        return { recipe: { name: "Cedar pale", title: "Cedar pale" }, version: { version: input.version ?? 3 } };
      },
    });
    const page = loadPage("app/(app)/recipes/[id]/page.tsx", { ...bindings, ...data });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({ v: "1" }) })).toEqual({ title: "Cedar pale" });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title: "Cedar pale" });
  });

  // A detail page names its record, not its list.
  it.each([
    ["invoices/[id]", "invoices/invoice-data.ts", "get_invoice", { invoice: { kind: "invoice", invoice_no: 207 } }, "INV-0207"],
    ["invoices/[id]", "invoices/invoice-data.ts", "get_invoice", { invoice: { kind: "credit_memo", invoice_no: 208 } }, "CM-0208"],
    ["customers/[id]", "customers/customer-data.ts", "get_customer", { customer: { name: "Ridgeline Tap Room" }, shipTos: [] }, "Ridgeline Tap Room"],
  ])("names %s after its record", async (route, dataFile, primary, snapshot, title) => {
    const { bindings } = requestBindings();
    const query = bindings.runPageQuery as (name: string) => Promise<unknown>;
    const read = async (name: string) => name === primary ? snapshot : query(name);
    const reading = { ...bindings, runCommand: read, runPageQuery: read };
    const data = loadPage(`app/(app)/${dataFile}`, reading);
    const page = loadPage(`app/(app)/${route}/page.tsx`, { ...reading, ...data });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title });
  });

  it("names an order by its number instead of its section", async () => {
    const { bindings } = requestBindings();
    const read = async () => ({ order: { id: MISSING, order_no: 246 } });
    const reading = { ...bindings, runPageQuery: read };
    const page = loadPage("app/(app)/orders/[id]/page.tsx", { ...reading, ...loadPage("app/(app)/orders/order-data.ts", reading) });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title: "ORD-0246" });
  });

  // Each title is the heading its page draws, from the read the page already makes.
  const RECEIPT = { id: "receipt", received_on: "2026-12-20", receipt_lines: [] };
  const PO = { id: MISSING, po_no: 3, vendor: { name: "Fictional Hop Supply" }, status: "sent", lines: [], receipts: [RECEIPT], correction_receipt: RECEIPT };
  const STOP = { stop_no: 2, routes: { name: "North loop" } };
  it.each([
    ["packaging/[id]", "get_packaging_run", { run: { run_no: 1, brand_name: "Cedar pale" }, outputs: [], lot: null }, {}, "RUN-0001 · Cedar pale"],
    ["purchase-orders/[id]", "get_purchase_order", PO, {}, "PO-0003 · Fictional Hop Supply"],
    ["purchase-orders/[id]", "get_purchase_order", { ...PO, vendor: null }, { receipt: "receipt" }, "PO-0003 · receipt Dec 20, 2026"],
    ["purchase-orders/[id]", "get_purchase_order", PO, { correctReceipt: "receipt" }, "PO-0003 · correct receipt"],
    // A correction that is refused shows the posted receipt instead, and so does its tab.
    ["purchase-orders/[id]", "get_purchase_order", { ...PO, status: "cancelled" }, { correctReceipt: "receipt" }, "PO-0003 · receipt Dec 20, 2026"],
    ["purchase-orders/[id]/edit", "get_purchase_order", PO, {}, "Edit PO-0003"],
    ["transfers/[id]", "get_stock_transfer", { transfer: { transfer_no: 4 } }, {}, "TRF-0004"],
    ["routes/[id]", "list_routes", { routes: [{ name: null, delivery_date: "2026-12-23" }] }, {}, "Route · Dec 23, 2026"],
    ["compliance/material-lots/[id]", "trace_material_lot", { lot: { code: "CIT-26" } }, {}, "CIT-26"],
    ["work/deliveries/[id]", "get_delivery_stop", { delivery: STOP, lines: [], invoice: null, signers: [] }, {}, "North loop · Stop 2"],
    ["settings/pos/sales/[id]", "get_pos_sale", { sale: { factKind: "return", externalOrderId: "SQ-9" }, revisions: [] }, {}, "Square return SQ-9"],
  ] as const)("names %s after its record from %s (%#)", async (route, primary, row, searchParams, title) => {
    const { bindings } = requestBindings();
    const query = bindings.runCommand as (name: string) => Promise<unknown>;
    const read = async (name: string) => name === primary ? row : query(name);
    const page = loadPage(`app/(app)/${route}/page.tsx`, { ...bindings, runCommand: read, runPageQuery: read, canRun: () => false });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve(searchParams) })).toEqual({ title });
  });

  it("names a customer's keg balance after the customer", async () => {
    const { bindings } = requestBindings();
    const reading = { ...bindings, runPageQuery: async () => ({ customer: { id: MISSING, name: "Ridgeline Tap Room" }, shipTos: [] }) };
    const page = loadPage("app/(app)/kegs/customers/[customerId]/page.tsx", { ...reading, ...loadPage("app/(app)/customers/customer-data.ts", reading) });
    expect(await page.generateMetadata({ params: Promise.resolve({ customerId: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title: "Ridgeline Tap Room" });
  });

  it.each([
    ["portal", "portal_order", {}, "Order now"],
    ["portal/orders/[id]", "portal_order", { order: { order_no: 246 } }, "ORD-0246"],
    ["portal/invoices/[id]", "portal_invoice", { invoice: { kind: "invoice", invoice_no: 207 } }, "INV-0207"],
    ["portal/invoices/[id]", "portal_invoice", { invoice: { kind: "credit_memo", invoice_no: 208 } }, "CM-0208"],
  ])("names %s for the buyer (%#)", async (route, primary, row, title) => {
    const { bindings } = requestBindings();
    const query = bindings.runCommand as (name: string) => Promise<unknown>;
    const page = loadPage(`app/(portal)/${route}/page.tsx`, { ...bindings, runCommand: async (name: string) => name === primary ? row : query(name) });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title });
  });

  it("names a batch by its number and brand, not its section", async () => {
    const { bindings } = requestBindings();
    const read = async (name: string) => name === "get_brew_day" ? { batch: { id: MISSING, batch_no: 212, brand_name: "Cedar pale" }, occupancy: null } : [];
    const page = loadPage("app/(app)/batches/[id]/page.tsx", { ...bindings, batchLabel, runCommand: read, runPageQuery: read });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title: "B-0212 · Cedar pale" });
  });

  it.each([
    ["locations/[id]", "North warehouse"],
  ])("names %s after its authorized location", async (route, title) => {
    const { bindings } = requestBindings();
    const data = loadPage("app/(app)/locations/location-data.ts", {
      ...bindings,
      runPageQuery: async () => [{ id: MISSING, name: "North warehouse" }],
    });
    const page = loadPage(`app/(app)/${route}/page.tsx`, { ...bindings, ...data });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title });
  });

  it("names vendors/[id] after its authorized vendor", async () => {
    const { bindings } = requestBindings();
    const data = loadPage("app/(app)/vendors/vendor-data.ts", {
      ...bindings,
      runPageQuery: async () => [{ id: MISSING, name: "Fictional Hop Supply" }],
    });
    const page = loadPage("app/(app)/vendors/[id]/page.tsx", { ...bindings, ...data });
    expect(await page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) })).toEqual({ title: "Fictional Hop Supply" });
  });

  it.each([
    ["2026-09", "September 2026 · Compliance"],
    ["2026-Q3", "Q3 2026 · Compliance"],
    ["2026", "2026 · Compliance"],
  ])("labels compliance period %s", async (period, title) => {
    const { bindings } = requestBindings();
    const page = loadPage("app/(app)/compliance/[period]/page.tsx", bindings);
    expect(await page.generateMetadata({ params: Promise.resolve({ period }), searchParams: Promise.resolve({}) })).toEqual({ title });
  });

  it.each([true, false])("matches the no-membership heading for staff=%s", async (staff) => {
    const page = loadPage("app/(auth)/no-membership/page.tsx", {
      getStaffMemberships: async () => staff ? [{}] : [],
      portalStaffOnlyModel,
      noMembershipModel,
    });
    expect(await page.generateMetadata({ params: Promise.resolve({}), searchParams: Promise.resolve({}) })).toEqual({ title: staff ? "Portal is for customers" : "No brewery yet" });
  });
});

// The invoice page offers Return only on a creditable invoice; the return page refuses the rest the same way.
describe("the return page takes only a creditable invoice", () => {
  const open = (invoice: Record<string, unknown>) => {
    const { bindings } = requestBindings();
    const read = async (name: string) => name === "get_invoice" ? { invoice: { id: MISSING, invoice_no: 207, shipment_id: null, kind: "invoice", paid_at: null, qbo_sync_status: "pushed", ...invoice }, lines: [] } : [];
    const reading = { ...bindings, runCommand: read, runPageQuery: read };
    const page = loadPage("app/(app)/invoices/[id]/return/page.tsx", { ...reading, ...loadPage("app/(app)/invoices/invoice-data.ts", reading) });
    return page.generateMetadata({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve({}) });
  };
  const back = { digest: expect.stringContaining(`NEXT_REDIRECT;replace;/invoices/${MISSING};`) };

  it.each([
    ["a historical invoice", { qbo_sync_status: "not_synced" }],
    ["a written-off invoice", { written_off_at: "2026-09-20T12:00:00Z" }],
    ["a credit memo", { kind: "credit_memo" }],
  ])("sends %s back to the invoice", async (_, patch) => {
    await expect(open(patch)).rejects.toMatchObject(back);
  });

  it("opens the form for an invoice still owed", async () => {
    await expect(open({})).resolves.toBeDefined();
  });
});

// /recipes/<id> is the one recipe page: the editor on the current copy, the read-out of an earlier one.
describe("the recipe page picks the editor or the read-out", () => {
  const RecipeEditor = () => null, RecipeView = () => null, KeptEntries = () => null, RefreshOnReturn = () => null;
  type Drawn = { type: unknown; key: string | null; props: Record<string, unknown> };
  /** The page over a recipe whose saved copies are `copies`, newest first; its reads are stubbed at the command boundary. */
  async function open(searchParams: Record<string, string>, copies = [3, 2, 1]) {
    const { bindings } = requestBindings();
    const data = loadPage("app/(app)/recipes/recipe-data.ts", {
      ...bindings,
      runPageQuery: async (_name: string, input: { version?: number }) => {
        if (input.version !== undefined && !copies.includes(input.version)) throw new CommandError("recipe version not found", 404, "not_found");
        const number = input.version ?? copies[0];
        return { recipe: { id: MISSING, name: "Cedar pale", title: "Cedar pale", description: null, brand_id: null, base_recipe_id: null }, startsFrom: null, madeFromThis: [], versions: copies, version: number === undefined ? null : { id: `copy-${number}`, version: number } };
      },
    });
    const page = loadPage("app/(app)/recipes/[id]/page.tsx", {
      ...bindings, ...data, RecipeEditor, RecipeView, KeptEntries, RefreshOnReturn, basePickOptions, recipeCopyState,
      runCommand: async (name: string) => (name === "get_recipe_outcomes" ? { batches: [] } : name === "get_gravity_unit" ? { effective: "plato" } : []),
      toRecipeMaterial: (m: unknown) => m, toWaterProfileOption: (p: unknown) => p, toMaterialCosts: (rows: unknown) => rows,
      toRecipePageModel: (s: { recipe: { name: string } }) => ({ title: s.recipe.name, description: "Pale test 2", saved: "Nov 3, 2026" }),
      versionToDraft: (s: { version: { version: number } | null }) => (s.version ? { copy: s.version.version } : null),
      shouldKeepDraft: (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b),
      loadedNotice: (_outcomes: unknown, version: number) => `loaded ${version}`,
    });
    const drawn = await page.default({ params: Promise.resolve({ id: MISSING }), searchParams: Promise.resolve(searchParams) }) as Drawn;
    if (drawn.type === RecipeView) return drawn;
    return (drawn.props.children as Drawn[]).find(child => child.type === KeptEntries)!.props.children as Drawn;
  }

  it("opens current copies in the same recipe editor so refreshes keep open sheets", async () => {
    const drawn = await open({});
    expect(drawn.type).toBe(RecipeEditor);
    expect((await open({}, [4, 3, 2, 1])).key).toBe(drawn.key);
    expect(drawn.props).toMatchObject({ recipeId: MISSING, title: "Cedar pale", backHref: "/recipes", initial: { copy: 3 }, baseVersionId: "copy-3", page: { description: "Pale test 2", saved: "Nov 3, 2026" } });
    expect(drawn.props.loaded).toBeUndefined();
  });

  // A save makes a newer copy, so an address that still said ?v=3 would turn into the read-out of an earlier copy.
  it("sends ?v= naming the current copy to the plain address", async () => {
    await expect(open({ v: "3" })).rejects.toMatchObject({ digest: expect.stringContaining(`NEXT_REDIRECT;replace;/recipes/${MISSING};`) });
  });

  it("reads an earlier copy out read only", async () => {
    const drawn = await open({ v: "2" });
    expect(drawn.type).toBe(RecipeView);
    expect(drawn.props.readOnly).toBe(true);
  });

  it("opens the blank sheet before the first save", async () => {
    const drawn = await open({}, []);
    expect(drawn.type).toBe(RecipeEditor);
    expect(drawn.props.initial).toBeUndefined();
    expect(drawn.props.baseVersionId).toBeNull();
  });

  it("Use this again loads the earlier copy as an unsaved change over the current one", async () => {
    const drawn = await open({ from: "2" });
    expect(drawn.type).toBe(RecipeEditor);
    expect(drawn.props).toMatchObject({ initial: { copy: 3 }, baseVersionId: "copy-3", loaded: { draft: { copy: 2 }, notice: "loaded 2" } });
  });

  // A ?from= left in the address would load that copy over the next save.
  it("sends a ?from= that names what is already saved to the plain address", async () => {
    await expect(open({ from: "3" })).rejects.toMatchObject({ digest: expect.stringContaining(`NEXT_REDIRECT;replace;/recipes/${MISSING};`) });
  });

  it("is not found when ?from= or ?v= names no saved copy", async () => {
    await expect(open({ from: "9" })).rejects.toMatchObject(NOT_FOUND);
    await expect(open({ v: "9" })).rejects.toMatchObject(NOT_FOUND);
  });

  it("has no separate new-version route", () => {
    expect(readdirSync(join(ROOT, "app/(app)/recipes/[id]"))).not.toContain("new");
  });
});

describe("the brand page reads the beer's label only for a member who may", () => {
  it.each([
    ["reads it when get_brand_label is allowed", true],
    ["skips it, and still loads, when get_brand_label is not", false],
  ])("%s", async (_, mayRead) => {
    const { bindings } = requestBindings();
    const query = bindings.runCommand as (name: string) => Promise<unknown>;
    const read = async (name: string) => name === "list_brands" ? [{ id: MISSING, name: "Lantern", skus: [] }] : query(name);
    const optional: string[] = [];
    const label = { label: null, canTrackLabels: true };
    const detail = loadPage("app/(app)/catalog/brands/[id]/brand-detail.tsx", {
      ...bindings, runCommand: read, runPageQuery: read,
      canRun: (_ctx: unknown, name: string) => name !== "get_brand_label" || mayRead,
      optionalPageQuery: async (name: string) => { optional.push(name); return name === "get_brand_label" ? label : undefined; },
    });
    const data = await (detail.findBrandPageData as (id: string) => Promise<{ brand: { id: string }; label: unknown }>)(MISSING);
    expect(data.brand.id).toBe(MISSING);
    expect(optional.includes("get_brand_label")).toBe(mayRead);
    expect(data.label).toEqual(mayRead ? label : undefined);
  });
});

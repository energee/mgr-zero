import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import "../lib/commands/all";
import { canRun, getCommandDefinition, type Ctx, type StaffRole } from "../lib/commands/registry";
import { hasAnyRole, onlyRoles } from "../lib/mgr/roles";
import { qboInvoicePresentation, qboStaffInvoiceLink } from "../lib/mgr/qbo-ui";
import { waterProfilesBack } from "../lib/mgr/water-profiles-view";
import { searchDestinations } from "../lib/mgr/search-palette-state";
import { WeeklyCountDraftView, WeeklyCountView } from "../components/mgr/views/weekly-count";
import { weeklyCount } from "./fixtures/taproom";
import { ChatPersonalPreferencesView } from "../components/mgr/views/chat";
import { personalChatPreferences } from "./fixtures/chat";
import { defaultWorkKinds } from "../lib/commands/landings";
import AppLayout from "../app/(app)/layout";
import TodayPage from "../app/(app)/page";
import BeerPage from "../app/(app)/beer/page";
import LocationsPage from "../app/(app)/locations/page";
import ChatPreferencesPage from "../app/(app)/settings/chat/preferences/page";
import TaproomPage from "../app/(app)/taproom/page";
import TapBoardPage from "../app/(app)/taproom/board/page";
import ReplenishmentPage from "../app/(app)/replenishment/page";
import TransfersPage from "../app/(app)/transfers/page";
import InvoiceDetailPage from "../app/(app)/invoices/[id]/page";
import { RefreshOnReturn } from "../components/mgr/refresh-on-return";
import { SearchSheet } from "../components/mgr/search-palette";
import type * as PageQuery from "../lib/mgr/page-query";

const pageState = vi.hoisted(() => ({
  roles: ["taproom"] as StaffRole[],
  calls: [] as string[],
  quickBooks: { connected: false, state: "disconnected", realmLabel: null as string | null },
  unsent: 0,
  taprooms: [{ id: "tap", name: "Taproom" }],
  failing: [] as string[],
  taps: [] as { sku_id: string; sku_name: string }[],
  skus: [] as { id: string; name: string; active: boolean; format_volume: { bbl_per_unit: number } }[],
  stock: [] as { skuId: string; qty: number | string }[],
  priorCount: null as { id: string; counted_on: string } | null,
  receiptLines: null as Record<string, unknown>[] | null,
}));
vi.mock("@/lib/brewery", () => ({
  getActiveBrewery: async () => ({ id: "brewery", name: "Brewery", roles: pageState.roles, timeZone: "America/New_York", gravityUnit: "plato", myGravityUnit: null }),
}));
vi.mock("@/lib/commands/context", () => ({
  buildContext: async () => ({ userId: "actor", breweryId: "brewery", roles: pageState.roles }),
}));
vi.mock("@/lib/auth/request-context", () => ({
  getRequestIdentity: async () => ({ userId: "actor", email: "staff@example.test" }),
  getStaffMemberships: async () => [],
}));
vi.mock("@/lib/auth/invite", () => ({ shellInvitationCount: async () => 0 }));
vi.mock("@/lib/mgr/sidebar-state", () => ({ sidebarOpenFromCookie: async () => true }));
vi.mock("@/app/(auth)/actions", () => ({ switchBrewery: async () => undefined }));
vi.mock("@/lib/mgr/page-query", async importOriginal => {
  const runPageQuery = async (name: string, input?: { taproomLocationId?: string }) => {
    pageState.calls.push(name);
    switch (name) {
      case "get_today": return [];
      case "get_beer_overview": return input?.taproomLocationId ? { taproomStock: pageState.stock } : { fgShortages: 0, taproomBelowPar: 0, openTaps: 0, openOccupancies: 0, kegsOut: 0 };
      case "list_open_taps": return pageState.taps;
      case "list_tap_history": return [];
      case "list_skus": return pageState.skus;
      case "list_bins": return [{ id: "dry", name: "Dry", for_taproom: false }, { id: "bin", name: "Cold", for_taproom: true }];
      case "get_taproom_variance": return { as_of: "2026-10-16T12:00:00Z", reason: null, rows: [], periods: [] };
      case "list_locations": return pageState.taprooms.map(taproom => ({ ...taproom, uses: ["taproom"] }));
      case "get_notification_preferences": return { preferences: [], quietStart: null, quietEnd: null, timezone: "America/New_York", link: null, installationActive: false, breweryQuietHours: null };
      case "get_taproom_count_snapshot": return { revision: "revision", counted_on: "2026-10-16", prior_count: pageState.priorCount, lines: [] };
      case "get_taproom_print_labels": return [{ bin_id: "bin", sku_id: "sku", lot_id: "lot", lot_code: "LOT-797" }];
      case "get_taproom_draft_projection": return null;
      case "list_taproom_counts": return [];
      case "get_taproom_count": return {
        id: "count", root_id: "count", location_id: "tap", counted_on: "2026-10-16", counted_by: "actor", created_at: "2026-10-16T12:00:00Z", correction_eligible: false,
        lines: pageState.receiptLines ?? [{ id: "line", bin_id: "bin", sku_id: "sku", lot_id: "lot", lot_code: "LOT-797", qty_before: 3, qty_counted: 3, movement_id: null, bbl: null }],
      };
      case "get_invoice": return {
        invoice: { id: "invoice", kind: "invoice", invoice_no: 797, issued_on: "2026-10-16", due_on: null, paid_at: null, qbo_sync_status: "pending", qbo_remote_state: "live", breweries: { name: "Demo", invoice_address: null }, customers: null },
        lines: [], payments: [], hasPendingPush: false, wasPushedToQbo: false, localPaidCents: 0, localCreditCents: 0, quickbooksLink: null,
      };
      case "list_invoice_questions": return [];
      case "list_agent_proposals": return [];
      case "get_qbo_connection": return pageState.quickBooks;
      case "list_invoices": return { rows: [], nextCursor: null, total: pageState.unsent };
      case "get_first_run_state": return { hasLocation: true, hasBrand: true };
      default: throw new Error(`Unexpected page query: ${name}`);
    }
  };
  return {
    ...(await importOriginal<typeof PageQuery>()),
    runPageQuery,
    optionalPageQuery: async (name: string) => pageState.failing.includes(name) ? undefined : runPageQuery(name),
  };
});

beforeEach(() => { Object.assign(pageState, { roles: ["taproom"], calls: [], taps: [], skus: [], stock: [], priorCount: null, receiptLines: null, failing: [], unsent: 0, quickBooks: { connected: false, state: "disconnected", realmLabel: null } }); });

function includesElement(value: unknown, type: unknown): boolean {
  if (Array.isArray(value)) return value.some(child => includesElement(child, type));
  if (!isValidElement(value)) return false;
  const element = value as ReactElement<Record<string, unknown>>;
  return element.type === type || Object.values(element.props).some(child => includesElement(child, type));
}

describe("live page exclusion decisions", () => {
  it("orders saved count packages like the worksheet while retaining printed lot row numbers and effective quantities", async () => {
    const line = (id: string, name: string, brandId: string, brandName: string, counted: number, movementType = "depletion") => ({
      id, sku_id: id, sku_name: name, brand_id: brandId, brand_name: brandName,
      bin_id: "bin", bin_name: "Cold", lot_id: "lot", lot_code: "PRIVATE-LOT",
      qty_before: 12, qty_counted: counted, excess_counted: null, movement_id: `movement-${id}`,
      movement_type: movementType, bbl: -.38709676,
    });
    // Renaming a beer does not rename its old SKU, while a new package may use the new name.
    pageState.receiptLines = [
      line("lion-keg", "Lion · Keg", "lion", "Lion", 8),
      line("masai-keg", "Masai Giraffe · Sixtel", "masai", "Masai Giraffe", 10, "destruction"),
      line("masai-case", "Animal #31 · Case", "masai", "Masai Giraffe", 8),
    ];
    const params = { searchParams: Promise.resolve({ location: "tap", count: "count" }) };
    const receipt = (await TaproomPage(params)).props.model.receipt;
    expect(receipt.lines.map((row: { key: string }) => row.key)).toEqual(["lion-keg", "masai-case", "masai-keg"]);
    expect(receipt.lines[1]).toMatchObject({ detail: "Worksheet row 3", recorded: 12, counted: 8, result: "4 sold · 0.39 bbl" });
    expect(receipt.lines[2]).toMatchObject({ detail: "Worksheet row 2", result: "2 destroyed · 0.39 bbl" });
    pageState.receiptLines[2] = { ...pageState.receiptLines[2], qty_counted: 11, bbl: -.09677419 };
    expect((await TaproomPage(params)).props.model.receipt.lines[1]).toMatchObject({ counted: 11, result: "1 sold · 0.10 bbl" });
  });

  it("mounts Search only when another held role permits it", async () => {
    expect(includesElement(await AppLayout({ children: null }), SearchSheet)).toBe(false);
    pageState.roles = ["taproom", "brewer"];
    expect(includesElement(await AppLayout({ children: null }), SearchSheet)).toBe(true);
  });

  it("refuses Taproom on Replenishment and Transfers by their menu names (#2525)", async () => {
    await expect(ReplenishmentPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({ digest: expect.stringContaining("/denied?for=Replenishment&") });
    await expect(TransfersPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({ digest: expect.stringContaining("/denied?for=Transfers&") });
  });

  it("chooses taproom Today only for taproom-only staff", async () => {
    await TodayPage({ searchParams: Promise.resolve({}) });
    expect(pageState.calls).toContain("list_locations");
    expect(pageState.calls).not.toContain("get_today");
    pageState.roles = ["taproom", "brewer"]; pageState.calls = [];
    await TodayPage({ searchParams: Promise.resolve({}) });
    expect(pageState.calls).toEqual(["get_today", "list_agent_proposals"]);
  });

  it("draws Today's three rows for each taproom, each opening its own (#2788)", async () => {
    const one = pageState.taprooms;
    onTestFinished(() => { pageState.taprooms = one; });
    const rows = async () => (await TodayPage({ searchParams: Promise.resolve({}) })).props.children[0].props.model.rows as { detail: string; href: string }[];
    const hrefs = (id: string) => [`/taproom/board?location=${id}`, `/taproom?location=${id}`, `/taproom/variance?location=${id}&weeks=4`];
    expect((await rows()).map(row => row.href)).toEqual(hrefs("tap"));

    pageState.taprooms = [{ id: "demo", name: "Demo Taproom" }, { id: "river", name: "Riverside Garden Bar" }];
    pageState.calls = [];
    const both = await rows();
    expect(both.map(row => row.href)).toEqual([...hrefs("demo"), ...hrefs("river")]);
    expect(both.map(row => row.detail.split(" · ")[0])).toEqual([...Array(3).fill("Demo Taproom"), ...Array(3).fill("Riverside Garden Bar")]);
    expect(pageState.calls.filter(name => name === "list_agent_proposals")).toHaveLength(1);

    pageState.taprooms = [];
    expect(renderToStaticMarkup(await TodayPage({ searchParams: Promise.resolve({}) }))).toContain("No taproom location is available");
  });

  const todayHtml = async (roles: StaffRole[]) => {
    pageState.roles = roles;
    return renderToStaticMarkup((await TodayPage({ searchParams: Promise.resolve({}) })).props.children[0]);
  };

  it("counts the invoices waiting for QuickBooks on Today for Sales, and only while there are some", async () => {
    pageState.quickBooks = { connected: true, state: "connected", realmLabel: "Books" };
    expect(await todayHtml(["sales"])).not.toContain("not sent to QuickBooks");
    pageState.unsent = 3;
    const html = await todayHtml(["sales"]);
    expect(html).toContain("3 invoices not sent to QuickBooks");
    expect(html).toContain('href="/invoices?status=unsent"');
    expect(html).toContain("No tasks due in your queue");
    pageState.quickBooks = { connected: false, state: "disconnected", realmLabel: null };
    expect(await todayHtml(["sales"])).not.toContain("not sent to QuickBooks");
  });

  // #2812: without QuickBooks every invoice stays unsent, so the count read them all to show nothing.
  it.each(["disconnected", "recovery_required"])("does not count unsent invoices while QuickBooks is %s", async state => {
    pageState.quickBooks = { connected: false, state, realmLabel: null };
    await todayHtml(["sales"]);
    expect(pageState.calls).toContain("get_qbo_connection");
    expect(pageState.calls).not.toContain("list_invoices");
  });

  it.each(["get_qbo_connection", "list_invoices"])("still shows Today when %s fails", async name => {
    Object.assign(pageState, { failing: [name], unsent: 3, quickBooks: { connected: true, state: "connected", realmLabel: "Books" } });
    const html = await todayHtml(["sales"]);
    expect(html).toContain("No tasks due in your queue");
    expect(html).not.toContain("not sent to QuickBooks");
  });

  it("says on Today that QuickBooks needs reconnecting, and links only an Admin to it", async () => {
    pageState.quickBooks = { connected: false, state: "recovery_required", realmLabel: "Books" };
    pageState.unsent = 3;
    const sales = await todayHtml(["sales"]);
    expect(sales).toContain("QuickBooks needs reconnecting");
    expect(sales).not.toContain('href="/settings/accounting"');
    expect(sales).not.toContain("not sent to QuickBooks");
    const admin = await todayHtml(["admin"]);
    expect(admin).toContain("Reconnect QuickBooks");
    expect(admin).toContain('href="/settings/accounting"');
    expect(await todayHtml(["warehouse", "brewer"])).not.toContain("QuickBooks");
  });

  it("passes quiet-hours permission through the live preferences adapter", async () => {
    expect((await ChatPreferencesPage()).props.canSetQuietHours).toBe(false);
    pageState.roles = ["taproom", "brewer"];
    expect((await ChatPreferencesPage()).props.canSetQuietHours).toBe(true);
  });

  it("shows the inventory footer only when a held role grants inventory access", async () => {
    for (const roles of [["brewer"], ["taproom"], ["brewer", "taproom"]] as StaffRole[][]) {
      pageState.roles = roles;
      expect((await LocationsPage()).props.footer, roles.join("+")).toBeNull();
    }
    pageState.roles = ["brewer", "sales"];
    expect((await LocationsPage()).props.footer.props.href).toBe("/inventory");
  });

  it("keeps Taproom destinations when the general Beer landing gains another role", async () => {
    for (const other of ["sales", "brewer"] as const) {
      pageState.roles = ["taproom", other];
      const links = (await BeerPage()).props.model.navs.map((row: { href: string }) => row.href);
      expect(links).toContain("/taproom");
      expect(links).toContain("/taproom/board");
    }
  });

  it("keeps saved lot labels hidden only for taproom-only staff", async () => {
    const params = { searchParams: Promise.resolve({ location: "tap", count: "count" }) };
    expect((await TaproomPage(params)).props.model.receipt.lines[0].detail).not.toContain("LOT-797");
    pageState.roles = ["taproom", "brewer"];
    expect((await TaproomPage(params)).props.model.receipt.lines[0].detail).toContain("LOT-797");
  });

  it("#1117 a first saved count's receipt says in words that there is nothing to compare against", async () => {
    const recorded = (await TaproomPage({ searchParams: Promise.resolve({ location: "tap", count: "count" }) })).props.model.receipt.recorded;
    expect(recorded).toContain(". First count, so there is nothing to compare against.");
    expect(recorded).not.toContain("· first count");
  });

  it("a saved count loads without the draft worksheet it does not draw", async () => {
    await TaproomPage({ searchParams: Promise.resolve({ location: "tap", count: "count" }) });
    expect(pageState.calls).toContain("get_taproom_count");
    for (const draftRead of ["get_taproom_count_snapshot", "get_taproom_print_labels", "get_taproom_draft_projection"]) expect(pageState.calls).not.toContain(draftRead);
    pageState.calls = [];
    const worksheet = await TaproomPage({ searchParams: Promise.resolve({ location: "tap" }) });
    expect(pageState.calls).toContain("get_taproom_count_snapshot");
    // Someone back from asking Warehouse about an over-count sees the corrected stock.
    expect(includesElement(worksheet.props.draft, RefreshOnReturn)).toBe(true);
  });

  it("names our kegs on tap above today's worksheet, and not once today is counted", async () => {
    const params = { searchParams: Promise.resolve({ location: "tap" }) };
    pageState.taps = [{ sku_id: "sku", sku_name: "Porter" }];
    // The worksheet above has no rows, so the page says this keg has none.
    expect((await TaproomPage(params)).props.model.onTap).toEqual({ counted: [], missing: ["1 Porter"] });
    pageState.priorCount = { id: "count", counted_on: "2026-10-16" };
    expect((await TaproomPage(params)).props.model.onTap).toBeUndefined();
  });

  it("offers Move stock on both taproom pages only to a role that may move it", async () => {
    const params = { searchParams: Promise.resolve({ location: "tap" }) };
    for (const [role, href] of [["taproom", undefined], ["warehouse", "/locations/tap?moveStock=1"]] as const) {
      pageState.roles = [role];
      expect((await TaproomPage(params)).props.model.moveStockHref, role).toBe(href);
      expect((await TapBoardPage(params)).props.navigation.moveStockHref, role).toBe(href);
    }
  });

  it("tells the tap board the name of the location's taproom bin", async () => {
    const page = await TapBoardPage({ searchParams: Promise.resolve({ location: "tap" }) });
    expect(page.props.navigation.taproomBin).toBe("Cold");
  });

  it("uses whole-location stock and retains zero-stock and inactive swap choices", async () => {
    pageState.skus = [
      { id: "porter", name: "Porter", active: true, format_volume: { bbl_per_unit: .5 } },
      { id: "stout", name: "Stout", active: false, format_volume: { bbl_per_unit: .25 } },
    ];
    pageState.stock = [{ skuId: "porter", qty: "5" }];
    const page = await TapBoardPage({ searchParams: Promise.resolve({ location: "tap" }) });
    expect(page.props.skus).toEqual([
      { id: "porter", name: "Porter", nominalBbl: .5, active: true, here: 5 },
      { id: "stout", name: "Stout", nominalBbl: .25, active: false, here: 0 },
    ]);
  });

  it("reads invoice questions with the actual registry's union permission", async () => {
    pageState.roles = ["warehouse"];
    await InvoiceDetailPage({ params: Promise.resolve({ id: "invoice" }) });
    expect(pageState.calls).not.toContain("list_invoice_questions");
    pageState.roles = ["warehouse", "sales"]; pageState.calls = [];
    await InvoiceDetailPage({ params: Promise.resolve({ id: "invoice" }) });
    expect(pageState.calls).toContain("list_invoice_questions");
  });
});

// These exclusions deliberately mean a nonempty subset, not “holds this role”.
// Search, Today, lot labels and quiet hours share the taproom-only restriction;
// Locations and Water profiles instead use their destination's positive permission.
describe("role-only exclusions", () => {
  it("never treats an empty membership as an excluded staff member", () => {
    expect(onlyRoles([], ["taproom"])).toBe(false);
    expect(onlyRoles([], ["brewer"])).toBe(false);
  });

  it("accepts a nonempty subset and refuses any role outside the excluded set", () => {
    expect(onlyRoles(["taproom"], ["taproom", "brewer"])).toBe(true);
    expect(onlyRoles(["taproom", "brewer"], ["taproom", "brewer"])).toBe(true);
    expect(onlyRoles(["taproom", "sales"], ["taproom", "brewer"])).toBe(false);
    expect(hasAnyRole(["admin"], ["sales"])).toBe(false);
  });

  it("lifts taproom-only restrictions for every additional staff role", () => {
    expect(onlyRoles(["taproom"], ["taproom"])).toBe(true);
    for (const other of ["admin", "sales", "warehouse", "brewer"] as const) {
      expect(onlyRoles(["taproom", other], ["taproom"]), other).toBe(false);
    }
  });

  it("restores taproom+brewer search destinations and production Today permissions", () => {
    expect(searchDestinations(["taproom"], "batches")).toEqual([]);
    expect(searchDestinations(["taproom", "brewer"], "batches").map(item => item.href)).toEqual(["/batches"]);
    const roles: StaffRole[] = ["taproom", "brewer"];
    expect(canRun({ roles, breweryId: "brewery" } as Ctx, "get_today")).toBe(true);
    expect(defaultWorkKinds(roles)).toContain("batches");
  });

  it("keeps quiet-hours behavior for the role union", () => {
    const render = (roles: StaffRole[]) => renderToStaticMarkup(createElement(ChatPersonalPreferencesView, {
      preferences: personalChatPreferences, canSetQuietHours: !onlyRoles(roles, ["taproom"]),
    }));
    expect(render(["taproom"])).not.toContain("Save my quiet hours");
    expect(render(["taproom", "brewer"])).toContain("Save my quiet hours");
  });

  it("reveals tracked lot labels in the shared count draft for taproom+brewer", () => {
    const render = (roles: StaffRole[]) => renderToStaticMarkup(createElement(WeeklyCountDraftView, {
      state: weeklyCount.draft!, roles, lotLabels: weeklyCount.lotLabels, timeZone: weeklyCount.timeZone,
    }));
    expect(render(["taproom"])).not.toContain("L-260901-HZ");
    expect(render(["taproom"])).toContain("Worksheet row 2");
    expect(render(["taproom", "brewer"])).toContain("L-260901-HZ");
  });

  it("preserves admin correction permissions when admin is not the first role", () => {
    const render = (roles: StaffRole[]) => renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, roles }, draft: null }));
    expect(render(["taproom"])).not.toContain("Correct count");
    expect(render(["taproom", "admin"])).toContain("Correct count");
  });

  it("returns to Recipes until another role actually grants Catalog access", () => {
    expect(waterProfilesBack(["brewer"])).toEqual({ label: "Recipes", href: "/recipes" });
    expect(waterProfilesBack(["brewer", "taproom"])).toEqual({ label: "Recipes", href: "/recipes" });
    for (const other of ["admin", "sales", "warehouse"] as const) {
      expect(waterProfilesBack(["brewer", other])).toEqual({ label: "Catalog", href: "/catalog" });
    }
  });

  it("uses the registry gate for warehouse invoice questions and grants sales' union", () => {
    expect(getCommandDefinition("list_invoice_questions")).toBeDefined();
    expect(canRun({ roles: ["warehouse"], breweryId: "brewery" } as Ctx, "list_invoice_questions")).toBe(false);
    expect(canRun({ roles: ["warehouse", "sales"], breweryId: "brewery" } as Ctx, "list_invoice_questions")).toBe(true);
    expect(canRun({ roles: ["warehouse", "brewer"], breweryId: "brewery" } as Ctx, "list_invoice_questions")).toBe(false);
  });

  it("shows QuickBooks state and staff links only with admin or sales", () => {
    const invoice = { kind: "invoice", qbo_sync_status: "pushed", qbo_remote_state: "live", qbo_invoice_id: "34" } as const;
    const connection = { connected: true, connectionId: "connection", realmId: "realm" };
    const push = { connection_id: "connection", realm_id: "realm", qbo_entity_id: "34" };
    for (const excluded of ["warehouse", "brewer", "taproom"] as const) {
      expect(qboInvoicePresentation({ kind: "invoice", roles: [excluded], connected: true, syncStatus: "pending", localPaidCents: 0 }).actions).toEqual([]);
      expect(qboStaffInvoiceLink(invoice, [excluded], connection, push)).toBeNull();
      for (const allowed of ["sales", "admin"] as const) {
        expect(qboInvoicePresentation({ kind: "invoice", roles: [excluded, allowed], connected: true, syncStatus: "pending", localPaidCents: 0 }).actions).toEqual(["push"]);
        expect(qboStaffInvoiceLink(invoice, [excluded, allowed], connection, push)?.href).toContain("txnId=34");
      }
    }
    expect(qboStaffInvoiceLink(invoice, ["customer"], connection, push)).toBeNull();
  });
});

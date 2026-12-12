// tests/shell-view.test.ts — Today, Beer, Work, More, Search, Me, Settings,
// Team, Permission denied, First-run, and entry inventory adapters plus HTML.
// Views own no sample data. Live CommandForm / MeSheet / LoginForm / Entry
// cards stay wrappers.
import { readFileSync } from "node:fs";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SCREENS } from "../components/mgr/screens";
import { ScreenFrame, ScreenSheet } from "../components/mgr/screen-frame";
import { MeSheet } from "../components/mgr/me-sheet";
import { EntrySurface } from "../components/mgr/entry-surface";
import { BeerView } from "../components/mgr/views/beer";
import { DeniedView } from "../components/mgr/views/denied";
import { FirstRunView } from "../components/mgr/views/first-run";
import { MeView } from "../components/mgr/views/me";
import { MoreView } from "../components/mgr/views/more";
import { SearchView } from "../components/mgr/views/search";
import { SessionExpiredView } from "../components/mgr/views/session-expired";
import { SettingsView } from "../components/mgr/views/settings";
import { TeamView } from "../components/mgr/views/team";
import { TodayView } from "../components/mgr/views/today";
import { WorkView } from "../components/mgr/views/work";
import { beerOverview } from "../lib/mgr/fixtures/beer";
import { deniedInvoices } from "../lib/mgr/fixtures/denied";
import { firstRunDemo } from "../lib/mgr/fixtures/first-run";
import { meMaria } from "../lib/mgr/fixtures/me";
import { moreNavs } from "../lib/mgr/fixtures/more";
import { entityPickerPalette, searchPalette } from "../lib/mgr/fixtures/search";
import { sessionExpiredQueued } from "../lib/mgr/fixtures/session-expired";
import { settingsDemo } from "../lib/mgr/fixtures/settings";
import { teamRoster } from "../lib/mgr/fixtures/team";
import {
  todayBrewer,
  todayDriver,
  todayEmpty,
  todaySales,
  todayTaproom,
  todayWarehouse,
} from "../lib/mgr/fixtures/today";
import { workWarehouse } from "../lib/mgr/fixtures/work";
import { taproomBeerView, toBeerViewProps } from "../lib/mgr/beer-view";
import { toMoreViewProps } from "../lib/mgr/more-view";
import { canOpen, STAFF_NAV } from "../lib/mgr/nav";
import { searchEmptyMessage } from "../lib/mgr/search-palette-state";
import { todayActions, toTodayViewProps } from "../lib/mgr/today-view";
import { filterWorkRows, toWorkViewProps, workEmpty, workFromQuery } from "../lib/mgr/work-view";

// A live Today row links into the order sheet through Next's navigation hooks, which have no router here.
vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ replace() {} }) }));

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const screen = (name: string) => SCREENS.find((s) => s.name === name)!;
const src = (file: string) => readFileSync(file, "utf8");

describe("Entry surface", () => {
  it("uses the shared surface for inventory entry screens", () => {
    expect(ScreenFrame({ screen: screen("Sign in") }).type).toBe(EntrySurface);
  });

  it("live auth routes mount EntryView without replacing its body", () => {
    const files = [
      "components/login-form.tsx",
      "app/(auth)/no-membership/page.tsx",
      "app/(auth)/reset/page.tsx",
      "app/(auth)/password/page.tsx",
    ];
    for (const file of files) {
      const source = src(file);
      expect(source).toMatch(/<EntryView\b/);
      expect(source).not.toMatch(/<EntryView[\s\S]*?\bbody=/);
    }
  });
});

describe("Reverse movement view", () => {
  it("the live reversal form mounts the inventory view", () => {
    const source = src("app/(app)/inventory/reversal-form.tsx");
    expect(source).toMatch(/<ReverseMovementView\b/);
  });
});

describe("Today view", () => {
  it("maps warehouse rows onto Pick / Put back / Receive / Resume", () => {
    const model = toTodayViewProps(todayWarehouse);
    expect(model.rows.map((r) => [r.title, r.verb])).toEqual([
      ["3 orders ready", "Pick"],
      ["ORD-0228", "Pick"],
      ["Staged · ORD-0229", "Put back"],
      ["PO-0142 · Fictional Malt Supply", "Receive"],
      ["Next delivery · Ridgeline", "Resume"],
    ]);
  });

  it("names an empty list without inventing rows", () => {
    const model = toTodayViewProps(todayEmpty);
    expect(model.empty?.title).toBe("Nothing waiting");
    // The quick actions carry Record movement now, so the empty state adds no verb (#1513).
    expect(model.emptyVerb).toBeUndefined();
    expect(model.actions?.map((a) => a.label)).toEqual(["Record movement", "Receive PO"]);
    expect(model.rows).toEqual([]);
  });

  it("maps get_today items through TODAY_VERB without inventing labels", () => {
    const model = toTodayViewProps({
      items: [{
        reason: "pick_due",
        subjectType: "order",
        subjectId: "o1",
        sourceVersion: "1",
        safeLabel: "ORD-1",
        customerName: null,
        detail: "due now",
        amountCents: null,
        dueAt: null,
        href: "/orders/o1",
        recipientRoles: ["warehouse"],
        assignedUserId: null,
      }],
    });
    expect(model.rows).toEqual([
      {
        key: "pick_due:o1",
        title: "ORD-1",
        orderId: "o1",
        state: "Pick due",
        detail: "due now",
        verb: "Pick",
        tone: "info",
        href: "/orders/o1",
        warning: true,
        icon: "package",
      },
    ]);
  });

  it("the inventory drawings still offer the persona verbs", () => {
    expect(htmlOf(screen("Today").body)).toMatch(/>Pick</);
    expect(htmlOf(screen("Today empty").body)).toMatch(/>Record movement</);
    expect(htmlOf(screen("Sales").body)).toMatch(/>Confirm</);
    expect(htmlOf(screen("Brewer").body)).toMatch(/>Start</);
    expect(htmlOf(screen("Driver").body)).toMatch(/Resume/);
    expect(htmlOf(screen("Taproom").body)).toMatch(/>Open</);
    expect(htmlOf(screen("Today").body)).not.toMatch(/href="\/orders/);
  });

  it("emptyAction and linkRows slot for live Today", () => {
    const html = htmlOf(createElement(TodayView, {
      model: toTodayViewProps({ empty: { title: "No taproom location is available" }, emptyVerb: "Taproom stock", rows: [] }),
      emptyAction: "MOVE",
      linkRows: true,
    }));
    expect(html).toMatch(/MOVE/);
    expect(html).not.toMatch(/>Taproom stock</);
  });

  it("offers each role its quick actions; admin gets all four (#1513)", () => {
    const labels = (roles: Parameters<typeof todayActions>[0]) => todayActions(roles).map((a) => a.label);
    expect(labels(["sales"])).toEqual(["New order"]);
    expect(labels(["warehouse"])).toEqual(["Record movement", "Receive PO"]);
    expect(labels(["brewer"])).toEqual(["New batch"]);
    expect(labels(["admin"])).toEqual(["New order", "Record movement", "Receive PO", "New batch"]);
    expect(labels(["sales", "brewer"])).toEqual(["New order", "New batch"]);
    expect(labels(["taproom"])).toEqual([]);
  });

  it("never offers a quick action whose page the role's nav gate refuses", () => {
    for (const role of ["admin", "sales", "warehouse", "brewer", "taproom"] as const) {
      for (const action of todayActions([role])) expect.soft(canOpen([role], action.href!.split("?")[0]), `${role} ${action.label}`).toBe(true);
    }
  });

  it("Record movement on Today returns to Today when the form closes (#1475)", () => {
    expect(todayActions(["warehouse"]).find((a) => a.label === "Record movement")?.href).toBe("/inventory?recordMovement=1&from=/");
    const movement = readFileSync("app/(app)/inventory/movement-form.tsx", "utf8");
    expect(movement).toMatch(/passwordReturnHref\(from\)/);
  });

  it("live Today draws the role's quick actions as links above the rows", () => {
    const html = htmlOf(createElement(TodayView, {
      model: toTodayViewProps({ ...todayWarehouse, actions: todayActions(["warehouse"]) }),
      linkRows: true,
    }));
    expect(html).toMatch(/<a[^>]*href="\/inventory\?recordMovement=1&amp;from=\/"[^>]*>Record movement<\/a>/);
    expect(html).toMatch(/<a[^>]*href="\/purchase-orders"[^>]*>Receive PO<\/a>/);
    expect(html.indexOf(">Receive PO<")).toBeLessThan(html.indexOf("3 orders ready"));
    expect(readFileSync("app/(app)/page.tsx", "utf8")).toContain("actions: todayActions(brewery.roles)");
  });

  it("draws the driver inventory from the same next-stop facts as live Today (#1654)", () => {
    const model = toTodayViewProps({
      timeZone: "America/New_York",
      now: new Date("2026-09-03T16:00:00Z"),
      items: [{
        reason: "delivery_next", subjectType: "delivery", subjectId: "stop-1", sourceVersion: "1",
        safeLabel: "Route A · stop 1", customerName: null, detail: "next stop", amountCents: null, dueAt: "2026-09-03T04:00:00Z",
        href: "/work/deliveries/stop-1", recipientRoles: ["admin", "warehouse"], assignedUserId: "driver-1",
      }],
    });
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0]).toMatchObject({ title: "Route A · stop 1", detail: "next stop", verb: "Resume", warning: false });
    // Navigation destinations are inert in the inventory; the drawing must otherwise match.
    expect(htmlOf(screen("Driver").body)).toBe(htmlOf(createElement(TodayView, { model })));
    expect(htmlOf(createElement(TodayView, { model, linkRows: true }))).toMatch(/<a[^>]*href="\/work\/deliveries\/stop-1"[^>]*>Resume<\/a>/);
  });

  it.each([
    ["Today", TodayView, todayWarehouse],
    ["Today empty", TodayView, todayEmpty],
    ["Sales", TodayView, todaySales],
    ["Brewer", TodayView, todayBrewer],
    ["Driver", TodayView, todayDriver],
    ["Taproom", TodayView, todayTaproom],
  ] as const)("the %s inventory record is TodayView", (name, view, fixture) => {
    const body = screen(name).body as { type: unknown; props: { model: unknown } };
    expect(isValidElement(screen(name).body)).toBe(true);
    expect(body.type).toBe(view);
    expect(body.props.model).toEqual(toTodayViewProps(fixture));
  });

  it("the live Today page mounts TodayView", () => {
    const page = src("app/(app)/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/today"/);
    expect(page).toMatch(/<TodayView\b/);
    expect(page).toMatch(/FirstRunChecklist/);
  });
});

describe("Beer view", () => {
  it("maps taproom navigation and returned stock without an alternate JSX list", () => {
    const model = taproomBeerView([{ skuId: "actual-sku", locationId: "actual-location", sku: "Actual SKU", location: "Actual taproom", qty: 7 }]);
    expect(model.navs.map(row => row.title)).toEqual(["Weekly count", "Tap board", "Variance by brand"]);
    expect(model.stock).toEqual([{ key: "actual-sku:actual-location", title: "Actual SKU", detail: "Actual taproom", qty: "7" }]);
  });

  it("keeps shortages on Finished goods without a cross-section Planning card (#1253)", () => {
    const model = toBeerViewProps({ overview: { fgShortages: 0, taproomBelowPar: 0, openTaps: 0, openOccupancies: 0, kegsOut: 0 }, roles: ["admin"] });
    expect(model.navs.find((r) => r.key === "materials")?.href).toBe("/materials");
    expect(model.navs.filter((r) => r.detail.includes("shortage"))).toEqual([
      { key: "fg", title: "Finished goods", detail: "0 shortages · Available by SKU", href: "/inventory" },
    ]);
    expect(model.navs.some((r) => r.href === "/planning")).toBe(false);
  });

  it("matches the Beer sidebar labels and destinations (#1253)", () => {
    const model = toBeerViewProps(beerOverview);
    const sidebar = STAFF_NAV.find((tab) => tab.href === "/beer")!.children!;
    expect(model.navs.map(({ title, href }) => ({ label: title, href }))).toEqual(
      sidebar.map(({ label, href }) => ({ label, href })),
    );
  });

  it("filters its rows by role with the sidebar's rule (#1513)", () => {
    const hrefs = (roles: Parameters<typeof canOpen>[0]) => toBeerViewProps({ ...beerOverview, roles }).navs.map(({ href }) => href);
    expect(hrefs(["brewer"])).toEqual(["/cellar", "/materials"]);
    expect(hrefs(["sales"])).toEqual(["/inventory"]);
    expect(hrefs(["warehouse"])).toEqual(["/inventory", "/taproom", "/taproom/board", "/taproom/variance", "/materials", "/kegs"]);
    expect(hrefs(["brewer", "sales"])).toEqual(["/inventory", "/cellar", "/materials"]);
  });

  it("the inventory drawing still offers Finished goods and does not leak live hrefs", () => {
    const html = htmlOf(createElement(BeerView, { model: toBeerViewProps(beerOverview) }));
    expect(html).toMatch(/Finished goods/);
    expect(html).toMatch(/Available by SKU/);
    expect(html).not.toMatch(/href="\/inventory"/);
  });

  it("the Beer inventory record is BeerView", () => {
    const body = screen("Beer").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(BeerView);
    expect(body.props.model).toEqual(toBeerViewProps(beerOverview));
  });

  it.each([
    { openTaps: 0, openOccupancies: 0, kegsOut: 0 },
    { openTaps: 1, openOccupancies: 2, kegsOut: 3 },
  ])("preserves each count source without inventing a Materials total: %j", (counts) => {
    const model = toBeerViewProps({ overview: { fgShortages: 0, taproomBelowPar: 0, ...counts }, roles: ["admin"] });
    for (const [key, count] of [["taps", counts.openTaps], ["cellar", counts.openOccupancies], ["kegs", counts.kegsOut]] as const) {
      expect(Number.parseInt(model.navs.find(row => row.key === key)!.detail, 10)).toBe(count);
    }
    expect(model.navs.find(row => row.key === "materials")!.detail).not.toMatch(/\d/);
  });

  it("the live Beer page mounts BeerView", () => {
    const page = src("app/(app)/beer/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/beer"/);
    expect(page).toMatch(/<BeerView\b/);
    expect(page).not.toMatch(/\bnavs=|\bblank=/);
  });
});

/** The Work page's brewery day: Dec 10 in New York. */
const CLOCK = { timeZone: "America/New_York", today: "2026-12-10" };

describe("Work view", () => {
  it("lets Work's filter tabs, not its rows, skip explorer navigation", () => {
    // The rows sit in the filter's tabpanel (#727), so a bare [data-work-filter]
    // guard would swallow every row tap in the explorer.
    expect(src("components/mgr/screen-explorer.tsx")).toContain("[data-work-filter] [role=tablist]");
    expect(src("components/mgr/views/work.tsx")).toContain("data-work-filter");
  });
  it("preserves query identities and role-default filtering without inventing destinations", () => {
    const common = { id: "same", detail: "Due today", href: "/orders/actual", verb: "Answer", tone: "attention" as const, dueAt: null };
    const model = workFromQuery([{ ...common, kind: "orders", label: "An invoice question" }, { ...common, kind: "batches", label: "A reading", href: "/cellar/actual/reading" }], ["orders"], CLOCK);
    expect(model.rows.map(row => row.key)).toEqual(["orders:same", "batches:same"]);
    expect(filterWorkRows(model, "all").map(row => row.verb)).toEqual(["Answer"]);
    expect(filterWorkRows(model, "batches")[0]).toMatchObject({ href: "/cellar/actual/reading", icon: "thermo", warning: true });
    expect(filterWorkRows(model, "routes")).toEqual([]);
    expect(filterWorkRows(toWorkViewProps(workWarehouse), "all")).toHaveLength(4);
    expect(workWarehouse.rows.every(row => row.href === undefined)).toBe(true);
  });
  it("names the customer on an order row and marks one whose ship day has passed Overdue, as Today does", () => {
    const order = { kind: "orders" as const, id: "o1", orderId: "o1", label: "ORD-0246", customerName: "Ridgeline Tap Room", detail: "Submitted", href: "/orders/o1/confirm", verb: "Confirm", tone: "success" as const };
    const [late, due] = workFromQuery([{ ...order, dueAt: "2026-11-11T05:00:00Z" }, { ...order, id: "o2", orderId: "o2", dueAt: "2026-12-10T05:00:00Z" }], ["orders"], CLOCK).rows;
    expect(late).toMatchObject({ customer: "Ridgeline Tap Room", overdue: true });
    expect(due?.overdue).toBeUndefined();
    // A purchase order's or route's due date is not an order's ship day; only order rows are judged.
    const po = workFromQuery([{ kind: "POs", id: "p1", label: "PO-0001", detail: "sent", href: "/purchase-orders/p1", verb: "Receive", tone: "info", dueAt: "2026-11-01" }], ["POs"], CLOCK).rows[0];
    expect(po?.overdue).toBeUndefined();
  });
  it("names the chosen chip when it has nothing in motion", () => {
    expect(workEmpty("all").title).toBe("Nothing in motion");
    expect(workEmpty("routes").title).toBe("No deliveries in motion");
    expect(workEmpty("POs").title).toBe("No purchase orders in motion");
  });
  it("maps warehouse work rows and chips", () => {
    const model = toWorkViewProps(workWarehouse);
    expect(renderToStaticMarkup(createElement(WorkView, { model }))).not.toContain("warehouse default");
    expect(model.rows[0]?.verb).toBe("Confirm");
    expect(model.workChips[0]).toBe("all");
  });

  it("the Work inventory record is WorkView", () => {
    const body = screen("Work").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(WorkView);
    expect(body.props.model).toEqual(toWorkViewProps(workWarehouse));
  });

  it("the live Work adapter delegates its controls and rows to WorkView", () => {
    const page = src("app/(app)/work/page.tsx");
    expect(page).toMatch(/<WorkList\b/);
    // New order opens the form, not the Orders list (#1129).
    expect(page).toContain('<Link href="/orders/new">New order</Link>');
    const adapter = src("app/(app)/work/work-list.tsx");
    expect(adapter).toMatch(/<WorkView\b/);
    expect(adapter).not.toMatch(/<Tabs\b|E\.row/);
  });
});

describe("More view", () => {
  it("maps the designed More list under every area, each card in one", () => {
    const model = toMoreViewProps(moreNavs);
    expect(model.groups.map((g) => g.group)).toEqual(["Sales", "Production", "Setup", "Menu"]);
    expect(model.groups[0]?.items[0]?.title).toBe("Invoices");
    expect(model.groups.flatMap((g) => g.items)).toHaveLength(moreNavs.length);
  });

  it("hides an area heading when the role has no card under it (#1159)", () => {
    // The live page's mapping, for warehouse: Vendors and Planning, then Menu.
    const model = toMoreViewProps([
      { key: "/vendors", title: "Vendors", group: "Production" },
      { key: "/planning", title: "Planning", group: "Production" },
      { key: "/menu", title: "Menu", group: "Menu" },
    ]);
    expect(model.groups.map((g) => [g.group, g.items.map((r) => r.title)])).toEqual([["Production", ["Vendors", "Planning"]], ["Menu", ["Menu"]]]);
    const html = renderToStaticMarkup(createElement(MoreView, { model }));
    expect(html).toContain(">Production</h2>");
    expect(html).not.toContain(">Setup</h2>");
    expect(html).not.toContain(">Sales</h2>");
  });

  it("the More inventory record is MoreView", () => {
    const body = screen("More").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(MoreView);
    expect(body.props.model).toEqual(toMoreViewProps(moreNavs));
  });

  it("the live More page mounts MoreView with no second E.* tree", () => {
    const page = src("app/(app)/more/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/more"/);
    expect(page).toMatch(/<MoreView\b/);
    expect(page).not.toMatch(/from "@\/components\/mgr\/e"/);
    // Each card carries its nav entry's area, so the live page groups as the frame does.
    expect(page).toContain("group: c.group");
  });
});

describe("Search view", () => {
  it("the Search inventory record is SearchView", () => {
    const body = screen("Search").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(SearchView);
    expect(body.props.model).toEqual(searchPalette);
  });

  it("the Entity picker inventory record is SearchView", () => {
    const body = screen("Entity picker").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(SearchView);
    expect(body.props.model).toEqual(entityPickerPalette);
  });

  it("keeps inventory first-use and empty states aligned with live search", () => {
    expect(screen("Search").states).toContainEqual(["first use", searchEmptyMessage("", "idle")]);
    expect(screen("Search").states).toContainEqual(["empty", searchEmptyMessage("zzz", "ready")]);
  });
});

describe("Me view", () => {
  it("the Me inventory record is MeView", () => {
    const body = screen("Me").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(MeView);
    expect(body.props.model).toEqual(meMaria);
  });

  it("live staff and portal Me use the inventory views in the shared centered dialog", () => {
    const dialog = src("components/mgr/me-sheet.tsx");
    const staff = src("app/(app)/layout.tsx");
    const portal = src("app/(portal)/layout.tsx");
    const personas = src("components/mgr/demo-screens.tsx");
    expect(dialog).toMatch(/export function MeSheet/);
    expect(dialog).toMatch(/from "@\/components\/ui\/dialog"/);
    expect(dialog).toMatch(/<DialogContent\b/);
    expect(dialog).not.toMatch(/from "@\/components\/ui\/sheet"/);
    expect(dialog).not.toMatch(/useIsMobile/);
    expect(staff).toMatch(/<MeView\b/);
    expect(portal).toMatch(/<PortalMeView\b/);
    expect(personas).toMatch(/<MeView\b/);
  });

  it.each(["Me", "Portal Me"])("the %s inventory uses the shared Me dialog surface", (name) => {
    const surface = ScreenSheet({ screen: screen(name) });
    expect(surface.type).toBe(MeSheet);
  });
});

describe("Settings view", () => {

  it("the Settings inventory record is SettingsView", () => {
    const body = screen("Settings").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(SettingsView);
    expect(body.props.model).toEqual(settingsDemo);
  });

  it("the live Settings page mounts SettingsView and slots the forms", () => {
    const page = src("app/(app)/settings/page.tsx");
    const settingsForm = src("app/(app)/settings/settings-form.tsx");
    const sharedView = src("components/mgr/views/settings.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/settings"/);
    expect(page).toMatch(/<SettingsView\b/);
    expect(page).toMatch(/<SettingsForm\b/);
    expect(page).toMatch(/<PortalFulfillmentForm\b/);
    expect(settingsForm).toMatch(/<BrewerySettingsFormView\b/);
    expect(sharedView).toMatch(/<BrewerySettingsFormView\b/);
    expect(sharedView).toMatch(/from "@\/components\/mgr\/theme-toggle"/);
    expect(sharedView).toMatch(/<ThemeToggle\b/);
  });

  it("uses the shared inline warehouse form", () => {
    const fulfillmentForm = src("app/(app)/settings/portal-fulfillment-form.tsx");
    expect(fulfillmentForm).toContain("<PortalFulfillmentView");
    expect(src("components/mgr/views/settings.tsx")).toContain("<PortalFulfillmentView");
    expect(fulfillmentForm).not.toMatch(/<select\b/);
  });

  it("keeps the Choose warehouse placeholder unselectable (#671 review)", () => {
    expect(src("components/mgr/views/portal-fulfillment.tsx")).toContain('{ value: "", label: "Choose warehouse", disabled: true }');
  });
});

describe("Team view", () => {
  it("the Team inventory record is TeamView", () => {
    const body = screen("Team").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(TeamView);
    expect(body.props.model).toEqual(teamRoster);
  });

  it("the live Team page mounts TeamView and slots MemberForm / InviteForm", () => {
    const page = src("app/(app)/settings/team/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/team"/);
    expect(page).toMatch(/<TeamView\b/);
    expect(page).toMatch(/<MemberForm\b/);
    expect(page).toMatch(/<InviteForm\b/);
  });
});

describe("Permission denied view", () => {
  it("maps deniedCopy onto the three lines", () => {
    const model = deniedInvoices;
    expect(model.note).toBe("You do not have access to Invoices.");
    expect(model.needs).toBe("admin or sales");
  });

  it("the Permission denied inventory record is DeniedView", () => {
    const body = screen("Permission denied").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(DeniedView);
    expect(body.props.model).toEqual(deniedInvoices);
  });

  it("the live denied page mounts DeniedView", () => {
    const page = src("app/(app)/denied/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/denied"/);
    expect(page).toMatch(/<DeniedView\b/);
  });
});

describe("First-run view", () => {
  it("the First-run checklist inventory record is FirstRunView", () => {
    const body = screen("First-run checklist").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(FirstRunView);
    expect(body.props.model).toEqual(firstRunDemo);
  });

  it("the live first-run checklist mounts FirstRunView", () => {
    const page = src("app/(app)/first-run.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/first-run"/);
    expect(page).toMatch(/<FirstRunView\b/);
  });
});

describe("Entry views", () => {
  it("the Session expired inventory record is SessionExpiredView", () => {
    const body = screen("Session expired").body as { type: unknown; props: { model: unknown } };
    expect(body.type).toBe(SessionExpiredView);
    expect(body.props.model).toEqual(sessionExpiredQueued);
  });

  it("live sign-in keeps LoginForm while expiry uses the shared command sheet", () => {
    const page = src("app/(auth)/login/page.tsx");
    expect(page).toMatch(/LoginForm/);
    expect(page).toMatch(/<CommandForm open/);
    expect(page).toMatch(/<SessionExpiredView/);
    expect(page).toContain('signInHref="/login"');
    expect(page).toMatch(/<noscript>\s*<LoginForm/);
  });
});

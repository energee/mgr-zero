// Tests for shell views and their live adapters.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BeerView } from "../components/mgr/views/beer";
import { E } from "../components/mgr/e";
import { DeniedView } from "../components/mgr/views/denied";
import { FirstRunView } from "../components/mgr/views/first-run";
import { MeView } from "../components/mgr/views/me";
import { MeSheet } from "../components/mgr/me-sheet";
import { PortalShell } from "../components/mgr/app-shell";
import { MoreView } from "../components/mgr/views/more";
import { SearchView } from "../components/mgr/views/search";
import { AccountInvitationsView } from "../components/mgr/views/account-invitations";
import { AgentConsentView } from "../components/mgr/views/agent-consent";
import { ChatLinkConsentView } from "../components/mgr/views/chat";
import { CreateBreweryView } from "../components/mgr/views/create-brewery";
import { EntryView } from "../components/mgr/views/entry";
import { EntrySurface } from "../components/mgr/entry-surface";
import { NotFoundView } from "../components/mgr/views/not-found";
import { RouteErrorView } from "../components/mgr/views/route-error";
import { pageNotFoundModel, portalSignInModel, resetPasswordModel, signInModel } from "../lib/mgr/entry-view";
import { SettingsView } from "../components/mgr/views/settings";
import { TeamView } from "../components/mgr/views/team";
import { TodayView } from "../components/mgr/views/today";
import { WorkView } from "../components/mgr/views/work";
import type { BeerSnapshot } from "@/lib/mgr/beer-view";
import type { DeniedViewModel } from "@/lib/mgr/denied-view";
import type { WorkRow } from "@/lib/commands/landings";
import { firstRunDemo } from "./fixtures/first-run";
import { meMaria } from "./fixtures/me";
import { moreNavs } from "./fixtures/more";
import { entityPickerPalette, searchPalette } from "./fixtures/search";
import { settingsDemo } from "./fixtures/settings";
import { teamRoster } from "./fixtures/team";
import {
  todayBrewer,
  todayDriver,
  todayEmpty,
  todaySales,
  todayTaproom,
  todayWarehouse,
} from "./fixtures/today";
import { workWarehouse } from "./fixtures/work";
import { taproomBeerView, toBeerViewProps } from "../lib/mgr/beer-view";
import { canOpen, navAbout, STAFF_NAV } from "../lib/mgr/nav";
import { searchEmptyMessage } from "../lib/mgr/search-palette-state";
import { todayActions, toTodayViewProps } from "../lib/mgr/today-view";
import { filterWorkRows, toWorkViewProps, workEmpty, workFromQuery } from "../lib/mgr/work-view";

const beerOverview: BeerSnapshot = {
  overview: { fgShortages: 2, taproomBelowPar: 2, openTaps: 11, openOccupancies: 6, kegsOut: 142 },
  roles: ["admin"],
};

const deniedInvoices: DeniedViewModel = {
  note: "You do not have access to Invoices.",
  signedInAs: "@dave · brewer",
  needs: "admin or sales",
  hint: "An admin can change your role in Settings, then Team.",
};

// A live Today row links into the order sheet through Next's navigation hooks, which have no router here.
vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ replace() {} }) }));

vi.mock("@/app/(auth)/actions", () => ({ logout: async () => {} }));
vi.mock("@/app/(auth)/masquerade/actions", () => ({ endMasquerade: async () => {} }));
// Expose portaled content to the server renderer for the short-screen Me check.
vi.mock("@/components/ui/dialog", async original => ({
  ...await original<typeof import("@/components/ui/dialog")>(),
  DialogContent: ({ className, children }: { className: string; children: ReactNode }) => createElement("section", { className }, children),
}));

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const src = (file: string) => readFileSync(file, "utf8");

describe("Entry surface", () => {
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
  it("the live reversal form mounts ReverseMovementView", () => {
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
    expect(model.empty?.title).toBe("No tasks due in your queue");
    // The quick actions carry Record movement now, so the empty state adds no verb (#1513).
    expect(model.emptyVerb).toBeUndefined();
    expect(model.actions?.map((a) => a.label)).toEqual(["Record movement", "Receive PO"]);
    expect(model.rows).toEqual([]);
  });

  it("names the next step for get_today items without inventing labels", () => {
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

  it.each([
    ["warehouse", todayWarehouse, "Pick"],
    ["empty", todayEmpty, "Record movement"],
    ["sales", todaySales, "Confirm"],
    ["brewer", todayBrewer, "Start"],
    ["driver", todayDriver, "Resume"],
    ["taproom", todayTaproom, "Open"],
  ] as const)("offers the %s next action", (_role, data, verb) => {
    const html = htmlOf(createElement(TodayView, { model: toTodayViewProps(data), linkRows: true }));
    expect(html).toContain(`>${verb}<`);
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

  it("draws the driver's next-stop facts with a Resume link (#1654)", () => {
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
    expect(model.rows[0]).toMatchObject({ title: "Route A · stop 1", state: "Next stop", detail: "", verb: "Resume", warning: false });
    expect(htmlOf(createElement(TodayView, { model, linkRows: true }))).toMatch(/<a[^>]*href="\/work\/deliveries\/stop-1"[^>]*>Resume<span class="sr-only"> Route A · stop 1<\/span><\/a>/);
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
    const model = taproomBeerView([{ skuId: "actual-sku", locationId: "actual-location", sku: "Actual SKU", location: "Actual taproom", qty: 7, par: 12, onOrder: 6 }]);
    expect(model.navs.map(row => row.title)).toEqual(["Weekly count", "Tap board", "Variance by brand"]);
    // The words the rest of the app uses for the same pages.
    expect(model.navs.map(row => row.detail)).toEqual(model.navs.map(row => navAbout(row.title)));
    expect(toBeerViewProps(beerOverview).navs.find(row => row.key === "variance")?.detail).toBe(navAbout("Variance by brand"));
    expect(model.stock).toEqual([{ key: "actual-sku:actual-location", title: "Actual SKU", detail: "Actual taproom", qty: "7 on hand · par 12 · 6 on the way" }]);
  });

  it("leaves out a missing par and beer that is not on its way, rather than showing zero (#2525)", () => {
    const row = { skuId: "sku", locationId: "location", sku: "Pils", location: "Back bar", onOrder: 0 };
    expect(taproomBeerView([{ ...row, qty: 5, par: null }]).stock?.[0]?.qty).toBe("5 on hand");
    expect(taproomBeerView([{ ...row, qty: 0, par: 3 }]).stock?.[0]?.qty).toBe("0 on hand · par 3");
    expect(taproomBeerView([{ ...row, qty: 0, par: null, onOrder: 2.5 }]).stock?.[0]?.qty).toBe("0 on hand · 2.5 on the way");
  });

  it("lists taproom stock by location, then beer", () => {
    const row = (sku: string, location: string) => ({ skuId: sku, locationId: location, sku, location, qty: 1, par: null, onOrder: 0 });
    const model = taproomBeerView([row("Pils", "Back bar"), row("Stout", "Annex"), row("Hazy", "Back bar")]);
    expect(model.stock?.map(line => `${line.detail} ${line.title}`)).toEqual(["Annex Stout", "Back bar Hazy", "Back bar Pils"]);
  });

  it("keeps shortages on Finished goods without a cross-section Planning card (#1253)", () => {
    const model = toBeerViewProps({ overview: { fgShortages: 0, taproomBelowPar: 0, openTaps: 0, openOccupancies: 0, kegsOut: 0 }, roles: ["admin"] });
    expect(model.navs.find((r) => r.key === "materials")?.href).toBe("/materials");
    expect(model.navs.filter((r) => r.detail.includes("shortage"))).toEqual([
      { key: "fg", title: "Finished goods", detail: "0 shortages · Available by SKU", href: "/inventory" },
    ]);
    expect(model.navs.some((r) => r.href === "/planning")).toBe(false);
  });

  it("links below-par stock to Replenishment, separate from the Beer sidebar", () => {
    const model = toBeerViewProps(beerOverview);
    const sidebar = STAFF_NAV.find((tab) => tab.href === "/beer")!.children!;
    expect(model.navs.map(({ title, href }) => ({ label: title, href }))).toEqual(
      [...sidebar.slice(0, 2), { label: "Replenishment", href: "/replenishment" }, ...sidebar.slice(2)].map(({ label, href }) => ({ label, href })),
    );
  });

  it("filters its rows by role with the sidebar's rule (#1513)", () => {
    const hrefs = (roles: Parameters<typeof canOpen>[0]) => toBeerViewProps({ ...beerOverview, roles }).navs.map(({ href }) => href);
    expect(hrefs(["brewer"])).toEqual(["/cellar", "/materials"]);
    expect(hrefs(["sales"])).toEqual(["/inventory", "/replenishment"]);
    // Warehouse has no Settings, where Admin opens Locations (#2464).
    expect(hrefs(["warehouse"])).toEqual(["/inventory", "/taproom", "/replenishment", "/taproom/board", "/taproom/variance", "/materials", "/kegs", "/locations"]);
    expect(hrefs(["warehouse", "admin"])).not.toContain("/locations");
    expect(hrefs(["brewer", "sales"])).toEqual(["/inventory", "/replenishment", "/cellar", "/materials"]);
    expect(hrefs(["taproom"])).not.toContain("/replenishment");
  });

  it.each(["admin", "warehouse", "sales"] as const)("sends %s to restocking for the below-par total, never to Weekly count", role => {
    const model = toBeerViewProps({ ...beerOverview, overview: { ...beerOverview.overview, taproomBelowPar: 17 }, roles: [role] });
    expect(model.navs.find(row => row.key === "replenishment")).toMatchObject({ title: "Replenishment", href: "/replenishment", detail: "17 SKUs below par" });
    const count = model.navs.find(row => row.key === "taproom");
    if (count) expect(count.detail).toBe(navAbout("Weekly count"));
  });

  it("offers Finished goods with its availability explanation", () => {
    const html = htmlOf(createElement(BeerView, { model: toBeerViewProps(beerOverview) }));
    expect(html).toMatch(/Finished goods/);
    expect(html).toMatch(/Available by SKU/);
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

/** The Work page's clock: 8:00 AM on Dec 10 in New York. */
const CLOCK = { timeZone: "America/New_York", now: new Date("2026-12-10T13:00:00Z") };

describe("Work view", () => {
  it("preserves query identities and role-default filtering without inventing destinations", () => {
    const common = { id: "same", detail: "Due today", href: "/orders/actual", verb: "Answer", tone: "attention" as const, dueAt: null };
    const model = workFromQuery([{ ...common, kind: "orders", label: "An invoice question" }, { ...common, kind: "batches", label: "A reading", href: "/cellar/actual/reading" }], ["orders"], CLOCK);
    expect(model.rows.map(row => row.key)).toEqual(["orders:same", "batches:same"]);
    expect(filterWorkRows(model, "all").map(row => row.verb)).toEqual(["Answer"]);
    expect(filterWorkRows(model, "batches")[0]).toMatchObject({ href: "/cellar/actual/reading", icon: "thermo", warning: true });
    expect(filterWorkRows(model, "routes")).toEqual([]);
    expect(filterWorkRows(toWorkViewProps(workWarehouse), "all")).toHaveLength(4);
  });
  it("names the customer on an order row and marks one whose ship day has passed Overdue, as Today does", () => {
    const order = { kind: "orders" as const, id: "o1", orderId: "o1", label: "ORD-0246", customerName: "Ridgeline Tap Room", detail: "Submitted", href: "/orders/o1/confirm", verb: "Confirm", tone: "success" as const };
    const [late, due] = workFromQuery([{ ...order, dueAt: "2026-11-11T05:00:00Z" }, { ...order, id: "o2", orderId: "o2", dueAt: "2026-12-10T05:00:00Z" }], ["orders"], CLOCK).rows;
    expect(late).toMatchObject({ customer: "Ridgeline Tap Room", overdue: true });
    expect(due?.overdue).toBeUndefined();
  });
  it("marks a route Overdue once its day has passed with stops still open, by the Deliveries list's rule", () => {
    const route = { kind: "routes" as const, id: "r1", label: "Route", detail: "2 stops", href: "/routes/r1", verb: "Depart", tone: "info" as const };
    const overdue = (routeState: WorkRow["routeState"], dueAt: string) => workFromQuery([{ ...route, routeState, dueAt }], ["routes"], CLOCK).rows[0].overdue;
    expect(overdue("planned", "2026-12-09")).toBe(true);
    expect(overdue("in_progress", "2026-12-09")).toBe(true);
    expect(overdue("in_progress", "2026-12-10")).toBeUndefined();
    // Every stop has an outcome: the truck's return is not a late delivery.
    expect(overdue("ready_to_return", "2026-12-09")).toBeUndefined();
    // Today's next-stop row carries the route day as an instant and has no routeState.
    expect(overdue(undefined, "2026-12-09T05:00:00Z")).toBe(true);
    expect(overdue(undefined, "2026-12-10T05:00:00Z")).toBeUndefined();
  });
  it("marks a reading Overdue once its due time has passed, as Today does", () => {
    const reading = { kind: "batches" as const, id: "t1", label: "FV3", detail: "reading due", href: "/cellar/t1/reading", verb: "Record", tone: "info" as const };
    const overdue = (dueAt: string | null) => workFromQuery([{ ...reading, dueAt }], ["batches"], CLOCK).rows[0].overdue;
    expect(overdue("2026-12-10T12:30:00Z")).toBe(true);
    expect(overdue("2026-12-10T13:30:00Z")).toBeUndefined();
    expect(overdue(null)).toBeUndefined();
  });
  it("keeps brews and runs on time until the next brewery day", () => {
    const rows = (["batches", "runs"] as const).map(kind => ({
      kind, id: kind, batchId: kind === "batches" ? "b1" : undefined, label: kind, detail: "planned Dec 9, 2026", href: `/${kind}`, verb: "View", tone: "info" as const, dueAt: "2026-12-09T05:00:00Z",
    }));
    const planned = workFromQuery(rows, ["batches", "runs"], { ...CLOCK, now: new Date("2026-12-10T04:59:59Z") });
    const late = workFromQuery(rows, ["batches", "runs"], { ...CLOCK, now: new Date("2026-12-10T05:00:00Z") });
    for (const row of planned.rows) {
      expect(row.overdue).toBeUndefined();
      expect(row.warning).toBe(false);
    }
    expect(late.rows).toMatchObject([{ overdue: true, warning: true }, { overdue: true, warning: true }]);
  });
  it("marks a packaging run Overdue, as Today and the Packaging list do", () => {
    const run = { kind: "runs" as const, id: "run1", label: "RUN-0007 · Hazy IPA", detail: "planned Dec 9, 2026 · not started", href: "/packaging/run1", verb: "View run", tone: "info" as const, dueAt: "2026-12-09T05:00:00Z" };
    const model = workFromQuery([run], ["runs"], CLOCK);
    expect(model.rows[0].overdue).toBe(true);
    expect(filterWorkRows(model, "runs")).toHaveLength(1);
    expect(model.workChips).toContain("runs");
  });
  it("marks a purchase order Overdue by the Purchase orders list's rule", () => {
    const po = { kind: "POs" as const, id: "p1", label: "PO-0001", detail: "sent", href: "/purchase-orders/p1", tone: "info" as const };
    const overdue = (verb: string, dueAt: string | null) => workFromQuery([{ ...po, verb, dueAt }], ["POs"], CLOCK).rows[0].overdue;
    expect(overdue("Receive", "2026-12-09")).toBe(true);
    expect(overdue("Receive", "2026-12-10")).toBeUndefined();
    expect(overdue("Receive", null)).toBeUndefined();
    expect(overdue("Mark sent", "2026-12-09")).toBeUndefined();
  });
  it("names the chosen chip when it has nothing in motion", () => {
    expect(workEmpty("all").title).toBe("No tasks in your queue");
    expect(workEmpty("routes").title).toBe("No tasks for deliveries in your queue");
    expect(workEmpty("POs").title).toBe("No tasks for purchase orders in your queue");
  });
  it("maps warehouse work rows and chips", () => {
    const model = toWorkViewProps(workWarehouse);
    expect(renderToStaticMarkup(createElement(WorkView, { model }))).not.toContain("warehouse default");
    expect(model.rows[0]?.verb).toBe("Confirm");
    expect(model.workChips[0]).toBe("all");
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
  it("lists every page under the one More heading", () => {
    const html = renderToStaticMarkup(createElement(MoreView, { rows: moreNavs }));
    for (const row of moreNavs) expect.soft(html).toContain(row.title);
    expect(html.match(/<h[1-6]\b/g)).toHaveLength(1);
  });

  it("the live More page mounts MoreView with no second E.* tree", () => {
    const page = src("app/(app)/more/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/more"/);
    expect(page).toMatch(/<MoreView\b/);
    expect(page).not.toMatch(/from "@\/components\/mgr\/e"/);
  });
});

describe("Search view", () => {
  it.each([searchPalette, entityPickerPalette])("labels the search input with $placeholder", model => {
    expect(htmlOf(createElement(SearchView, { model }))).toContain(`placeholder="${model.placeholder}"`);
  });

  it("distinguishes first use from an empty completed search", () => {
    expect(searchEmptyMessage("", "idle")).toBe("Type a page name, any word in a record name or alias, a customer PO or a document number.");
    expect(searchEmptyMessage("zzz", "ready")).toBe("No pages or records found · Try a page name, any word in a record name or alias, a customer PO or a document number.");
  });
});

describe("Me view", () => {
  it("lets a long buyer name shrink before the phone header controls and truncates the name, not the logo", () => {
    const brand = "North Shore Taproom and Restaurant at the Waterfront Beer Exchange";
    const props = { brand, headerRight: "Controls", children: "Shop" };
    const html = htmlOf(createElement(PortalShell, props));
    const header = html.match(/<header role="banner".*?<\/header>/)?.[0];
    expect(header).toMatch(/<span class="[^"]*min-w-0[^"]*md:hidden[^"]*">/);
    expect(header).toContain(`<span class="truncate">${brand}</span>`);
  });

  it("shows the signed-in identity and brewery choices", () => {
    const html = htmlOf(createElement(MeView, { model: meMaria }));
    expect(html).toContain(meMaria.email);
    expect(html).toContain(meMaria.name);
    for (const brewery of meMaria.breweries) expect(html).toContain(brewery.name);
  });

  it("submits only the other brewery and names it on Switch", () => {
    const model = { ...meMaria, breweries: [
      { id: "current", name: "Demo Brewing", current: true },
      { id: "other", name: "Ridgeline", current: false },
    ] };
    const html = htmlOf(createElement(MeView, { model, switchAction: async () => {} }));
    const forms = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/g) ?? [];
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatch(/<input[^>]*name="breweryId"[^>]*value="other"/);
    expect(forms[0]).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*aria-label="Switch to Ridgeline")[^>]*>Switch<\/button>/);
    expect(htmlOf(createElement(MeView, { model }))).toMatch(/<button[^>]*type="button"[^>]*>Switch<\/button>/);
  });

  it("keeps the Me title outside a scrollable body on short screens", () => {
    const html = htmlOf(createElement(MeSheet, null, createElement("button", null, "Sign out")));
    expect(html).toMatch(/<section[^>]*max-h-\[90svh\][^>]*>/);
    expect(html).toMatch(/<h2[^>]*>Me<\/h2>[\s\S]*<div[^>]*min-h-0[^>]*overflow-y-auto[^>]*><button>Sign out<\/button>/);
  });

  it("live staff and portal Me use the centered dialog", () => {
    const dialog = src("components/mgr/me-sheet.tsx");
    const staff = src("app/(app)/layout.tsx");
    const portal = src("app/(portal)/layout.tsx");
    expect(dialog).toMatch(/export function MeSheet/);
    expect(dialog).toMatch(/from "@\/components\/ui\/dialog"/);
    expect(dialog).toMatch(/<DialogContent\b/);
    expect(dialog).not.toMatch(/from "@\/components\/ui\/sheet"/);
    expect(dialog).not.toMatch(/useIsMobile/);
    expect(staff).toMatch(/<MeView\b/);
    expect(portal).toMatch(/<PortalMeView\b/);
  });
});

describe("Settings view", () => {
  it("shows the brewery settings heading", () => {
    expect(htmlOf(createElement(SettingsView, { model: settingsDemo }))).toContain(">Settings<");
  });

  it.each([
    ["brewery", ["SettingsForm", "ReportingBasisForm"]],
    ["production", ["ProductionDefaultsForm", "GravityUnitForm"]],
    ["releases", ["ReleaseSettingsForm"]],
    ["fulfillment", ["PortalFulfillmentForm", "PalletRulesForm"]],
    ["ai", ["AiModelSettingsForm", "AgentsSettingsForm", "SuggestionSettingsForm"]],
  ])("the live %s settings page mounts its forms, Admin only", (page, forms) => {
    const source = src(`app/(app)/settings/${page}/page.tsx`);
    for (const form of forms) expect.soft(source).toContain(`<${form} `);
    expect(source).toContain("await requireAdminContext(");
  });

  it("uses the shared inline warehouse form", () => {
    const fulfillmentForm = src("app/(app)/settings/portal-fulfillment-form.tsx");
    expect(fulfillmentForm).toContain("<PortalFulfillmentView");
    expect(fulfillmentForm).not.toMatch(/<select\b/);
  });

  it("keeps the Choose warehouse placeholder unselectable (#671 review)", () => {
    expect(src("components/mgr/views/portal-fulfillment.tsx")).toContain('{ value: "", label: "Choose warehouse", disabled: true }');
  });
});

describe("Team view", () => {
  it("shows roster roles and pending invitations", () => {
    const html = htmlOf(createElement(TeamView, { model: teamRoster }));
    for (const row of teamRoster.rows) expect(html).toContain(row.detail);
    for (const invitation of teamRoster.invitations) expect(html).toContain(invitation.email);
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

  it("explains the denied permission and required roles", () => {
    const html = htmlOf(createElement(DeniedView, { model: deniedInvoices }));
    expect(html).toContain(deniedInvoices.note);
    expect(html).toContain(deniedInvoices.needs);
    expect(html).toContain(">No access<");
  });

  it("the live denied page mounts DeniedView", () => {
    const page = src("app/(app)/denied/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/denied"/);
    expect(page).toMatch(/<DeniedView\b/);
  });
});

describe("First-run view", () => {
  it("names the brewery and renders the supplied setup steps", () => {
    const html = htmlOf(createElement(FirstRunView, { model: firstRunDemo, steps: createElement("p", null, "Invite your team") }));
    expect(html).toContain(`Set up ${firstRunDemo.brewery}`);
    expect(html).toContain("Invite your team");
    expect(html).not.toContain("inline form expanded");
  });

  it("the live first-run checklist mounts FirstRunView", () => {
    const page = src("app/(app)/first-run.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/first-run"/);
    expect(page).toMatch(/<FirstRunView\b/);
  });
});

describe("Entry views", () => {
  const h1s = (html: string) => [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map(([, text]) => text);

  it.each([
    ["Brewery staff sign in", createElement(EntryView, { model: signInModel })],
    ["Wholesale buyer sign in", createElement(EntryView, { model: portalSignInModel })],
    ["Reset password", createElement(EntryView, { model: resetPasswordModel })],
    ["Not found", createElement(EntryView, { model: pageNotFoundModel })],
    ["Create brewery", createElement(CreateBreweryView)],
    ["Link your Slack", createElement(ChatLinkConsentView)],
    ["Invitations", createElement(AccountInvitationsView, { invitations: [] })],
    ["Connect an agent", createElement(AgentConsentView, { model: null })],
    ["Something went wrong loading this page.", createElement(RouteErrorView)],
  ])("the %s card names MGR once and is headed by its own title", (title, page) => {
    const html = htmlOf(createElement(EntrySurface, null, page));
    expect(h1s(html)).toEqual([title]);
    expect(html.match(/>MGR</g)).toHaveLength(1);
  });

  it("Not found inside the app is headed like every other page", () => {
    const html = htmlOf(createElement(NotFoundView, { message: "Gone", backLabel: "Back" }));
    expect(html).toContain(renderToStaticMarkup(E.hd("Not found")));
  });

  it("an expired staff session opens the sign-in form, says so, and keeps the return target", async () => {
    vi.doMock("@/lib/auth/request-context", () => ({ getRequestAuthContext: () => ({ getIdentity: async () => null }) }));
    vi.doMock("@/lib/auth/invite", () => ({ signInDestination: vi.fn() }));
    vi.doMock("@/app/(auth)/actions", () => ({ login: vi.fn(), emailLogin: vi.fn() }));
    const { default: LoginPage } = await import("../app/(auth)/login/page");
    const html = htmlOf(await LoginPage({ searchParams: Promise.resolve({ error: "expired", next: "/orders" }) }));
    expect(h1s(html)).toEqual(["Brewery staff sign in"]);
    expect(html).toMatch(/role="alert"[\s\S]*Your session expired\. Sign in again\. Queued readings are still on this device/);
    expect(html).toContain('name="password"');
    expect(html).toMatch(/<input type="hidden" name="next" value="\/orders"/);
  });
});

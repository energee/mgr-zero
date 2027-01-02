// tests/delivery-view.test.ts — Routes, Route, Return route, Driver route,
// and Confirm delivery. Views own no sample data. Live RouteForm / ReturnRoute
// / DeliveredForm stay wrappers.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
// The stop page runs for real; only its reads are answered here.
const { stop, viewer } = vi.hoisted(() => ({ stop: vi.fn(), viewer: { roles: ["warehouse"] } }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "America/New_York" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery", userId: "driver", roles: viewer.roles }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: stop }));
import DeliveryStopPage from "../app/(app)/work/deliveries/[id]/page";
import { ConfirmDeliveryView, DeliveryReadoutView } from "../components/mgr/views/confirm-delivery";
import { RefusedReturnFormView } from "../components/mgr/views/refused-return";
import { DriverRouteView } from "../components/mgr/views/driver-route";
import { RouteView } from "../components/mgr/views/route";
import { RoutesView } from "../components/mgr/views/routes";
import {
  confirmDeliveryStop1, driverRouteA, returnRouteA, routeAPlan, routesDriver,
} from "./fixtures/delivery";
import { moveRouteStop, routePlanEdited, toggleRouteStop, type RoutePlan } from "../lib/mgr/route-view";
import { workHrefsFor } from "../components/mgr/work-tabs";
import { routeNext, toRoutesViewProps } from "../lib/mgr/routes-view";
import { driverLabel, driverOptions } from "../app/(app)/routes/labels";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const src = (file: string) => readFileSync(file, "utf8");

describe("Routes", () => {
  it("keeps Transfers and Packaging Work navigation in their shared views", () => {
    for (const [route, view] of [["transfers", "transfers"], ["packaging", "packaging-runs"], ["purchase-orders", "purchase-orders"]]) {
      expect(src(`app/(app)/${route}/page.tsx`)).toContain("workHrefs={workHrefsFor(brewery.roles)}");
      expect(src(`components/mgr/views/${view}.tsx`)).toContain("<WorkKindTabs");
      expect(src(`components/mgr/views/${view}.tsx`)).not.toMatch(/tabs\?: ReactNode/);
    }
  });
  it("uses the shared list and route-builder controls instead of JSX replacements", () => {
    expect(src("app/(app)/routes/page.tsx")).not.toMatch(/\blist=|tabs=\{null\}/);
    expect(src("app/(app)/routes/route-form.tsx")).toContain("<RouteView");
    expect(src("app/(app)/routes/route-form.tsx")).not.toMatch(/<Input\b|<Label\b|<Select\b/);
  });

  it("a route names its next action; an assigned route not yet departed has none (#1026)", () => {
    const open = [{ delivered_at: "2026-09-10T15:00:00Z" }, { delivered_at: null }];
    expect(routeNext({ departed_at: "2026-09-10T14:00:00Z", returned_at: null, driver_user_id: "d", stops: open })).toEqual({ verb: "Resume", tone: "info" });
    expect(routeNext({ departed_at: null, returned_at: null, driver_user_id: null, stops: [] })).toEqual({ verb: "Assign", tone: "attention" });
    expect(routeNext({ departed_at: null, returned_at: null, driver_user_id: "d", stops: [] })).toBeUndefined();
    expect(routeNext({ departed_at: "2026-09-10T14:00:00Z", returned_at: "2026-09-10T18:00:00Z", driver_user_id: "d", stops: open.slice(0, 1) })).toBeUndefined();
  });

  it("keeps another driver's run and Sales read access as plain route links", () => {
    const route = { departed_at: "departed", returned_at: null, driver_user_id: "driver", stops: [{ delivered_at: "closed" }] };
    expect(routeNext(route, { userId: "other", roles: ["warehouse"] })).toBeUndefined();
    expect(routeNext(route, { userId: "driver", roles: ["sales"] })).toBeUndefined();
    expect(routeNext(route, { userId: "driver", roles: ["sales", "warehouse"] })?.verb).toBe("Return");
    expect(routeNext(route, { userId: "admin", roles: ["admin"] })?.verb).toBe("Return");
  });

  it("a departed route with no open stop names Return; the driver records the truck back (#1505)", () => {
    expect(routeNext({ departed_at: "2026-09-10T14:00:00Z", returned_at: null, driver_user_id: "d", stops: [{ delivered_at: "2026-09-10T15:00:00Z" }] }))
      .toEqual({ verb: "Return", tone: "attention" });
    expect(toRoutesViewProps(routesDriver).rows.some(row => row.verb === "Return")).toBe(true);
  });

  // #1486: a returned route left /routes with no way back, and the empty list said "No routes yet".
  it("scopes Deliveries by an Open / Returned Status pick held in the URL (#1486)", () => {
    const inventory = toRoutesViewProps(routesDriver);
    expect(inventory.status).toBe("open");
    expect(inventory.statusOptions).toEqual([{ value: "open", label: "Open" }, { value: "returned", label: "Returned" }]);
    const live = toRoutesViewProps({ ...routesDriver, status: "returned", linked: true });
    expect(live.statusOptions.map((option) => option.href)).toEqual(["/routes", "/routes?status=returned"]);
    expect(htmlOf(createElement(RoutesView, { model: inventory }))).toMatch(/>Status<\/label>/);
    expect(src("app/(app)/routes/page.tsx")).toMatch(/runCommand\("list_routes", \{ status \}/);
  });

  it("an empty Open list points at Returned when routes were returned, and says No routes yet only when none exist (#1486)", () => {
    const empty = { title: "Deliveries", rows: [] };
    expect(toRoutesViewProps({ ...empty, anyReturned: true }).empty).toEqual({ title: "No open routes" });
    expect(toRoutesViewProps({ ...empty, anyReturned: false }).empty?.title).toBe("No routes yet");
    expect(toRoutesViewProps({ ...empty, status: "returned", anyReturned: false }).empty?.title).toBe("No returned routes");
  });

  it("capitalizes the stop and document states (#1486)", () => {
    // A picked transfer has not shipped, so a waiting document never says it has. An On delivery order adds that it is not invoiced.
    expect(src("app/(app)/routes/page.tsx")).toContain('"No route yet"');
    expect(htmlOf(createElement(DriverRouteView, { model: returnRouteA }))).toMatch(/>Done</);
  });

  // #1124: a driver reads as their roster email, never an id fragment or a made-up name.
  it("labels a route's driver by roster email, or says why there is none", () => {
    expect(driverLabel({ driver_user_id: "4d6d4e58-0000-4000-8000-000000000000", driver_email: "sam@example.test" })).toBe("sam@example.test");
    expect(driverLabel({ driver_user_id: null, driver_email: null })).toBe("driver not assigned");
    expect(driverLabel({ driver_user_id: "4d6d4e58-0000-4000-8000-000000000000", driver_email: null })).toBe("driver not on the team");
  });

  // #1124: the Driver picker reads like Team (email, then roles in order), and keeps a saved driver who can no longer drive.
  it("builds the Driver picker from the roster, keeping a saved driver who is not eligible", () => {
    const sam = { user_id: "a", email: "sam@example.test", roles: ["warehouse", "admin"] };
    expect(driverOptions([sam], null)).toEqual([{ id: "a", label: "sam@example.test · Admin, Warehouse" }]);
    expect(driverOptions([sam], { driver_user_id: "a", driver_email: "sam@example.test" })).toHaveLength(1);
    expect(driverOptions([sam], { driver_user_id: "b", driver_email: null })[1]).toEqual({ id: "b", label: "driver not on the team" });
    expect(driverOptions([sam], { driver_user_id: "b", driver_email: "riley@example.test" })[1]).toEqual({ id: "b", label: "riley@example.test · can no longer drive" });
  });

  it("an assigned route is a row link, not an Open verb; Resume and Assign stay verbs (#1026)", () => {
    const model = toRoutesViewProps({ title: "Routes", rows: [
      { key: "r", title: "Route C · 2026-09-12", detail: "2 stops · Dana", href: "/routes/r" },
      { key: "a", title: "Route A · 2026-09-10", detail: "departed", verb: "Resume", tone: "info", href: "/routes/a" },
    ] });
    const html = htmlOf(createElement(RoutesView, { model, createAction: null }));
    expect(html).toMatch(/<a[^>]*href="\/routes\/r"[^>]*>(?:(?!<\/a>)[\s\S])*Route C · 2026-09-12/);
    expect(html).toMatch(/>Resume</);
    // "Open" is the Status pick's value; the route row itself has no Open verb.
    expect(html).not.toMatch(/<(?:a|button)\b[^>]*>Open<\/(?:a|button)>/);
  });

  it("marks a late route Overdue before its detail, with or without a next action", () => {
    const model = toRoutesViewProps({ title: "Routes", rows: [
      { key: "r", title: "Late plan", detail: "2 stops", overdue: true, href: "/routes/r" },
      { key: "a", title: "Late run", detail: "Departed", overdue: true, verb: "Resume", tone: "info", href: "/routes/a" },
      { key: "n", title: "On time", detail: "1 stop", href: "/routes/n" },
    ] });
    const text = htmlOf(createElement(RoutesView, { model, createAction: null })).replace(/<[^>]+>/g, "|").replace(/[|\s]+/g, " ");
    expect(text).toMatch(/Late plan Overdue 2 stops/);
    expect(text).toMatch(/Late run Overdue Departed/);
    expect(text.match(/Overdue/g)).toHaveLength(2);
    expect(src("app/(app)/routes/page.tsx")).toContain("routeOverdue(routePhase(route), route.delivery_date, today)");
  });

  it("headed Deliveries, the sidebar's name, in the inventory and the live page (#1104)", () => {
    expect(htmlOf(createElement(RoutesView, { model: toRoutesViewProps(routesDriver) }))).toMatch(/<h1[^>]*>Deliveries</);
    expect(src("app/(app)/routes/page.tsx")).toContain('toRoutesViewProps({ title: "Deliveries"');
  });

  it("names the live Work tab links by the sidebar and keeps their pages (#1104)", () => {
    const html = htmlOf(createElement(RoutesView, { model: toRoutesViewProps(routesDriver), workHrefs: workHrefsFor(["warehouse"]) }));
    const links = [...html.matchAll(/<a\b[^>]*role="tab"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/g)].map(([, href, text]) => [text, href]);
    expect(links).toEqual([
      ["Queue", "/work"], ["Orders", "/orders"], ["Transfers", "/transfers"], ["Packaging", "/packaging"], ["Purchase orders", "/purchase-orders"], ["Deliveries", "/routes"],
      ["Pick", "/pick"], ["Replenishment", "/replenishment"],
    ]);
  });

  it("renders New route without leaking live hrefs", () => {
    const html = htmlOf(createElement(RoutesView, { model: toRoutesViewProps(routesDriver) }));
    expect(html).toMatch(/>New route</);
    expect(html).toMatch(/Route A/);
    expect(html).not.toMatch(/href="\/routes/);
  });

  it("the live deliveries page mounts RoutesView", () => {
    const page = src("app/(app)/routes/page.tsx");
    expect(page).toMatch(/<RoutesView\b/);
  });
});

describe("Route", () => {
  it("appends, moves and removes stops in driving order without leaving gaps or collisions", () => {
    const selected = { b: 5, a: 2 };
    const added = toggleRouteStop(selected, "c", true);
    expect(added).toEqual({ a: 1, b: 2, c: 3 });
    const moved = moveRouteStop(added, 2, -1);
    expect(moved).toEqual({ a: 1, c: 2, b: 3 });
    expect(toggleRouteStop(moved, "a", false)).toEqual({ c: 1, b: 2 });
    expect(moveRouteStop(moved, 0, 1)).toEqual({ c: 1, a: 2, b: 3 });
    expect(selected).toEqual({ b: 5, a: 2 });
  });
  it("lists the chosen stops first with named arrows and the load still visible", () => {
    const model = { ...routeAPlan, selection: { s3: 1, s2: 2 } };
    const html = htmlOf(createElement(RouteView, { model }));
    expect(html.indexOf("TRF-0004")).toBeLessThan(html.indexOf("ORD-0233"));
    expect(html.indexOf("ORD-0233")).toBeLessThan(html.indexOf("ORD-0231"));
    expect(html).toContain('aria-label="Move TRF-0004 · Storage down"');
    expect(html).toContain('aria-label="Move ORD-0233 · Al’s Bar · Dock up"');
    expect(html).toContain("2 cases, 1 keg");
    expect(html).not.toContain("Stop number for");
  });
  it("knows a plan that differs from the one last saved, whatever order its stops were ticked in", () => {
    const saved = { date: "2026-10-27", driverId: "u1", vehicle: "Van 1", name: "", selection: { a: 1, b: 2 } };
    expect(routePlanEdited(saved, saved)).toBe(false);
    expect(routePlanEdited({ ...saved, selection: { b: 2, a: 1 } }, saved)).toBe(false);
    const edits: Partial<RoutePlan>[] = [{ date: "2026-10-28" }, { driverId: "u2" }, { vehicle: "Van 2" }, { name: "North" }, { selection: { a: 1 } }, { selection: { a: 2, b: 1 } }, { selection: { a: 1, b: 2, c: 3 } }];
    for (const edit of edits) expect(routePlanEdited({ ...saved, ...edit }, saved)).toBe(true);
  });
  it("holds Depart route while the plan has unsaved edits and says to save first", () => {
    // The button's class list holds "disabled:" utilities, so these match the attribute itself.
    const html = htmlOf(createElement(RouteView, { model: { ...routeAPlan, saved: true, savedDriverId: "u1", edited: true } }));
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Depart route/);
    expect(html).toContain("Save the route plan before departing");
    const clean = htmlOf(createElement(RouteView, { model: { ...routeAPlan, saved: true, savedDriverId: "u1" } }));
    expect(clean).not.toMatch(/<button[^>]* disabled=""[^>]*>Depart route/);
    expect(clean).not.toContain("before departing");
  });
  it("opens a confirmation dialog for off-date departures only", () => {
    const model = { ...routeAPlan, saved: true, savedDriverId: "u1" };
    const trigger = /<button[^>]*aria-haspopup="dialog"[^>]*>Depart route<\/button>/;
    expect(htmlOf(createElement(RouteView, { model: { ...model, confirmDepartureDate: "2026-10-28" } }))).toMatch(trigger);
    expect(htmlOf(createElement(RouteView, { model }))).not.toMatch(trigger);
  });
  it("locks delivered stops and departs only with the saved driver, not an unsaved selection", () => {
    const html = htmlOf(createElement(RouteView, { model: { ...routeAPlan, savedDriverId: null, stops: [{ key: "s1", title: "Delivered stop", detail: "delivered", locked: true }] }, error: "Plan changed" }));
    expect(html).toContain("Plan changed");
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/);
    expect(html).not.toContain("Move Delivered stop");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Depart route/);
    expect(html).toContain("Assign a driver and save before departing");
    const empty = htmlOf(createElement(RouteView, { model: { ...routeAPlan, saved: false, selection: {} } }));
    expect(empty).not.toContain("Depart route");
    expect(empty).toMatch(/<button[^>]*disabled[^>]*>Save route plan/);
  });

  it("allows verified admin departure without an assigned driver and keeps read-only plans noninteractive", () => {
    const admin = htmlOf(createElement(RouteView, { model: { ...routeAPlan, savedDriverId: null, departReason: null } }));
    expect(admin).toMatch(/<button(?![^>]* disabled="")[^>]*>Depart route/);
    expect(admin).not.toContain("Assign a driver and save before departing");
    const readOnly = htmlOf(createElement(RouteView, { model: { ...routeAPlan, readOnly: true } }));
    expect(readOnly).not.toContain("Save route plan");
    expect(readOnly).not.toContain(">Depart route<");
    expect(readOnly).toContain("Only Warehouse or Admin");
    expect(readOnly).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/);
  });

  it("freezes edits and departure while a saved route request is unresolved", () => {
    const html = htmlOf(createElement(RouteView, { model: routeAPlan, blocked: true }));
    expect(html).toContain("Retry saved request");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Depart route/);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/);
    expect(html).toContain("Resolve the saved request first.");
  });

  it("#1517 a new route with no stop to plan shows only the empty state, not the form", () => {
    const html = htmlOf(createElement(RouteView, { model: { ...routeAPlan, saved: false, selection: {}, stops: [], ordersHref: "/orders?status=picked" } }));
    expect(html).toContain("No stops ready for a route");
    expect(html).toMatch(/href="\/orders\?status=picked"[^>]*>Open orders/);
    expect(html).not.toContain("Delivery date");
    expect(html).not.toContain("Save route plan");
  });
  it("links live users to Orders from empty route stops (#1258)", () => {
    const model = { ...routeAPlan, stops: [], selection: {}, saved: false, ordersHref: "/orders?status=picked" };
    const html = htmlOf(createElement(RouteView, { model }));
    expect(html).toMatch(/<a[^>]*href="\/orders\?status=picked"[^>]*>Open orders<\/a>/);
    expect(htmlOf(createElement(RouteView, { model: routeAPlan }))).not.toContain("Open orders");
  });
  it("returns to Deliveries, the Routes screen's sidebar name, from every page under it (#1104)", () => {
    for (const node of [
      createElement(RouteView, { model: { ...routeAPlan, backHref: "/routes" } }),
      createElement(DriverRouteView, { model: { ...driverRouteA, backHref: "/routes" } }),
      createElement(DriverRouteView, { model: { ...returnRouteA, backHref: "/routes" } }),
    ]) expect(htmlOf(node)).toMatch(/<a\b[^>]*href="\/routes"[^>]*>.*?Deliveries<\/a>/);
    for (const file of ["app/(app)/routes/[id]/page.tsx", "app/(app)/routes/route-form.tsx"]) {
      expect(src(file)).not.toContain('backTo: "Routes"');
    }
  });
  it("shows the order's note on the stop, and no Note row without one", () => {
    expect(htmlOf(createElement(ConfirmDeliveryView, { model: { ...confirmDeliveryStop1, note: "Ring at the side door" } }))).toContain("Ring at the side door");
    expect(htmlOf(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1 }))).not.toContain(">Note<");
  });

  it.each([["  Ring at the side door ", "Ring at the side door"], [" ", undefined], [null, undefined]])("the stop page passes the order's note %j", async (note, shown) => {
    stop.mockResolvedValue({
      delivery: {
        id: "s1", stop_no: 1, delivered_at: null, signed_by: null, outcome: null, stock_transfers: null,
        routes: { id: "r1", name: "Route A", delivery_date: "2026-09-10", driver_user_id: "driver", departed_at: "2026-09-10T12:00:00Z" },
        shipments: { invoice_timing: "now", orders: { order_no: 231, note, customers: { name: "Ridgeline" }, ship_tos: null } },
      },
      lines: [], invoice: null, signers: [], corrections: [],
    });
    const page = await DeliveryStopPage({ params: Promise.resolve({ id: `s-${note}` }) });
    expect(page.props.model.note).toBe(shown);
  });

  // One customer can have two orders on a route, so the customer's name alone does not say which stop this is.
  it.each([
    [231, null, "ORD-0231 · Ridgeline"], [231, "2026-09-10T15:00:00Z", "ORD-0231 · Ridgeline"], [null, null, "Order · Ridgeline"],
  ])("heads the stop with its order, open or finished (#2778): %j", async (order_no, delivered_at, heading) => {
    stop.mockResolvedValue({
      delivery: {
        id: "s1", stop_no: 1, delivered_at, signed_by: null, outcome: delivered_at && "delivered", stock_transfers: null,
        routes: { id: "r1", name: "Route A", delivery_date: "2026-09-10", driver_user_id: "driver", departed_at: "2026-09-10T12:00:00Z" },
        shipments: { invoice_timing: "now", orders: { order_no, note: null, customers: { name: "Ridgeline" }, ship_tos: null } },
      },
      lines: [], invoice: null, signers: [], corrections: [],
    });
    expect((await DeliveryStopPage({ params: Promise.resolve({ id: `heading-${order_no}-${delivered_at}` }) })).props.model.heading).toBe(heading);
  });
  it.each([
    ["customer", { invoice_timing: "now", orders: { order_no: 231, note: null, customers: { id: "c1", name: "Ridgeline" }, ship_tos: null } }, null, "/kegs/customers/c1?from=/work/deliveries/s1"],
    ["transfer", null, { id: "t1", transfer_no: 4, status: "in_transit", to_location: { name: "Storage" } }, undefined],
  ])("#2529 a finished %s stop links to its customer's keg balance, if it has a customer", async (kind, shipments, stock_transfers, href) => {
    stop.mockResolvedValue({
      delivery: {
        id: "s1", stop_no: 1, delivered_at: "2026-09-10T15:00:00Z", signed_by: "Sam", outcome: "delivered", shipments, stock_transfers,
        routes: { id: "r1", name: "Route A", delivery_date: "2026-09-10", driver_user_id: "driver", departed_at: "2026-09-10T12:00:00Z" },
      },
      lines: [], corrections: [], invoice: null, signers: [],
    });
    const html = htmlOf(await DeliveryStopPage({ params: Promise.resolve({ id: `empties-${kind}` }) }));
    expect(html.includes("Record empties")).toBe(Boolean(href));
    if (href) expect(html).toContain(`href="${href}"`);
  });

  it.each([["before", 0], ["after", 2]])("#2529 a wholly refused stop still links to the keg balance %s an Admin corrects it", async (when, corrected) => {
    stop.mockResolvedValueOnce({
      delivery: {
        id: "s1", stop_no: 1, delivered_at: "2026-09-10T15:00:00Z", signed_by: null, outcome: "refused", needs_credit: false, stock_transfers: null,
        shipments: { invoice_timing: "on_delivery", orders: { order_no: 231, note: null, customers: { id: "c1", name: "Ridgeline" }, ship_tos: null } },
        routes: { id: "r1", name: "Route A", delivery_date: "2026-09-10", driver_user_id: "driver", departed_at: "2026-09-10T12:00:00Z" },
      },
      lines: [{ id: "stout", name: "Stout · Keg", qty: 2, refused: 2, corrected }], corrections: [], invoice: null, signers: [],
    });
    if (!corrected) stop.mockResolvedValueOnce([{ order_line_id: "stout", outstanding_qty: 2 }]);
    const html = htmlOf(await DeliveryStopPage({ params: Promise.resolve({ id: `empties-${when}-correction` }) }));
    expect(html.includes("Check in refused beer")).toBe(corrected === 0);
    expect(html).toContain('href="/kegs/customers/c1?from=/work/deliveries/s1"');
  });

  describe("a finished stop with beer marked refused", () => {
    const finished = {
      delivery: {
        id: "s1", stop_no: 1, delivered_at: "2026-09-10T15:00:00Z", signed_by: "Sam", outcome: "partial", stock_transfers: null, needs_credit: false,
        routes: { id: "r1", name: "Route A", delivery_date: "2026-09-10", driver_user_id: "driver", departed_at: "2026-09-10T12:00:00Z" },
        shipments: { invoice_timing: "on_delivery", orders: { order_no: 231, note: null, customers: { name: "Ridgeline" }, ship_tos: null } },
      },
      lines: [{ id: "pils", name: "Pils · Case", qty: 5, refused: 2.3, corrected: 0.2 }, { id: "stout", name: "Stout · Keg", qty: 1, refused: 0, corrected: 0 }],
      corrections: [{ id: "e1", created_at: "2026-09-10T19:05:00Z", reason: "Wrong line", lines: [{ order_line_id: "pils", qty: 0.2 }] }],
      invoice: null, signers: [],
    };
    const outstanding = [{ order_line_id: "pils", outstanding_qty: 2.1 }];
    let visit = 0;
    const page = async (roles: string[], returns: unknown[] = outstanding) => {
      viewer.roles = roles;
      stop.mockImplementation(async (name: string) => name === "get_delivery_stop" ? finished : returns);
      return (await DeliveryStopPage({ params: Promise.resolve({ id: `finished-${visit++}` }) })).props;
    };

    it("reads each line after its corrections and says what each correction changed", async () => {
      const { model, readout } = await page(["warehouse"]);
      expect(model.lines.map((line: { qty: string }) => line.qty)).toEqual(["2.9 accepted · 2.1 refused", "1 accepted · 0 refused"]);
      expect(readout).toMatchObject({ outcome: "Partly delivered", corrections: [{ when: expect.stringContaining("3:05"), text: "0.2 × Pils · Case was delivered: Wrong line" }] });
      expect(htmlOf(createElement(DeliveryReadoutView, { state: readout }))).toContain("0.2 × Pils · Case was delivered: Wrong line");
    });

    it("offers the correction to an Admin alone, and only while refused beer is outstanding", async () => {
      expect((await page(["warehouse", "sales"])).correction).toBeFalsy();
      expect((await page(["admin"], [])).correction).toBeFalsy();
      expect((await page(["admin"])).correction.props).toMatchObject({
        deliveryId: "s1", billingNote: "The customer is billed for this beer on the stop's invoice. This cannot be undone.", lines: [{ key: "pils", title: "Pils · Case", qty: "2.1" }],
      });
    });
  });

  it("wraps a long unbroken note, such as a pasted map link, inside its row", () => {
    expect(htmlOf(createElement(ConfirmDeliveryView, { model: { ...confirmDeliveryStop1, note: "https://maps.example/long" } })))
      .toContain('<span class="wrap-anywhere">https://maps.example/long</span>');
  });

  it("keeps Work route links within the staff navigation permissions", () => {
    expect(workHrefsFor(["brewer"])).toEqual({ all: "/work", batches: "/batches", runs: "/packaging" });
    expect(workHrefsFor(["warehouse"]).routes).toBe("/routes");
    expect(workHrefsFor(["sales"]).routes).toBeUndefined();
  });

  it("Add to route on an unassigned row opens New route with that document ticked (#1505)", () => {
    expect(src("app/(app)/routes/page.tsx")).toContain('verb: "Add to route", tone: "attention" as const, href: `/routes/new?add=${document.id}`');
  });

  it("the live route pages delegate to RouteForm and the shared RouteView", () => {
    const planned = src("app/(app)/routes/[id]/page.tsx");
    const created = src("app/(app)/routes/new/page.tsx");
    expect(planned).toMatch(/<RouteForm\b/);
    expect(created).toMatch(/<RouteForm\b/);
    expect(src("app/(app)/routes/route-form.tsx")).toMatch(/<RouteView\b/);
    expect(planned + created).not.toMatch(/\bform=/);
  });
});

describe("Driver route", () => {
  it("links every open stop to its delivery and marks one Next", () => {
    const live = htmlOf(createElement(DriverRouteView, { model: driverRouteA }));
    for (const key of ["s1", "s2", "s3"]) expect(live).toContain(`href="/work/deliveries/${key}"`);
    expect(live.match(/>Deliver</g)).toHaveLength(3);
    expect(live.match(/>Next</g)).toHaveLength(1);
    expect(live.match(/>Later</g)).toHaveLength(2);
  });
});

describe("Confirm delivery", () => {
  it("shows the original reason on a stop refused because the customer was closed", async () => {
    viewer.roles = ["warehouse"];
    stop.mockResolvedValueOnce({ delivery: {
      id: "legacy", stop_no: 1, delivered_at: "2026-10-01T12:00:00Z", signed_by: null, outcome: "refused",
      refusal_reason: "closed", refusal_note: null, stock_transfers: null, needs_credit: false,
      routes: { id: "r1", name: "North", driver_user_id: "driver", departed_at: "2026-10-01T09:00:00Z" },
      shipments: { invoice_timing: "on_delivery", orders: { customers: { name: "Jetty" }, ship_tos: null } },
    }, lines: [{ id: "case", name: "Pale", qty: 1, refused: 1 }], invoice: null, signers: [], corrections: [] });
    stop.mockResolvedValueOnce([]);
    const html = htmlOf(await DeliveryStopPage({ params: Promise.resolve({ id: "legacy" }) }));
    expect(html).toContain("Closed / no access");
  });
  it("omits a success badge for an invoice-less refusal, keeping invoice and transfer readouts", () => {
    const state = { kind: "delivered" as const, receivedBy: "", outcome: "Refused", transfer: false, invoice: null, checkInHref: "/work/deliveries/refused/return" };
    const refused = htmlOf(createElement(DeliveryReadoutView, { state }));
    expect(refused).toContain("Refused");
    expect(refused).toContain('href="/work/deliveries/refused/return"');
    expect(refused).not.toContain("Received by");
    expect(htmlOf(createElement(DeliveryReadoutView, { state: { ...state, receivedBy: "Lee" } }))).toContain("Lee");
    expect(refused).not.toContain("Delivered");
    expect(refused).not.toContain("bg-dot-success");
    expect(htmlOf(createElement(DeliveryReadoutView, { state: { ...state, invoice: "INV-0007" } }))).toContain("INV-0007");
    expect(htmlOf(createElement(DeliveryReadoutView, { state: { ...state, transfer: true } }))).toContain("Transfer remains in transit until received or cancelled");
  });

  it.each([
    { timing: "on_delivery", count: 0, needsCredit: false },
    { timing: "on_delivery", count: 1, needsCredit: false },
    { timing: "now", count: 1, needsCredit: false },
    { timing: "now", count: 1, needsCredit: true },
  ])("keeps refusal facts but only links Warehouse to outstanding stock-only returns ($timing, $count, credit: $needsCredit)", async ({ timing, count, needsCredit }) => {
    viewer.roles = ["warehouse"];
    stop.mockResolvedValueOnce({ delivery: {
      id: "completed", stop_no: 2, delivered_at: "2026-10-12T12:00:00Z", signed_by: "Kim", outcome: "partial",
      refusal_reason: "damaged", refusal_note: "Broken case", stock_transfers: null, needs_credit: needsCredit,
      routes: { id: "r1", name: "North", driver_user_id: "driver", departed_at: "2026-10-12T09:00:00Z" },
      shipments: { invoice_timing: timing, orders: { customers: { name: "Jetty" }, ship_tos: null } },
    }, lines: [{ id: "case", name: "Pale", qty: 0.3, refused: 0.1 }], invoice: null, signers: [], corrections: [] });
    if (!needsCredit) stop.mockResolvedValueOnce(count ? [{ outstanding_qty: 0.1 }] : []);
    const html = htmlOf(await DeliveryStopPage({ params: Promise.resolve({ id: `completed-${count}` }) }));
    for (const fact of ["Damaged in transit", "Broken case", "0.2 accepted · 0.1 refused"]) expect(html).toContain(fact);
    expect(html.includes('href="/work/deliveries/completed/return"')).toBe(count > 0 && !needsCredit);
  });

  it("pairs each beer with its refusal count and preserves read-only and transfer lists", () => {
    const live = htmlOf(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1 }));
    expect(live.match(/>Hazy IPA · ½ bbl keg</g)).toHaveLength(1);
    expect(live).toContain("Shipped 4");
    expect(live).toContain('aria-label="Hazy IPA · ½ bbl keg · refused"');
    const readOnly = htmlOf(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1, readout: { kind: "not_assigned" } }));
    const transfer = htmlOf(createElement(ConfirmDeliveryView, { model: { ...confirmDeliveryStop1, transfer: true } }));
    for (const html of [readOnly, transfer]) {
      expect(html).toContain("Hazy IPA · ½ bbl keg");
      expect(html).not.toContain("Hazy IPA · ½ bbl keg · refused");
    }
  });
  it("allows hundredth-case return allocations while keeping keg controls whole", () => {
    const model = {
      title: "Check in", locationId: "wh", locations: [{ value: "wh", label: "Warehouse" }],
      bins: [{ value: "cold", label: "Cold", locationId: "wh" }],
      lines: [
        { id: "case", name: "Case", outstanding: 1, sources: [{ id: "half", label: "Half case", returnable: 0.5, packageType: "can" as const }] },
        { id: "keg", name: "Keg", outstanding: 1, sources: [{ id: "whole", label: "Whole keg", returnable: 1, packageType: "keg" as const }] },
      ],
    };
    const markup = htmlOf(createElement(RefusedReturnFormView, { model }));
    expect(markup).toMatch(/step="0.01"[^>]*value="0.5"/);
    expect(markup).toMatch(/step="1"[^>]*value="1"/);
  });

  it("says why Check in refused beer waits when the return location has several bins", () => {
    const model = {
      title: "Check in", locationId: "wh", locations: [{ value: "wh", label: "Warehouse" }],
      bins: [{ value: "cold", label: "Cold", locationId: "wh" }, { value: "dry", label: "Dry", locationId: "wh" }],
      lines: [{ id: "case", name: "Case", outstanding: 2, sources: [{ id: "s1", label: "No lot · Cold", returnable: 6, packageType: "can" as const }] }],
    };
    const markup = htmlOf(createElement(RefusedReturnFormView, { model }));
    expect(markup).toContain("Still needed: a destination bin for each received quantity.");
    expect(markup).toMatch(/<button[^>]* disabled=""[^>]*>Check in refused beer/);
    const oneBin = htmlOf(createElement(RefusedReturnFormView, { model: { ...model, bins: model.bins.slice(0, 1) } }));
    expect(oneBin).not.toContain("Still needed");
    expect(oneBin).not.toMatch(/<button[^>]* disabled=""[^>]*>Check in refused beer/);
  });

  it("names the transfer's current terminal state rather than claiming it remains in transit", () => {
    for (const transferStatus of ["received", "cancelled"]) {
      const html = htmlOf(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1, readout: {
        kind: "delivered", receivedBy: "", outcome: "Refused", transfer: true, transferStatus,
        transferHref: "/transfers/transfer", invoice: "",
      } }));
      expect(html).toContain(`Transfer ${transferStatus}`);
      expect(html).not.toContain("remains in transit");
      expect(html).toMatch(/href="\/transfers\/transfer"/);
    }
  });

  it("suppresses a refused-beer mutation link when the live caller cannot perform it", () => {
    const html = htmlOf(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1, readout: {
      kind: "delivered", receivedBy: "", outcome: "Refused", transfer: false, invoice: "INV-0001",
    } }));
    expect(html).toContain("Refused");
    expect(html).not.toContain("Check in refused beer");
  });

  it("distinguishes an unrecorded customer ship-to from an internal transfer", () => {
    const missing = htmlOf(createElement(ConfirmDeliveryView, { model: { ...confirmDeliveryStop1, shipTo: null } }));
    expect(missing).toContain('role="alert"');
    const transfer = htmlOf(createElement(ConfirmDeliveryView, { model: {
      ...confirmDeliveryStop1, heading: "TRF-0004 · Storage", shipTo: undefined, invoiceTiming: "None · stock transfer",
    } }));
    expect(transfer).toContain("Storage");
    expect(transfer).not.toContain('role="alert"');
    expect(transfer).not.toContain("Fictional Lane");
  });
});

describe("Confirm delivery brand alias", () => {
  it("draws a line's brand alias muted under its name", () => {
    const model = { ...confirmDeliveryStop1, lines: [{ key: "g", title: "Masai Giraffe · Sixtel", alias: "Animal #31", qty: "4" }] };
    expect(htmlOf(createElement(ConfirmDeliveryView, { model }))).toContain('<span>Masai Giraffe · Sixtel</span><span class="text-xs font-normal text-muted-foreground">Animal #31</span>');
  });
});

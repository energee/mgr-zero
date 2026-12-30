import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cache, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { E } from "@/components/mgr/e";
import { DriverRouteView } from "@/components/mgr/views/driver-route";
import { runCommand, type Ctx, type StaffRole } from "@/lib/commands/registry";
import { recordEmptiesHref } from "@/lib/mgr/record-empties-link";
import { refusedReturnHref } from "@/lib/mgr/refused-return-link";
import "@/lib/commands/all";
import { formatTime } from "@/lib/time-window";
import { isUuid } from "@/lib/uuid";
import { orNotFound } from "@/lib/mgr/not-found";
import { driverBlock, routeReturnPolicy } from "@/lib/mgr/fulfillment-workflow";
import { deliveryOutcomeLabel } from "@/lib/mgr/order-status";
import { driverLabel, routeTitle, type Route, type RouteList, type Stop } from "@/app/(app)/routes/labels";
import { driverRouteA, returnRouteA } from "./fixtures/delivery";

const ROUTE_ID = "afffffff-ffff-4fff-8fff-ffffffffffff";
const RETURN_HREF = `/work/deliveries/${returnRouteA.stops[1].key}/return`;
const require = createRequire(import.meta.url);

// Follow record-page-titles.test.ts: execute the real page declarations over a
// fixture query boundary, keeping its actual permission checks and rendered views.
const source = ts.createSourceFile("route-page.tsx", readFileSync("app/(app)/routes/[id]/page.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = source.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(source)).join("\n");
const { outputText } = ts.transpileModule(declarations, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});

type Phase = "open stops" | "all stops done" | "returned";
type Timing = "now" | "on_delivery";

async function renderRoute(roles: StaffRole[], phase: Phase, invoiceTiming: Timing, outstanding = 2, driverId: string | null = "driver", needsCredit = invoiceTiming === "now", customerId: string | null = "customer") {
  const refused = returnRouteA.stops[1];
  const stop: Stop = {
    id: refused.key, route_id: ROUTE_ID, stop_no: 2, label: refused.title,
    delivered_at: "2026-09-10T13:15:00Z", outcome: "partial", outstanding_qty: outstanding,
    invoice_timing: invoiceTiming, needs_credit: needsCredit, shipment_id: "shipment", stock_transfer_id: null, customer_id: customerId,
  };
  const route: Route = {
    id: ROUTE_ID, name: "Route A", delivery_date: "2026-09-10", driver_user_id: driverId, driver_email: driverId ? "sam@example.test" : null,
    vehicle: "Box truck 2", note: null, departed_at: "2026-09-10T12:10:00Z",
    returned_at: phase === "returned" ? "2026-09-10T15:00:00Z" : null,
    stops: phase === "open stops" ? [stop, ...driverRouteA.stops.slice(0, 2).map((open, index) => ({
      ...stop, id: `open-${open.key}`, stop_no: 3 + index, label: open.title,
      delivered_at: null, outcome: null, outstanding_qty: 0,
    }))] : [stop],
  };
  const ctx: Ctx = { db: null as unknown as Ctx["db"], userId: "driver", breweryId: "brewery", roles };
  const list: RouteList = { routes: [route], unassigned: [], drivers: [], today: "2026-09-10", anyReturned: phase === "returned" };
  const bindings = {
    cache, isUuid, orNotFound, recordEmptiesHref, refusedReturnHref, formatTime, driverLabel, routeTitle, routeReturnPolicy, deliveryOutcomeLabel,
    E, DriverRouteView, driverBlock,
    getActiveBrewery: async () => ({ id: ctx.breweryId, timeZone: "UTC" }),
    buildContext: async () => ctx,
    runCommand: async () => list,
    ReturnRoute: () => null,
  };
  const page = {} as { default: (props: { params: Promise<{ id: string }> }) => Promise<ReactElement> };
  new Function("exports", "require", ...Object.keys(bindings), outputText)(page, require, ...Object.values(bindings));
  return renderToStaticMarkup(await page.default({ params: Promise.resolve({ id: ROUTE_ID }) }));
}

it.each([
  { roles: ["sales"], assigned: "driver", allowed: false },
  { roles: ["warehouse"], assigned: "someone-else", allowed: false },
  { roles: ["warehouse"], assigned: null, allowed: false },
  { roles: ["warehouse"], assigned: "driver", allowed: true },
  { roles: ["sales", "warehouse"], assigned: "driver", allowed: true },
  { roles: ["admin"], assigned: null, allowed: true },
  { roles: ["admin"], assigned: "someone-else", allowed: true },
] satisfies { roles: StaffRole[]; assigned: string | null; allowed: boolean }[])("shows Next to $roles with driver $assigned, Deliver on every open stop allowed=$allowed", async ({ roles, assigned, allowed }) => {
  const html = await renderRoute(roles, "open stops", "now", 2, assigned);
  // Only the lowest open stop is Next, but a driver may deliver out of order.
  expect(html.match(/>Next</g)).toHaveLength(1);
  expect(html.match(/>Later</g)).toHaveLength(1);
  expect(html.includes(">Deliver<")).toBe(allowed);
  for (const stop of driverRouteA.stops.slice(0, 2)) expect(html.includes(`href="/work/deliveries/open-${stop.key}"`), stop.key).toBe(allowed);
});

const permissions: { roles: StaffRole[]; timing: Timing; allowed: boolean }[] = [
  { roles: ["sales"], timing: "on_delivery", allowed: false },
  { roles: ["warehouse"], timing: "on_delivery", allowed: true },
  { roles: ["admin"], timing: "on_delivery", allowed: true },
  { roles: ["sales", "warehouse"], timing: "on_delivery", allowed: true },
  { roles: ["sales"], timing: "now", allowed: true },
  { roles: ["warehouse"], timing: "now", allowed: false },
  { roles: ["admin"], timing: "now", allowed: true },
  { roles: ["sales", "warehouse"], timing: "now", allowed: true },
];

describe.each(["open stops", "all stops done", "returned"] as const)("route check-in with %s", phase => {
  it.each(permissions)("keeps outstanding beer visible for $roles on $timing, action allowed=$allowed", async ({ roles, timing, allowed }) => {
    const html = await renderRoute(roles, phase, timing);
    expect(html).toContain(`href="/work/deliveries/${returnRouteA.stops[1].key}"`);
    expect(html).toContain(timing === "now" && !allowed ? "2 refused · Admin or Sales records the return" : "2 awaiting check-in");
    if (allowed) {
      expect(html).toContain(`href="${RETURN_HREF}"`);
      expect(html).toContain(">Check in<");
    } else {
      expect(html).not.toContain(RETURN_HREF);
      expect(html).not.toContain(">Check in<");
    }
  });

  it.each([
    { roles: ["sales"], allowed: false },
    { roles: ["warehouse"], allowed: true },
    { roles: ["admin"], allowed: true },
  ] satisfies { roles: StaffRole[]; allowed: boolean }[])("uses stock-only permissions for a closed invoice: $roles", async ({ roles, allowed }) => {
    const html = await renderRoute(roles, phase, "now", 2, "driver", false);
    expect(html.includes(`href="${RETURN_HREF}"`)).toBe(allowed);
    expect(html).toContain("2 awaiting check-in");
  });

  it.each(["now", "on_delivery"] as const)("has no check-in action or outstanding warning once %s beer is settled", async timing => {
    const html = await renderRoute(["admin"], phase, timing, 0);
    expect(html).not.toContain(RETURN_HREF);
    expect(html).not.toContain(">Check in<");
    expect(html).not.toContain("awaiting check-in");
    expect(html).toContain(">Done<");
  });
});

describe.each(["open stops", "all stops done", "returned"] as const)("#2529 Record empties with %s", phase => {
  const EMPTIES_HREF = `/kegs/customers/customer?from=/routes/${ROUTE_ID}`;

  it.each([["warehouse", true], ["admin", true], ["sales", false]] as const)("a finished customer stop's link for %s: %s", async (role, allowed) => {
    for (const outstanding of [0, 2]) {
      const html = await renderRoute([role], phase, "on_delivery", outstanding);
      // One finished stop, so an open stop never carries the link.
      expect(html.match(/>Record empties</g) ?? []).toHaveLength(allowed ? 1 : 0);
      expect(html.includes(`href="${EMPTIES_HREF}"`)).toBe(allowed);
      // Every row has this link, so each names its stop to a screen reader.
      expect(html.includes(`Record empties<span class="sr-only"> Stop 2 · ${returnRouteA.stops[1].title}</span>`)).toBe(allowed);
    }
  });

  it("a transfer stop has no customer and no link", async () => {
    expect(await renderRoute(["admin"], phase, "on_delivery", 0, "driver", false, null)).not.toContain("Record empties");
  });
});

/** A chainable read that answers every filter with the same rows. */
function read(rows: unknown[]) {
  const answer = Promise.resolve({ data: rows, error: null, count: rows.length });
  const query: unknown = new Proxy({}, { get: (_target, key) => {
    if (key === "then") return answer.then.bind(answer);
    if (key === "single") return () => Promise.resolve({ data: rows[0], error: null });
    return () => query;
  } });
  return query;
}

it("list_routes adds a stop's refused hundredths without a binary remainder", async () => {
  const tables: Record<string, unknown[]> = {
    routes: [{ id: ROUTE_ID, name: "North", delivery_date: "2026-10-22", driver_user_id: null }],
    deliveries: [{ id: "stop", route_id: ROUTE_ID, stop_no: 1, shipments: null, stock_transfers: null }],
    refused_delivery_returns: [0.1, 0.2].map(outstanding_qty => ({ delivery_id: "stop", outstanding_qty })),
    staff_brewery: [{ timezone: "America/New_York" }],
  };
  const db = { from: (table: string) => read(tables[table] ?? []), rpc: () => read([]) } as unknown as Ctx["db"];
  const list = await runCommand("list_routes", {}, { db, userId: "user", breweryId: "brewery", roles: ["admin"] }) as RouteList;
  expect(list.routes[0].stops[0].outstanding_qty).toBe(0.3);
});

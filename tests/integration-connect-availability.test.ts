import { beforeEach, expect, it, vi } from "vitest";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InvoicesView } from "@/components/mgr/views/invoices";
import { AccountingView, QboConnectionView } from "@/components/mgr/views/accounting";
import { PointOfSaleView, ConnectSquareView } from "@/components/mgr/views/pos";
import { toAccountingViewProps } from "@/lib/mgr/accounting-view";
import { toPosMenuSetup } from "@/lib/mgr/pos-view";
import { BreweryProvider } from "@/lib/brewery-provider";

const state = vi.hoisted(() => ({ configured: false, connected: false, connectionId: undefined as string | undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (href: string) => { throw new Error(`redirect:${href}`); },
}));
vi.mock("@/lib/commands/all", () => ({}));
// A dialog's portal draws nothing on the server, so forms are drawn in place.
vi.mock("@/components/mgr/command-form", async original => ({ ...await original<object>(),
  CommandForm: ({ trigger, children }: { trigger?: ReactNode; children: ReactNode }) => createElement("div", null, trigger, children) }));
vi.mock("@/lib/brewery", () => {
  const brewery = { id: "brewery", roles: ["admin"], timeZone: "UTC" };
  return { getActiveBrewery: async () => brewery, requireAdminContext: async () => ({ brewery, ctx: {} }) };
});
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({}) }));
vi.mock("@/lib/qbo", () => ({ isQboConfigured: () => state.configured }));
vi.mock("@/lib/pos", () => ({ isSquareConfigured: () => state.configured }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: async (name: string) => {
  if (name === "get_qbo_connection" || name === "get_pos_integration_health") return {
    connected: false, connectionId: state.connectionId, state: "disconnected", realmLabel: null, merchantLabel: null, lastError: null,
  };
  if (name === "get_qbo_sync_status") return { latest: null, lastSuccess: null, latestFailure: null, retryRequestId: null };
  if (name === "list_invoices") return { rows: [], nextCursor: null, total: 0 };
  if (name === "list_pos_locations" && state.connectionId) {
    return [{ externalLocationId: "square", name: "Main bar", mgrLocationId: "warehouse" }];
  }
  if (["list_pos_locations", "list_sale_channels", "list_pos_variations"].includes(name)) return [];
  if (name === "get_square_connected") return { connected: state.connected };
  if (name === "list_locations") return [{ id: "warehouse", name: "Warehouse" }];
  throw new Error(name);
} }));
import InvoicesPage from "@/app/(app)/invoices/page";
import PosPage from "@/app/(app)/settings/pos/page";
import SquareLocationsPage from "@/app/(app)/settings/pos/locations/page";
import MenuPage from "@/app/(app)/menu/page";

beforeEach(() => { state.configured = false; state.connected = false; state.connectionId = undefined; });

it("returns a bookmarked Square locations page to setup until the seller reconnects", async () => {
  state.configured = true;
  state.connectionId = "previous-connection";
  await expect(SquareLocationsPage()).rejects.toThrow("redirect:/settings/pos");
  state.connected = true;
  const html = renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "staff" }, await SquareLocationsPage()));
  expect(html).toContain("Main bar");
  expect(html).toContain("Retire mapping");
});

it("gates invoice navigation using deployment configuration, not Admin permission", async () => {
  const page = await InvoicesPage({ searchParams: Promise.resolve({}) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain("QuickBooks isn’t available for your brewery yet. Ask MGR support to turn it on.");
  expect(html).not.toMatch(/>Connect</);
  expect(html).not.toContain('href="/settings/accounting"');
  expect(html).not.toContain("reconnected");
  expect(html).not.toContain("stale");
  state.configured = true;
  // Connect opens Accounting, which draws Connect QuickBooks itself (#1509).
  expect(renderToStaticMarkup(await InvoicesPage({ searchParams: Promise.resolve({}) }))).toContain('href="/settings/accounting"');
});

it("gates Connect Square on Point of sale itself (#1509)", async () => {
  // The staff layout supplies the command context around this page.
  const renderPos = async () => renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "staff" },
    await PosPage({ searchParams: Promise.resolve({}) })));
  const html = await renderPos();
  expect(html).toContain("Square isn’t available for your brewery yet. Ask MGR support to turn it on.");
  expect(html.match(/<button[^>]*>Connect Square<\/button>/)?.[0]).toContain(' disabled=""');
  state.configured = true;
  expect((await renderPos()).match(/<button[^>]*>Connect Square<\/button>/)?.[0]).not.toContain(' disabled=""');
});

it("passes deployment availability through Menu before offering Square setup (#1397)", async () => {
  // The staff layout supplies the command context around this page.
  const renderMenu = async () => renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "staff" },
    await MenuPage({ searchParams: Promise.resolve({}) })));
  const html = await renderMenu();
  expect(html).toContain("Square isn’t available for your brewery yet. Ask MGR support to turn it on.");
  expect(html).not.toContain('href="/settings/pos"');
  expect(html).not.toContain("Set up Square");
  state.configured = true;
  expect(await renderMenu())
    .toContain('href="/settings/pos"');
});

it("uses the same unavailable reasons at both entry and final Connect controls", () => {
  const qbo = renderToStaticMarkup(createElement(QboConnectionView, { configured: false }));
  const square = renderToStaticMarkup(createElement(ConnectSquareView, { configured: false }));
  expect(qbo).toContain("QuickBooks isn’t available for your brewery yet. Ask MGR support to turn it on.");
  expect(square).toContain("Square isn’t available for your brewery yet. Ask MGR support to turn it on.");
  expect(qbo).toContain("disabled");
  expect(square).toContain("disabled");
});

it("warns about stale QuickBooks payments only with an actual previous connection", async () => {
  state.configured = true;
  state.connectionId = "previous-connection";
  expect(renderToStaticMarkup(await InvoicesPage({ searchParams: Promise.resolve({}) }))).toContain("Payment status may be stale until QuickBooks is reconnected and synced.");
  const model = toAccountingViewProps({ connected: false, state: "disconnected", realmLabel: null, lastError: null });
  const draw = (reconnect: boolean) => renderToStaticMarkup(createElement(AccountingView, { model: { ...model, reconnect }, sync: createElement("span", null, "Sync QuickBooks · Payment status may be stale") }));
  expect(draw(false)).not.toContain("stale");
  expect(draw(false)).not.toContain("Sync QuickBooks");
  expect(draw(true)).toContain("Sync QuickBooks");
});

it("does not describe a never-connected Square seller as a reconnect", () => {
  expect(toPosMenuSetup({ admin: false, connected: false, configured: true, observed: 0 })).toEqual({ title: "Square isn’t connected" });
  expect(renderToStaticMarkup(createElement(ConnectSquareView))).not.toContain("Reconnect Square");
  expect(renderToStaticMarkup(createElement(ConnectSquareView, { reconnect: true }))).toContain("Reconnect Square");
});

it("keeps Admin-only guidance distinct from an integration that is unavailable", () => {
  const connection = { connected: false, detail: "Not connected", canConnect: false, configured: false };
  const html = renderToStaticMarkup(createElement(InvoicesView, { rows: [], connection }));
  expect(html).toContain("QuickBooks isn’t available for your brewery yet. Ask MGR support to turn it on.");
  expect(html).not.toContain("Admin must connect");
});

it("does not replace a healthy connection with an unavailable Connect action", () => {
  const model: ComponentProps<typeof PointOfSaleView>["model"] = { connected: true, merchant: "Verified seller", state: "Connected" };
  const html = renderToStaticMarkup(createElement(PointOfSaleView, { model }));
  expect(html).toContain("Verified seller");
  expect(html).toContain("Disconnect");
  expect(html).not.toContain("Ask MGR support to turn it on.");
});

// tests/settings-hub.test.ts — /settings is a list of links: every row opens its
// own page under the name Search and the browser tab use, and says what is set
// there. The forms live on those pages (tests/settings-view.test.ts).
import { existsSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SettingsPageView, SettingsView } from "@/components/mgr/views/settings";
import "@/lib/commands/all";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import { canOpen, navTitle } from "@/lib/mgr/nav";
import { optionalPageQuery } from "@/lib/mgr/page-query";
import { searchDestinations } from "@/lib/mgr/search-palette-state";
import { breweryStatus, connectionStatus, fulfillmentStatus } from "@/lib/mgr/settings-view";
import { settingsDemo } from "./fixtures/settings";

const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
const rows = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(?=<div[^>]*data-row)([\s\S]*?)<\/a>/g)]
  .map(([, href, body]) => ({ href, title: /data-slot="item-title"[^>]*>([^<]*)</.exec(body)![1], body }));

describe("Settings hub", () => {
  it("groups one link per page, with no form and no in-page jump", () => {
    expect([...html.matchAll(/<h([12])[^>]*>([^<]+)</g)].map(([, level, text]) => `${level} ${text}`)).toEqual([
      "1 Settings", "2 People and places", "2 Brewery", "2 Sales", "2 Connections", "2 AI",
    ]);
    expect(rows.map(({ title, href }) => [title, href])).toEqual([
      ["Team", "/settings/team"], ["Locations", "/locations"], ["Import", "/settings/import"],
      ["Brewery details", "/settings/brewery"], ["Production defaults", "/settings/production"],
      ["Water profiles", "/catalog/water-profiles?from=settings"],
      ["Sale channels", "/settings/channels"], ["Releases", "/settings/releases"], ["Fulfillment and pallets", "/settings/fulfillment"],
      ["Accounting", "/settings/accounting"], ["Point of sale", "/settings/pos"], ["Chat", "/settings/chat"],
      ["AI and agents", "/settings/ai"],
    ]);
    expect(html).not.toMatch(/<form|href="#/);
  });

  it("opens real pages whose tab title is the row's name", () => {
    for (const { href, title } of rows) {
      const path = href.split("?")[0];
      expect.soft(existsSync(`app/(app)${path}/page.tsx`), path).toBe(true);
      expect.soft(navTitle(path), path).toBe(title);
    }
  });

  it("keeps the brewery's settings pages Admin only, and Search finds them", () => {
    for (const page of ["brewery", "production", "releases", "fulfillment", "ai", "team", "accounting", "pos"]) {
      expect.soft(canOpen(["sales", "warehouse", "brewer", "taproom"], `/settings/${page}`), page).toBe(false);
    }
    for (const [term, label] of [["pallet", "Fulfillment and pallets"], ["accounting", "Accounting"], ["team", "Team"]]) {
      expect.soft(searchDestinations(["admin"], term).map(i => i.label), term).toEqual([label]);
      expect.soft(searchDestinations(["sales"], term), term).toEqual([]);
    }
  });

  it("marks only the rows that need attention", () => {
    const marked = (model: typeof settingsDemo) => renderToStaticMarkup(createElement(SettingsView, { model })).match(/Needs attention/g)?.length ?? 0;
    expect(marked(settingsDemo)).toBe(0);
    expect(marked({ ...settingsDemo, accounting: connectionStatus("QuickBooks", "recovery_required") })).toBe(1);
  });

  it("gives every settings page one title and one way back", () => {
    const page = renderToStaticMarkup(SettingsPageView({ path: "/settings/releases", children: "FORM" }));
    expect(page).toMatch(/<a[^>]*href="\/settings"[^>]*>[\s\S]*?Settings<\/a>/);
    expect(page).toMatch(/<h1[^>]*>Releases<\/h1>/);
    expect(page).toContain("FORM");
  });
});

describe("Settings row states", () => {
  it("names the connected account, and flags only a connection that broke", () => {
    expect(connectionStatus("QuickBooks", "connected", "Demo Books")).toEqual({ detail: "QuickBooks · Connected · Demo Books", attention: false });
    expect(connectionStatus("Slack", "active", "Demo Team")).toEqual({ detail: "Slack · Active · Demo Team", attention: false });
    expect(connectionStatus("Square", "disconnected", "Old seller")).toEqual({ detail: "Square · Not connected", attention: false });
    expect(connectionStatus("Square", "recovery_required", "Seller")).toEqual({ detail: "Square · Reconnect required", attention: true });
    expect(connectionStatus("Slack", "needs_reauthorization")).toMatchObject({ attention: true });
  });

  it("says a state it could not read is unavailable, never Not connected", () => {
    expect(connectionStatus("Square", undefined)).toEqual({ detail: "Square · status unavailable", attention: false });
  });

  it.each(["get_qbo_connection", "get_pos_integration_health", "get_chat_integration_health"])("keeps the page when %s fails in the database", async (name) => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = { data: null, error: { message: "canceling statement due to statement timeout", code: "57014" } };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => failed };
    const ctx = { db: { from: () => query, rpc: async () => failed }, roles: ["admin"], breweryId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" } as unknown as Ctx;
    await expect(optionalPageQuery(name, {}, ctx)).resolves.toBeUndefined();
    await expect(runCommand(name, {}, ctx)).rejects.toMatchObject({ code: "db_error" });
    vi.restoreAllMocks();
  });

  it("asks for a missing TTB number and a missing portal warehouse", () => {
    expect(breweryStatus({ timezone: "America/New_York", ttb: "BR-PA-1" })).toEqual({ detail: "Eastern Time (America/New_York)", attention: false });
    expect(breweryStatus({ timezone: "America/New_York", ttb: " " })).toEqual({ detail: "Add your TTB registry number", attention: true });
    expect(fulfillmentStatus("Warehouse")).toEqual({ detail: "Portal orders ship from Warehouse", attention: false });
    expect(fulfillmentStatus(undefined)).toEqual({ detail: "Choose the warehouse portal orders ship from", attention: true });
  });
});

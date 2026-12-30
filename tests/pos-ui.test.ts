// POS presentation and an
// uncertain provider response keeps one retryable identity without claiming success.
import { existsSync, readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PosSalePage from "@/app/(app)/settings/pos/sales/[id]/page";
import MenuPage from "@/app/(app)/menu/page";
import { ConnectSquareView, PointOfSaleView, PosItemView, PosMenuView, PosSaleDetailView, PosSyncActions } from "@/components/mgr/views/pos";
import { helpTexts } from "./help-texts";
import { classifyCommandFailure } from "@/lib/commands/client";
import { isTerminalPublication, publicationNotice, readPublicationOutcome, reconcileBooleanChange, selectExactCommandAttempt, shouldStartNewCommandAttempt, syncFailureMessage, syncResultMessage, toPosMenuModel, toPosMenuSetup, toPosVariationRow } from "@/lib/mgr/pos-view";
import { navFor, shippedNav, STAFF_NAV } from "@/lib/mgr/nav";
import { integrationUnavailableReason } from "@/lib/mgr/integration-availability";
import { OUNCES_PER_BBL } from "@/lib/volume";

const readSale = vi.hoisted(() => vi.fn());
const membership = vi.hoisted(() => ({ roles: ["admin"] }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", roles: membership.roles, timeZone: "UTC" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({}) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: readSale }));

describe("POS UI truth", () => {
  it("uses explicit destinations instead of a live rendering mode", () => {
    expect(readFileSync("components/mgr/views/pos.tsx", "utf8")).not.toMatch(/\blive\b/);
    expect(readFileSync("components/mgr/views/pos-controls.tsx", "utf8")).not.toMatch(/\blive\b/);
  });
  it("freezes corrected publication input for an exact retry after an unknown result", () => {
    const corrected = selectExactCommandAttempt(null, { name: "publish_pos_item", input: {
      posLocationId: "L1", brandId: "brand-1", retryConflict: true,
    } }, true, () => "corrected-request");
    const retry = selectExactCommandAttempt(corrected, { name: "publish_pos_item", input: {
      posLocationId: "L1", brandId: "brand-1",
    } }, false, () => "must-not-run");
    expect(retry).toEqual(corrected);
    expect(retry).toMatchObject({ requestId: "corrected-request", input: { retryConflict: true } });
  });

  it("renders superseded sync as incomplete while accepting a confirmed empty catalog", () => {
    expect(syncResultMessage("Catalog", { locations: 1, variations: 0 }, "empty-ok")).toBe("Catalog sync complete · attempt empty-ok");
    expect(syncResultMessage("Catalog", { synced: false }, "incomplete")).toBeNull();
    const superseded = syncResultMessage("Catalog", { synced: false, superseded: true, errorCode: "connection_changed" }, "stale")!;
    expect(superseded).toContain("Catalog sync superseded · attempt stale");
    expect(superseded).toContain("not refreshed");
    expect(superseded).not.toContain("sync complete");
  });

  it("names uncertain publication by its exact retry identity", () => {
    expect(publicationNotice({ requestId: "request-17", status: "prepared" })).toEqual({
      label: "Outcome unknown",
      detail: "Attempt request-17 is saved. Retry this exact attempt; MGR has not confirmed publication.",
      retry: true,
      tone: "warning",
    });
    expect(publicationNotice({ requestId: "request-17", status: "succeeded" }).label).toBe("Published");
    expect(publicationNotice({ requestId: "request-17", status: "rejected" }).label).toBe("Rejected");
    expect(isTerminalPublication("succeeded")).toBe(true);
    expect(isTerminalPublication("rejected")).toBe(true);
    expect(isTerminalPublication("superseded")).toBe(true);
    expect(isTerminalPublication("prepared")).toBe(false);
  });

  it("explains that a confirmed deleted item needs a corrected attempt, not a manual repair", () => {
    const notice = publicationNotice({ requestId: "deleted-17", status: "rejected", errorCode: "provider_missing" });
    expect(notice.label).toBe("Rejected");
    expect(notice.detail).toContain("deleted-17");
    expect(notice.detail).toContain("Square item was deleted");
    expect(notice.detail).toContain("Start corrected attempt");
    expect(notice.detail).not.toContain("Fix the cause");
    expect(publicationNotice({ requestId: "invalid-18", status: "rejected", errorCode: "provider_invalid" }).detail)
      .toContain("Fix the cause");
  });

  it("consumes the durable publication command envelope instead of inventing status", () => {
    expect(readPublicationOutcome({ publication: { attemptId: "attempt-ok", status: "succeeded", errorCode: null } }))
      .toEqual({ attemptId: "attempt-ok", status: "succeeded", errorCode: null });
    expect(readPublicationOutcome({ publication: { attemptId: "attempt-bad", status: "rejected", errorCode: "version_mismatch" } }))
      .toEqual({ attemptId: "attempt-bad", status: "rejected", errorCode: "version_mismatch" });
    expect(readPublicationOutcome({ publication: { attemptId: "attempt-old", status: "superseded", errorCode: "connection_changed" } }))
      .toEqual({ attemptId: "attempt-old", status: "superseded", errorCode: "connection_changed" });
    expect(readPublicationOutcome({ published: true })).toBeNull();
  });

  it("separates definitive command refusal from uncertain transport failure", () => {
    const permission = classifyCommandFailure(Object.assign(new Error("permission denied"), { status: 403, code: "permission_denied" }));
    const conflict = classifyCommandFailure(Object.assign(new Error("conflict"), { status: 409, code: "conflict" }));
    const unknown = classifyCommandFailure(new TypeError("fetch failed"));
    expect(permission).toMatchObject({ kind: "definitive", status: 403, code: "permission_denied" });
    expect(conflict).toMatchObject({ kind: "definitive", status: 409, code: "conflict" });
    expect(unknown).toMatchObject({ kind: "unknown" });
    expect(syncFailureMessage("Sales", permission, "request-known")).toBe("Sales sync stopped · permission denied. Resolve the permission or conflict, then start a new sync.");
    expect(syncFailureMessage("Sales", unknown, "request-unknown")).toContain("attempt request-unknown. Retry the exact attempt");
    expect(shouldStartNewCommandAttempt(null, permission)).toBe(true);
    expect(shouldStartNewCommandAttempt(null, unknown)).toBe(false);
  });

  it("rolls an optimistic boolean back when persistence fails", async () => {
    const states: boolean[] = [];
    await reconcileBooleanChange(false, true, async () => false, value => states.push(value));
    expect(states).toEqual([true, false]);
    states.length = 0;
    await reconcileBooleanChange(false, true, async () => true, value => states.push(value));
    expect(states).toEqual([true]);
  });

  it("keeps an all-out-of-stock owned menu publishable and its item reachable", () => {
    const model = { locations: [{ id: "taproom", label: "Taproom" }], selectedLocationId: "taproom", locationName: "Taproom",
      binName: "Cold", channelName: "Taproom", items: [], externalItems: [],
      excluded: [{ brandId: "hazy", formatId: "pint", label: "Hazy · Pint", retail: "$7.00", source: "format", destinations: "Square", available: false, reason: "out of stock", href: "#" }] };
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model }));
    expect(menu).toContain("Publish changes");
    expect(menu).not.toMatch(/<button[^>]*disabled=""[^>]*>Publish changes/);
    // The excluded item only navigates: a row link, not an Open verb (#1026).
    expect(menu).toMatch(/<a[^>]*href="#"[^>]*>(?:(?!<\/a>)[\s\S])*Hazy · Pint/);
    expect(menu).not.toMatch(/>Open</);
    const itemView = createElement(PosItemView, { roles: ["admin"], item: { brand: "Hazy", format: "Pint", sources: "", serving: "16 oz", price: "$7.00", priceCents: 700, override: "", websitePublished: false, available: false } });
    expect(helpTexts(itemView)["Price override"]).toBe("Blank follows the format price.");
    const item = renderToStaticMarkup(itemView);
    expect(item).not.toMatch(/<button[^>]*disabled=""[^>]*>Save and publish/);
  });

  it("collapses off-register rows behind a count, so current items lead the menu (#1516)", () => {
    const off = (formatId: string) => ({ brandId: "hazy", formatId, label: `Hazy · ${formatId}`, retail: "$7.00", source: "format", destinations: "Square", available: false, reason: "out of stock", href: "#" });
    const model = { locations: [], selectedLocationId: "taproom", locationName: "Taproom", binName: "Cold", channelName: "Taproom", externalItems: [],
      items: [{ ...off("pint"), available: true, reason: undefined }], excluded: [off("half"), off("taster")] };
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model }));
    expect(menu).toMatch(/<details[^>]*>\s*<summary[^>]*>2 need attention<\/summary>[\s\S]*Hazy · half[\s\S]*Hazy · taster[\s\S]*<\/details>/);
    expect(menu.indexOf("Hazy · pint")).toBeLessThan(menu.indexOf("<details"));
    const none = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model: { ...model, excluded: [] } }));
    expect(none).not.toContain("need attention");
  });

  it("lists the packages Publish changes sends from case stock, with price, stock and a missing price", () => {
    const pack = { brandId: "hazy", skuId: "hazy-case", formatId: "four", brand: "Hazy", format: "Four Pack", qty: 12, priceCents: 1600, available: true };
    const model = toPosMenuModel({ bin: { name: "Cold" }, items: [], excluded: [],
      packaged: [pack, { ...pack, brandId: "pils", brand: "Pils", qty: 0, priceCents: null, available: false }] },
      [{ externalLocationId: "L1", name: "Taproom" }], "L1");
    expect(model.packaged).toEqual([
      { key: "hazy:four", label: "Hazy · Four Pack", detail: "$16.00 · 12 in stock", publishes: true },
      { key: "pils:four", label: "Pils · Four Pack", detail: "No price · 0 in stock", publishes: false },
    ]);
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model }));
    expect(menu).toContain("Hazy · Four Pack");
    expect(menu).toContain("$16.00 · 12 in stock");
    expect(menu).toContain("No price · 0 in stock");
    expect(menu).toMatch(/<details[^>]*>\s*<summary[^>]*>1 without a price or stock<\/summary>[\s\S]*Pils · Four Pack[\s\S]*<\/details>/);
    expect(menu.indexOf("Hazy · Four Pack")).toBeLessThan(menu.indexOf("<details"));
    // A menu with only packages still has something to publish.
    expect(menu).not.toMatch(/<button[^>]*disabled=""[^>]*>Publish changes/);
  });

  it("renders the sync action for a connected Square account", () => {
    const html = renderToStaticMarkup(createElement(PointOfSaleView, {
      model: { connected: true, merchant: "Demo", state: "connected" },
      syncAction: createElement(PosSyncActions),
    }));
    expect(html).toContain(">Sync Square</button>");
    expect(html).not.toMatch(/>Open</);
  });

  it("a live menu item and a live sale are row links to their detail (#1026)", () => {
    const model = { locations: [], selectedLocationId: "taproom", locationName: "Taproom", binName: "Cold", channelName: "Taproom", externalItems: [], excluded: [],
      items: [{ brandId: "hazy", formatId: "pint", label: "Hazy · Pint", retail: "$7.00", source: "format", destinations: "Square", available: true, href: "/menu/item/pint" }] };
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model }));
    expect(menu).toMatch(/<a[^>]*href="\/menu\/item\/pint"[^>]*>(?:(?!<\/a>)[\s\S])*Hazy · Pint/);
    expect(menu).not.toMatch(/>Open</);
    const pos = renderToStaticMarkup(createElement(PointOfSaleView, { model: { connected: true, merchant: "Demo", state: "connected" },
      sales: [{ id: "s", label: "Sale · Hazy", detail: "1 pint", amount: "$7.00", status: "mapped", href: "/settings/pos/sales/s" }] }));
    expect(pos).toMatch(/<a[^>]*href="\/settings\/pos\/sales\/s"[^>]*>(?:(?!<\/a>)[\s\S])*Sale · Hazy/);
    expect(pos).not.toMatch(/>Open</);
  });

  it("says what Point of sale does only until Square is connected (#1518)", () => {
    const intro = "Publish the taproom menu to Square";
    expect(renderToStaticMarkup(createElement(PointOfSaleView, { model: { connected: false, merchant: "", state: "Not connected" } }))).toContain(intro);
    expect(renderToStaticMarkup(createElement(PointOfSaleView, { model: { connected: true, merchant: "Demo", state: "Connected" } }))).not.toContain(intro);
  });

  it("describes Square's own QuickBooks feed as taproom sales, not a second provider (#1151)", () => {
    // The connector note and its Accounting link sit on Point of sale itself; there is no separate sheet (#1518).
    const pos = renderToStaticMarkup(createElement(PointOfSaleView, { model: { connected: false, merchant: "", state: "Not connected" }, paths: { accounting: "/settings/accounting" } }));
    expect(pos).toMatch(/Separate accounting feed[\s\S]*Square may already post taproom sales to QuickBooks\.[\s\S]*href="\/settings\/accounting"[^>]*>Open Accounting/);
    expect(pos).not.toContain("Taproom sales in QuickBooks");
    expect(pos).not.toContain("QuickBooks is not a POS provider");
    expect(existsSync("app/(app)/settings/pos/connector/page.tsx")).toBe(false);
    const connect = renderToStaticMarkup(createElement(ConnectSquareView, { configured: false }));
    expect(connect).toContain("Square isn’t available for your brewery yet. Ask MGR support to turn it on.");
    expect(connect).not.toContain("server connection values");
  });

  it("keeps POS route sheet controls in a vertical layout", () => {
    expect(readFileSync("components/mgr/views/pos-controls.tsx", "utf8"))
      .toContain('<div className="flex flex-col gap-2">{children}</div>');
  });

  it("turns a selling Square variation into a Menu row that knows its current choice", () => {
    const row = { externalItemId: "i", externalVariationId: "v", itemName: "Guest cider", variationName: "Pint" };
    expect(toPosVariationRow({ ...row, disposition: "queued", skuId: null, formatId: null }))
      .toEqual({ externalItemId: "i", externalVariationId: "v", label: "Guest cider · Pint", disposition: "queued", target: "" });
    expect(toPosVariationRow({ ...row, disposition: "mapped", skuId: null, formatId: "f1" }))
      .toMatchObject({ disposition: "mapped", target: "format:f1" });
    expect(toPosVariationRow({ ...row, disposition: "mapped", skuId: "s1", formatId: null }))
      .toMatchObject({ target: "sku:s1" });
    expect(toPosVariationRow({ ...row, itemName: null, variationName: null, disposition: "ignored", skuId: null, formatId: null }))
      .toMatchObject({ label: "v", target: "ignore" });
  });

  it("asks about queued Square items and lets a mapped or ignored one change, beside the one filled Publish verb", () => {
    const base = { locations: [], selectedLocationId: "taproom", locationName: "Taproom", binName: "Cold", channelName: "Taproom", items: [], excluded: [] };
    const quiet = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model: { ...base, externalItems: [] } }));
    expect(quiet).not.toContain("Also in Square");
    const queued = { externalItemId: "i", externalVariationId: "v", label: "Guest cider · pint", disposition: "queued" as const, target: "" };
    const ignored = { externalItemId: "m", externalVariationId: "s", label: "Shirt · Large", disposition: "ignored" as const, target: "ignore" };
    const sellingView = createElement(PosMenuView, { roles: ["admin"], model: { ...base, externalItems: [queued, ignored] },
      targets: [{ value: "format:pint", label: "Pour · House · pint" }] });
    expect(helpTexts(sellingView)["Also in Square"]).toBe("Sold in Square, but not from MGR’s menu. Map each to a SKU or pour so its sales count toward variance, or ignore it.");
    const selling = renderToStaticMarkup(sellingView);
    expect(selling).toMatch(/Also in Square[\s\S]*Guest cider · pint[\s\S]*Mapped or ignored[\s\S]*Shirt · Large/);
    // Only the row being saved shows its progress.
    const saving = renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"], model: { ...base, externalItems: [queued, ignored] }, busy: true, savingKey: "m:s" }));
    expect(saving.match(/Saving…/g)).toHaveLength(1);
    expect(navFor(shippedNav(STAFF_NAV), ["warehouse"]).find(item => item.label === "More")?.children?.map(child => child.label)).not.toContain("POS mapping");
  });


});

describe("Menu role separation", () => {
  const item = { brand: "Hazy", format: "Pint", sources: "Keg", serving: "16 oz", price: "$7.00", priceCents: 850, override: "8.50", websitePublished: false, available: true };
  const model = { locations: [], selectedLocationId: "L1", locationName: "Taproom", binId: "cold", binName: "Cold", channelId: "retail", channelName: "Retail", items: [], excluded: [], externalItems: [] };

  it("loads the pricing-only menu without operational queries", async () => {
    membership.roles = ["pricing_manager"];
    readSale.mockReset().mockImplementation(async (name: string) => {
      if (name === "list_pos_locations") return [{ externalLocationId: "L1", mgrLocationId: "taproom", name: "Taproom" }];
      if (name === "get_pos_menu") return { bin: { id: "cold", name: "Cold" }, channel: { id: "retail", name: "Retail" }, items: [], excluded: [] };
      throw new Error(`Unexpected query ${name}`);
    });
    try {
      const page = await MenuPage({ searchParams: Promise.resolve({}) });
      expect(page.props.roles).toEqual(["pricing_manager"]);
      expect(readSale.mock.calls.map(call => call[0])).toEqual(["list_pos_locations", "get_pos_menu"]);
    } finally {
      membership.roles = ["admin"];
      readSale.mockReset();
    }
  });

  it("shows Pricing Manager override and reset controls without operational actions", () => {
    const html = renderToStaticMarkup(createElement(PosItemView, { roles: ["pricing_manager"], item }));
    expect(html).toContain('id="pos-price-override"');
    expect(html).toContain(">Reset to format price</button>");
    expect(html).toContain(">Save override</button>");
    expect(html).not.toContain("Save and publish");
    expect(html).not.toContain("Publish on website");
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles: ["pricing_manager"], model }));
    expect(menu).not.toContain("Publish changes");
    expect(menu).not.toContain("Save menu settings");
    expect(menu).not.toContain('id="pos-menu-bin"');
  });

  it("keeps Warehouse availability controls without price or channel editing", () => {
    const html = renderToStaticMarkup(createElement(PosItemView, { roles: ["warehouse"], item, onWebsite: async () => true }));
    expect(html).toContain("Publish on website");
    expect(html).not.toContain('id="pos-price-override"');
    expect(html).not.toContain("Reset to format price");
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles: ["warehouse"], model }));
    expect(menu).toContain('id="pos-menu-bin"');
    expect(menu).toContain("Publish changes");
    expect(menu).not.toContain('id="pos-menu-channel"');
    expect(menu).toContain("Retail");
  });

  it("combines Warehouse operations and Pricing Manager price/channel controls", () => {
    const roles = ["warehouse", "pricing_manager"];
    const html = renderToStaticMarkup(createElement(PosItemView, { roles, item, onWebsite: async () => true }));
    expect(html).toContain('id="pos-price-override"');
    expect(html).toContain("Save and publish");
    expect(html).toContain("Publish on website");
    const menu = renderToStaticMarkup(createElement(PosMenuView, { roles, model: { ...model, binId: undefined, binName: undefined, channelId: undefined, channelName: undefined } }));
    expect(menu).toContain('id="pos-menu-channel"');
    expect(menu).toContain("Configure menu");
  });
});

describe("Menu with no mapped Square location (#997)", () => {
  const unmapped = (setup: Parameters<typeof toPosMenuSetup>[0]) => renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"],
    model: { locations: [], selectedLocationId: "", locationName: "Square location", items: [], excluded: [], externalItems: [], setup: toPosMenuSetup(setup) },
  }));

  it.each([true, false])("offers no setup action when Square is not turned on (admin: %s, #1397)", (admin) => {
    const input = { admin, connected: false, configured: false, observed: 0 };
    expect(toPosMenuSetup(input)).toEqual({ title: integrationUnavailableReason.square });
    const html = unmapped(input);
    expect(html).toContain(integrationUnavailableReason.square);
    expect(html).not.toContain('href="/settings/pos"');
    expect(html).not.toContain("Set up Square");
    expect(html).not.toContain("Ask an admin");
  });

  it.each([0, 2])("preserves connected setup guidance with %i observed locations even when configuration is unavailable (#1397)", (observed) => {
    expect(toPosMenuSetup({ admin: true, connected: true, configured: false, observed }))
      .toEqual(toPosMenuSetup({ admin: true, connected: true, configured: true, observed }));
  });

  it.each([0, 2])("sends an admin to connect Square when it is not connected, even with %i leftover locations (#1039)", (observed) => {
    const html = unmapped({ admin: true, connected: false, configured: true, observed });
    expect(html).toContain("Square isn’t connected");
    expect(html).toMatch(/href="\/settings\/pos"[^>]*>Set up Square/);
    expect(html).not.toContain("No Square location mapped");
    expect(html).not.toContain("Also in Square");
    expect(html).not.toContain("One catalog");
    expect(html).not.toContain("No mapped Square location is available.");
  });

  it("titles an admin's disconnected Square as not connected, the same title Warehouse gets (#1087 review)", () => {
    expect(toPosMenuSetup({ admin: true, connected: false, configured: true, observed: 2 })).toEqual({
      title: "Square isn’t connected", action: { label: "Set up Square", href: "/settings/pos" },
    });
    expect(toPosMenuSetup({ admin: false, connected: false, configured: true, observed: 2 }).title).toBe("Square isn’t connected");
  });

  it("draws the setup action inside the empty state, under its message (#1020 review)", () => {
    const html = unmapped({ admin: true, connected: false, configured: true, observed: 0 });
    expect(html).toMatch(/data-slot="empty-content"[^>]*>(?:(?!<\/div>)[\s\S])*Set up Square/);
  });

  it("tells an admin that a connected Square has synced no locations yet, not that some were found (#1082 review)", () => {
    const html = unmapped({ admin: true, connected: true, configured: true, observed: 0 });
    expect(html).toContain("No Square locations yet");
    expect(html).not.toContain("No Square location mapped");
    expect(html).toMatch(/href="\/settings\/pos"[^>]*>Set up Square/);
  });

  it("sends an admin to map a location when Square is connected and its locations synced", () => {
    const html = unmapped({ admin: true, connected: true, configured: true, observed: 2 });
    expect(html).not.toContain("Connect Square");
    expect(html).toContain("No Square location mapped");
    expect(html).toMatch(/href="\/settings\/pos\/locations"[^>]*>Map Square locations/);
  });

  it("tells a non-admin that Square is disconnected, with no settings link (#1083)", () => {
    const html = unmapped({ admin: false, connected: false, configured: true, observed: 2 });
    expect(html).toContain("Square isn’t connected");
    expect(html).not.toContain("/settings/pos");
    expect(html).not.toContain("Set up Square");
  });

  it("tells a non-admin that a connected Square has unmapped locations (#1083)", () => {
    const html = unmapped({ admin: false, connected: true, configured: true, observed: 2 });
    expect(html).toContain("No Square location mapped");
    expect(html).not.toContain("/settings/pos");
    expect(html).not.toContain("Map Square locations");
  });

  it("tells a non-admin that a connected Square has synced no location yet (#1083)", () => {
    const html = unmapped({ admin: false, connected: true, configured: true, observed: 0 });
    expect(html).toContain("No Square locations yet");
    expect(html).not.toContain("/settings/pos");
  });

  it("reads the connection through get_square_connected for every role (#1083)", () => {
    const page = readFileSync("app/(app)/menu/page.tsx", "utf8");
    expect(page).toContain('runCommand("get_square_connected"');
    expect(page).not.toContain("get_pos_integration_health");
  });

  it("does not offer a settings destination when the caller supplies none", () => {
    const html = unmapped({ admin: true, connected: false, configured: false, observed: 0 });
    expect(html).not.toContain("/settings/pos");
  });
});

describe("Square sale page", () => {
  const queued = {
    id: "sale-1", factKind: "sale", externalOrderId: "O1", externalLineId: "line-1", itemName: "Hazy IPA", variationName: "Pint",
    factStatus: "accepted", mappingLabel: null as string | null, mappingStatus: "queued", grossCents: 700, locationName: "Taproom",
    soldAt: "2026-12-20T18:00:00Z", quantity: "1", servingOunces: null as number | null, expectedBbl: null as number | null,
    sourceOrderId: null as string | null, sourceLineId: null as string | null, sourceVersion: "1" as string | null, current: true,
  };
  const mapped = { ...queued, mappingLabel: "Pour · Pint", mappingStatus: "mapped" };
  /** The page's text, with "|" where the markup was. */
  async function saleText(sale: typeof queued, revisions = [sale]) {
    readSale.mockResolvedValue({ sale, revisions });
    const html = renderToStaticMarkup(await PosSalePage({ params: Promise.resolve({ id: sale.id }) }));
    return html.replace(/(<[^>]*>)+/g, "|");
  }

  it("says what Expected consumption means for a sale and a return", () => {
    const sale = { id: "a", label: "", detail: "", amount: "", status: "mapped" as const, location: "", soldAt: "", quantity: "", expected: "", source: "" };
    expect(helpTexts(createElement(PosSaleDetailView, { title: "Sale", sale, revisions: [] }))["Expected consumption"]).toBe("What this sale or return should have used.");
  });

  it("names the Square item, so staff know which one to map", async () => {
    expect(await saleText(queued)).toContain("|Item|Hazy IPA · Pint|");
  });

  it("rounds expected barrels to four decimals", async () => {
    expect(await saleText({ ...mapped, expectedBbl: 16 / OUNCES_PER_BBL, servingOunces: 16 })).toContain("|Expected consumption|0.004 bbl · 16 oz|");
  });

  it("shows a 12 oz package as 12 oz, though its stored barrels are rounded", async () => {
    // formats.bbl_per_unit keeps 8 decimals, and the sale multiplies it back into ounces.
    const servingOunces = 0.00302419 * OUNCES_PER_BBL;
    expect(await saleText({ ...mapped, expectedBbl: 0.00302419, servingOunces })).toContain("|Expected consumption|0.003 bbl · 12 oz|");
  });

  it("says expected consumption waits for mapping only when mapping can supply it", async () => {
    expect(await saleText(queued)).toContain("|Expected consumption|Not available until mapped|");
    for (const status of ["unsupported", "removed"]) {
      expect(await saleText({ ...queued, factStatus: status, mappingStatus: status })).toContain("|Expected consumption|None · this fact is not counted|");
    }
  });

  it("names the item and line on every source revision of the order", async () => {
    const pils = { ...queued, id: "sale-2", externalLineId: "line-2", itemName: "Pils", variationName: "Half pint" };
    const text = await saleText(queued, [queued, pils]);
    const revisions = text.slice(text.indexOf("Source revisions"));
    expect(revisions).toContain("|Revision 1 · sale · Hazy IPA · Pint|accepted · 1 · queued · line line-1|");
    expect(revisions).toContain("|Revision 1 · sale · Pils · Half pint|accepted · 1 · queued · line line-2|");
  });

  it("shows no revision number for an order Square gave no version", async () => {
    const text = await saleText({ ...queued, sourceVersion: null });
    expect(text).toContain("|Source identity|order O1 · line line-1|");
    expect(text).toContain("|Revision · sale · Hazy IPA · Pint|");
  });

  it("identifies a return by its own line and names the line it returns", async () => {
    const returned = { ...queued, factKind: "return", externalOrderId: "EX", externalLineId: "r1", sourceOrderId: "O1", sourceLineId: "same" };
    const text = await saleText(returned);
    expect(text).toContain("|Source identity|order EX · line r1 · revision 1 · returns order O1 line same|");
    expect(text).toContain("· line r1|");
  });

  it("keys revisions by record, so two lines of one item stay separate rows", () => {
    const row = { label: "Revision 1 · sale · Hazy IPA · Pint", detail: "accepted", current: true };
    const page = PosSaleDetailView({
      title: "Sale", revisions: [{ ...row, id: "a" }, { ...row, id: "b" }],
      sale: { id: "a", label: "", detail: "", amount: "", status: "queued", location: "", soldAt: "", quantity: "", expected: "", source: "" },
    }) as ReactElement<{ children: unknown[] }>;
    const rows = page.props.children.find(Array.isArray) as ReactElement[];
    expect(rows.map(element => element.key)).toEqual(["a", "b"]);
  });
});

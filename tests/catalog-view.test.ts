import { labelOrderName, nameWithAlias } from "../lib/mgr/labels";
// tests/catalog-view.test.ts — Catalog family adapters plus HTML.
// Views own no sample data.
import { readFileSync } from "node:fs";
import { cappedDb } from "./capped-db";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { E } from "../components/mgr/e";
import { helpTexts } from "./help-texts";
import { BrandView } from "../components/mgr/views/brand";
import { CatalogView } from "../components/mgr/views/catalog";
import { FormatView } from "../components/mgr/views/format";
import { FormatsView } from "../components/mgr/views/formats";
import { ListControls } from "../components/mgr/list-controls";
import { PackageBomView } from "../components/mgr/views/package-bom";
import { SkuListView } from "../components/mgr/views/sku-list";
import { SkuView } from "../components/mgr/views/sku";
import {
  brandHazy,
  catalogBrands,
  formatCan,
  formatsInventory,
  packageBomCase,
  skuHazyHalf,
  skuListHazy,
} from "./fixtures/catalog";
import { SKU_HAZY, SKU_PILS, SKU_STOUT } from "./fixtures/demo";
import { toBrandViewProps, UNPRICED } from "../lib/mgr/brand-view";
import { toCatalogScopes, toCatalogViewProps, UNCATEGORIZED } from "../lib/mgr/catalog-view";
import "../lib/commands/all";
import { runCommand, type Ctx } from "../lib/commands/registry";
import { toFormatViewProps } from "../lib/mgr/format-view";
import { toFormatsViewProps } from "../lib/mgr/formats-view";
import { toPackageBomViewProps } from "../lib/mgr/package-bom-view";
import { toSkuListViewProps } from "../lib/mgr/sku-list-view";
import { barcodeOf } from "../lib/mgr/price-groups-view";
import { toSkuViewProps, skuUpdateCommand, skuCreateCommand } from "../lib/mgr/sku-view";
import { formatVolume } from "../lib/volume";

// A live brand name is a SheetLink, which reads the current address.
vi.mock("next/navigation", () => ({ usePathname: () => "/catalog", useSearchParams: () => new URLSearchParams("q=ip"), useRouter: () => ({ replace: vi.fn() }) }));

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const brandOf = (sku: { name: string }) => sku.name.split(" · ")[0];

describe("Catalog view", () => {
  it("maps list_brands onto separate style, ABV and SKU count fields", () => {
    const model = toCatalogViewProps(catalogBrands);
    expect(model.brands.map(({ name, style, abv, skus }) => [name, style, abv, skus])).toEqual([
      [brandOf(SKU_HAZY), "IPA", "6.8%", "3"],
      [brandOf(SKU_PILS), "Lager", "4.9%", "2"],
      [brandOf(SKU_STOUT), "Stout", "7.2%", "1"],
    ]);
    // The name is the link to that brand's page; Catalog draws no Edit brand button.
    expect(model.brands[0]?.href).toBe(`/catalog/brands/${model.brands[0]!.key}`);
    // Price groups names only the groups: no channel count (#965).
    expect(model.priceGroups).toBe("8 groups");
    expect(model.backHref).toBeUndefined();
  });

  it("shows a price group only when every active package is priced on some channel", () => {
    const { brand, priceGroups, sells } = brandHazy;
    const [first, ...rest] = brand.skus;
    const row = { ...brand, colas: [] };
    const prices = sells!.prices.filter(p => p.format_id !== first!.format_id);
    const brands = [row, { ...row, id: "inactive", skus: [{ ...first!, active: false }, ...rest] },
      { ...row, id: "no-group", price_group_id: null }];
    const grid = [...prices, { ...sells!.prices[0]!, price_group_id: "other", format_id: first!.format_id }];
    const model = toCatalogViewProps({ brands, priceGroups, prices: grid });
    expect(model.brands.map(b => b.priceGroup)).toEqual([null, "3", null]);
    expect(toCatalogViewProps({ brands, priceGroups, prices: sells!.prices }).brands[0]?.priceGroup).toBe("3");
    const warehouse = htmlOf(createElement(CatalogView, { model: toCatalogViewProps({ brands, priceGroups }) }));
    expect(warehouse).not.toMatch(/>Price group<|>Unpriced</);
  });

  it("says Not set for a missing style or ABV, and keeps a real zero ABV and zero SKUs", () => {
    const model = toCatalogViewProps({ priceGroups: [], brands: [
      { id: "unset", name: "Unset", abv: null, styles: null, skus: [], colas: [] },
      { id: "blank", name: "Blank", abv: "", styles: null, skus: [], colas: [] },
      { id: "zero", name: "Zero", abv: "0.00", styles: { name: "Non-alcoholic" }, skus: [], colas: [] },
    ] });
    expect(model.brands.map(({ style, abv, skus }) => [style, abv, skus])).toEqual([
      ["Not set", "Not set", "0"],
      ["Not set", "Not set", "0"],
      ["Non-alcoholic", "0%", "0"],
    ]);
  });

  // #965: only recorded COLA approvals (list_brands already left formulas out) decide the cell.
  it("says None on file, Approved, or On file, and links TTB's page for the newest approved COLA", () => {
    const brand = { abv: null, styles: null, skus: [] };
    const model = toCatalogViewProps({ priceGroups: [], brands: [
      { ...brand, id: "none", name: "None", colas: [] },
      { ...brand, id: "one", name: "One", colas: [{ ttb_id: "00123456789012", approved_on: "2026-10-02" }] },
      { ...brand, id: "undated", name: "Undated", colas: [{ ttb_id: "26001001000123", approved_on: null }] },
      { ...brand, id: "two", name: "Two", colas: [{ ttb_id: "26001001000124", approved_on: null }, { ttb_id: "26001001000125", approved_on: "2026-01-15" }, { ttb_id: "25001001000126", approved_on: "2025-03-01" }] },
    ] });
    const ttb = (id: string) => `https://ttbonline.gov/colasonline/viewColaDetails.do?action=publicFormDisplay&ttbid=${id}`;
    expect(model.brands.map(({ cola, colaHref, colaNote }) => [cola, colaHref, colaNote])).toEqual([
      ["None on file", undefined, undefined],
      ["Approved", ttb("00123456789012"), "approved Oct 2, 2026"],
      // Without an approval date the cell does not claim approval.
      ["On file", ttb("26001001000123"), "approval date unknown"],
      ["Approved", ttb("26001001000125"), "approved Jan 15, 2026"],
    ]);
  });

  it("keeps the Catalog intro behind an ⓘ beside the title, not in a box of its own", () => {
    const html = htmlOf(createElement(CatalogView, { model: toCatalogViewProps({ priceGroups: [], brands: [] }) }));
    expect(html).toMatch(/aria-label="About this page"/);
    expect(html).not.toMatch(/role="note"[^>]*>[^]*?Catalog holds your brands/);
  });

  it("puts a brand's alias beside its name on the phone card", () => {
    const model = toCatalogViewProps({ priceGroups: [], brands: [{ id: "llama", name: "Llama", alias: "Animal #25", abv: null, styles: null, skus: [], colas: [] }] });
    const card = htmlOf(createElement(CatalogView, { model })).split('role="listitem"')[1];
    expect(card).toMatch(/flex flex-wrap items-baseline[^]*Llama[^]*Animal #25/);
  });

  it("reserves no image space on a brand without a label, so its name starts at the left edge", () => {
    const model = toCatalogViewProps({ priceGroups: [], brands: [{ id: "bare", name: "Animal #38", abv: null, styles: null, skus: [], colas: [] }] });
    const html = htmlOf(createElement(CatalogView, { model }));
    expect(html).toContain("Animal #38");
    expect(html).not.toContain("h-12 w-16");
  });

  it("links an on-file COLA out to TTB, and offers Find COLA on a row with none", () => {
    const ttbPage = (id: string) => `https://ttbonline.gov/colasonline/viewColaDetails.do?action=publicFormDisplay&ttbid=${id}`;
    const brand = { abv: null, styles: null, skus: [] };
    const model = toCatalogViewProps({ priceGroups: [], brands: [
      { ...brand, id: "none", name: "None", colas: [] },
      { ...brand, id: "one", name: "One", colas: [{ ttb_id: "00123456789012", approved_on: "2026-10-02" }] },
    ] });
    const inventory = htmlOf(createElement(CatalogView, { model }));
    // Approved is a quiet check that opens TTB's record; the date is its label, not more text in the row.
    const approved = inventory.match(/<a [^>]*aria-label="COLA approved Oct 2, 2026; open on TTB"[^>]*>/)![0];
    expect(approved).toMatch(/href="https:\/\/ttbonline\.gov[^"]*ttbid=00123456789012"/);
    expect(approved).toContain('target="_blank"');
    expect(approved).toContain('title="Approved Oct 2, 2026"');
    // A bare check in the success color, not a filled disc.
    expect(approved).toContain("text-success-foreground");
    expect(approved).not.toMatch(/rounded-full|bg-success/);
    expect(inventory).not.toContain('data-slot="badge"');
    expect(inventory).not.toContain(">Approved<");
    expect(inventory).not.toContain("TTB ID 00123456789012");
    // A row with none shows only the action; the words are kept for a role that has no action.
    expect(inventory.match(/>Find COLA</g)).toHaveLength(2); // the table cell and the phone card
    expect(inventory).not.toContain("None on file");
    // Live: the page supplies each row's working action, or null for a role that cannot record one.
    const live = htmlOf(createElement(CatalogView, { model, findCola: { none: createElement("button", { key: "find" }, "Find it") } }));
    expect(live).toContain(">Find it<");
    expect(live).not.toContain(">Find COLA<");
    // A saved label opens larger from its thumbnail when the page supplies the full image.
    const labelled = toCatalogViewProps({ priceGroups: [], brands: [
      { ...brand, id: "img", name: "Img", colas: [{ ttb_id: "00123456789012", approved_on: "2026-10-02", image_url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=a.jpg&filetype=l" }] },
    ] });
    expect(labelled.brands[0]!.image).toMatchObject({ ttbId: "00123456789012", note: "approved Oct 2, 2026", href: ttbPage("00123456789012") });
    expect(htmlOf(createElement(CatalogView, { model: labelled }))).not.toContain('data-slot="hover-card-trigger"');
    expect(htmlOf(createElement(CatalogView, { model: labelled, previews: { img: createElement("img", { key: "p", alt: "full label" }) } }))).toContain('data-slot="hover-card-trigger"');
    const denied = htmlOf(createElement(CatalogView, { model, findCola: null }));
    expect(denied).not.toContain(">Find COLA<");
    expect(denied).toContain("None on file");
  });

  it("keeps a brand's staff-only alias apart from its name (brand-alias.md)", () => {
    // Pickers and the brand page title still join the two.
    expect(nameWithAlias({ name: "Copper Kite", alias: "Field Notes #14" })).toBe("Copper Kite · Field Notes #14");
    expect(nameWithAlias({ name: "Kestrel", alias: null })).toBe("Kestrel");
    expect(nameWithAlias({ name: "Kestrel" })).toBe("Kestrel");
    // A label order prints the alias first, the name in brackets.
    expect(labelOrderName({ name: "Bird #2", alias: "Marsh Wren #2" })).toBe("Marsh Wren #2 (Bird #2)");
    expect(labelOrderName({ name: "Harbor IV", alias: null })).toBe("Harbor IV");
    expect(labelOrderName({ name: "Harbor IV" })).toBe("Harbor IV");
    const [first, second, third] = catalogBrands.brands;
    const model = toCatalogViewProps({ ...catalogBrands, brands: [{ ...first!, alias: "Field Notes #14" }, { ...second!, alias: null }, { ...third!, alias: "" }] });
    expect(model.brands.map(({ name, alias }) => [name, alias])).toEqual([
      [first!.name, "Field Notes #14"],
      [second!.name, undefined],
      [third!.name, undefined],
    ]);
  });

  it("draws brands as whole-linked table rows with the alias under Brand", () => {
    const [first, ...rest] = catalogBrands.brands;
    const model = toCatalogViewProps({ ...catalogBrands, prices: [], brands: [{ ...first!, alias: "Field Notes #14" }, ...rest] });
    const html = htmlOf(createElement(CatalogView, { model, links: { brands: true, priceGroups: true, waterProfiles: true } }));
    expect([...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]*>/g, ""))).toEqual(["Brand", "Style", "ABV", "SKUs", "Price group", "COLA"]);
    // One link per brand in the desktop table, then one in the phone list; each
    // opens the brand in a sheet over the list, keeping the list's search. The
    // positioned link covers the record without adding another focus target.
    const links = [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)]
      .map((m) => [m[1].match(/href="([^"]+)"/)?.[1], m[2]])
      .filter(([href]) => href?.includes("brand="));
    expect(links).toEqual([...model.brands, ...model.brands].map((b) => [`/catalog?q=ip&amp;brand=${b.key}`, b.name]));
    expect(html.match(/Field Notes #14/g)).toHaveLength(2);
    // The phone list labels every fact under its header and draws no box per record.
    const records = html.split(/data-slot="item"(?=[\s>])/).slice(1).filter((chunk) => /^[^>]*role="listitem"/.test(chunk));
    expect(records).toHaveLength(model.brands.length);
    for (const record of records) {
      expect([...record.matchAll(/<dt\b[^>]*>(.*?)<\/dt>/g)].map((m) => m[1])).toEqual(["Style", "ABV", "SKUs", "Price group", "COLA"]);
    }
  });

  it("the brand page carries and draws the alias field", () => {
    const model = toBrandViewProps({ ...brandHazy, brand: { ...brandHazy.brand, alias: "Field Notes #14" } });
    expect(model.alias).toBe("Field Notes #14");
    expect(toBrandViewProps(brandHazy).alias).toBe("");
    const html = renderToStaticMarkup(createElement(BrandView, { model }));
    expect(html).toContain("Alias");
    expect(html).toContain("Field Notes #14");
    // What the alias is for stays one tap away while typing (#1131).
    expect(html).not.toContain('placeholder="Staff only"');
    expect(html).toContain('aria-label="About Alias"');
  });

  // #965: inventory and live draw the same Water profiles row, with no invented count.
  it("draws Water profiles as Manage water profiles, linked only live (#1205)", () => {
    const model = toCatalogViewProps(catalogBrands);
    const inert = htmlOf(createElement(CatalogView, { model }));
    expect(inert).toMatch(/Water profiles/);
    expect(inert).toMatch(/Manage water profiles/);
    expect(inert).not.toMatch(/source and target/i);
    expect(inert).not.toMatch(/href="\/catalog\/water-profiles"/);
    expect(htmlOf(createElement(CatalogView, { model, links: { brands: true, priceGroups: true, waterProfiles: true } }))).toMatch(/href="\/catalog\/water-profiles"/);
  });

  // #965: Sort and Category are labeled ScopePick selects; each option is the
  // link that changes only that setting, so search and the other one stay.
  it("builds Sort and Category scopes whose options link with one setting changed", () => {
    const href = (patch: { sort?: string; category?: string }) => JSON.stringify(patch);
    const [sort, category] = toCatalogScopes({ sort: "abv", category: "Core", categories: ["Core", "Seasonal"], href });
    expect(sort).toEqual({ label: "Sort", value: "abv", options: [
      { value: "name", label: "Name", href: '{"sort":"name"}' },
      { value: "abv", label: "ABV", href: '{"sort":"abv"}' },
      { value: "newest", label: "Newest", href: '{"sort":"newest"}' },
    ] });
    expect(category).toEqual({ label: "Category", value: "Core", options: [
      { value: "", label: "All categories", href: '{"category":"","uncategorized":""}' },
      { value: UNCATEGORIZED, label: "Uncategorized", href: '{"category":"","uncategorized":"1"}' },
      { value: "Core", label: "Core", href: '{"category":"Core","uncategorized":""}' },
      { value: "Seasonal", label: "Seasonal", href: '{"category":"Seasonal","uncategorized":""}' },
    ] });
  });

  it("selects Uncategorized when the list shows brands with no category", () => {
    const [, category] = toCatalogScopes({ sort: "name", category: "", uncategorized: true, categories: ["Core"] });
    expect(category?.value).toBe(UNCATEGORIZED);
    // Category names are trimmed, so none can equal the pick's own value.
    expect(UNCATEGORIZED.trim()).not.toBe(UNCATEGORIZED);
  });

  it("keeps brands beyond the first response available for editing", async () => {
    const brands = Array.from({ length: 1001 }, (_, n) => ({
      id: String(n), name: `Beer ${String(n).padStart(4, "0")}`, brewery_id: "b", price_group_id: null, "colas.kind": "cola",
    }));
    const ctx: Ctx = { db: cappedDb({ brands }), userId: "u", breweryId: "b", roles: ["admin"] };
    const result = await runCommand("list_brands", {}, ctx);
    expect(result).toContainEqual(expect.objectContaining({ id: "1000", name: "Beer 1000", pours: [] }));
  });

  it("list_brands asks for brands with no category, ahead of one category", async () => {
    const calls: [string, unknown[]][] = [];
    const chain: unknown = new Proxy({}, {
      get: (_target, key) => key === "then"
        ? (resolve: (value: unknown) => void) => resolve({ data: [], error: null, count: 0 })
        : (...args: unknown[]) => { calls.push([String(key), args]); return chain; },
    });
    const ctx = { db: chain, userId: "u", breweryId: "b", roles: ["admin"] } as unknown as Ctx;
    await runCommand("list_brands", { category: "Core", uncategorized: true }, ctx);
    expect(calls).toContainEqual(["is", ["category", null]]);
    expect(calls).not.toContainEqual(["eq", ["category", "Core"]]);
    calls.length = 0;
    await runCommand("list_brands", { category: "Core" }, ctx);
    expect(calls).toContainEqual(["eq", ["category", "Core"]]);
  });

  it("hides Category with no categories, and shows All categories for an unknown one", () => {
    expect(toCatalogScopes({ sort: "name", category: "", categories: [] }).map((s) => s.label)).toEqual(["Sort"]);
    const [, category] = toCatalogScopes({ sort: "name", category: "Gone", categories: ["Core"] });
    expect(category?.value).toBe("");
  });

  it("draws search, then labeled Sort and Category selects, not tab rows", () => {
    const html = htmlOf(createElement(ListControls, {
      search: { label: "Search brands or aliases", value: "", keep: {} },
      scopes: toCatalogScopes({ sort: "name", category: "", categories: ["Core"] }),
    }));
    expect(html).toMatch(/role="search"/);
    expect(html).not.toMatch(/role="tablist"/);
    expect([...html.matchAll(/<label\b[^>]*>(.*?)<\/label>/g)].map((m) => m[1])).toEqual(["Sort", "Category"]);
    expect(html).toMatch(/>Name</);
    expect(html).toMatch(/>All categories</);
  });

  // docs/plans/list-filters.md: an empty search is not an empty catalog.
  it("says no brands match, not no brands yet, when a filter is on", () => {
    const model = toCatalogViewProps({ ...catalogBrands, brands: [], filtered: true });
    expect(model.empty).toEqual({ title: "No brands match" });
    expect(toCatalogViewProps({ ...catalogBrands, brands: [] }).empty?.title).toBe("No brands yet");
  });

  it("guides first setup without empty-list filters and keeps New brand primary", () => {
    const model = toCatalogViewProps({ brands: [], priceGroups: [] });
    const html = htmlOf(createElement(CatalogView, {
      model,
      controls: createElement("form", { role: "search" }),
      createAction: E.btn("New brand", "p", "/catalog/brands/new"),
      links: { brands: true, priceGroups: true, waterProfiles: true },
    }));
    expect(html).not.toContain('role="search"');
    expect(html.match(/href="\/catalog\/brands\/new"/g)).toHaveLength(1);
    expect(html).toMatch(/data-slot="empty-content"[\s\S]*data-variant="default"[^>]*href="\/catalog\/brands\/new"/);
    expect(html).toContain('href="/pricing?from=catalog"');
  });

  it("#1516 anchors Formats so the brand page's Manage formats lands on it, not the top of Catalog", () => {
    const model = toCatalogViewProps({ brands: [], priceGroups: [] });
    const html = htmlOf(createElement(CatalogView, { model, formats: toFormatsViewProps({ formats: [] }) }));
    expect(html).toMatch(/id="formats"[^>]*>[\s\S]*?Formats<\/h2>/);
    expect(readFileSync("app/(app)/catalog/brands/[id]/brand-page.tsx", "utf8")).toContain('E.btn("Manage formats", "g", "/catalog#formats")');
  });

  it("keeps filters available to recover from a search with no matches", () => {
    const model = toCatalogViewProps({ brands: [], priceGroups: [], filtered: true });
    const html = htmlOf(createElement(CatalogView, {
      model,
      controls: createElement("form", { role: "search" }),
    }));
    expect(html).toContain('role="search"');
    expect(html).toContain("No brands match");
  });

  it("does not offer a brand mutation to a read-only viewer during first setup", () => {
    const html = htmlOf(createElement(CatalogView, {
      model: toCatalogViewProps({ brands: [], priceGroups: [] }),
      createAction: null,
      links: { brands: false, priceGroups: false, waterProfiles: false },
    }));
    expect(html).not.toContain("New brand");
    expect(html).not.toContain('href="/pricing');
  });

  it("draws the controls slot above the brand rows", () => {
    const html = htmlOf(createElement(CatalogView, { model: toCatalogViewProps(catalogBrands), controls: createElement("form", { role: "search" }) }));
    expect(html.indexOf('role="search"')).toBeGreaterThan(-1);
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf(brandOf(SKU_HAZY)));
  });

  it("renders New brand, Hazy IPA, Price groups, and Water profiles", () => {
    const html = htmlOf(createElement(CatalogView, { model: toCatalogViewProps(catalogBrands) }));
    expect(html).toMatch(/>New brand</);
    expect(html).toContain(brandOf(SKU_HAZY));
    for (const fact of [">IPA<", ">6.8%<", ">3<"]) expect(html).toContain(fact);
    expect(html).toMatch(/Price groups/);
    expect(html).toMatch(/8 groups/);
    expect(html).not.toMatch(/channel/);
    expect(html).toMatch(/Water profiles/);
    expect(html).not.toMatch(/→/);
  });

  // #1062: each row links on its own gate, so a role may open Price groups without the brands.
  it("createAction and per-link gates slot for live Catalog", () => {
    const html = htmlOf(createElement(CatalogView, {
      model: toCatalogViewProps(catalogBrands),
      createAction: "NEW BRAND",
      links: { brands: false, priceGroups: true, waterProfiles: false },
    }));
    expect(html).toMatch(/NEW BRAND/);
    expect(html).not.toMatch(/>New brand</);
    expect(html).toMatch(/href="\/pricing\?from=catalog"/);
    expect(html).not.toMatch(/href="\/catalog\/(brands|water-profiles)/);
    expect(html).toContain(brandOf(SKU_HAZY));
  });

  // #1062: live, a row the viewer cannot open is plain, not the inventory's dead tap.
  it("draws a live row without its link as plain text, with no tap or Open", () => {
    const html = htmlOf(createElement(CatalogView, {
      model: toCatalogViewProps(catalogBrands),
      createAction: null,
      findCola: null,
      links: { brands: false, priceGroups: false, waterProfiles: false },
    }));
    expect(html).toContain(brandOf(SKU_HAZY));
    expect(html).toMatch(/Price groups/);
    expect(html).not.toMatch(/Water profiles/);
    expect(html).not.toMatch(/\sdata-tap[\s>=]/);
    expect(html).not.toContain('aria-label="Open"');
    // Sort headers stay buttons; the brand name is no longer one.
    expect(html).not.toMatch(new RegExp(`<button\\b[^>]*>${brandOf(SKU_HAZY)}<`));
  });

  it("draws one entry per brand without separate pour rows", () => {
    const model = toCatalogViewProps(catalogBrands);
    const html = htmlOf(createElement(CatalogView, {
      model,
      links: { brands: true, priceGroups: false, waterProfiles: false },
    }));
    // The shared view still owns the rows: the slot cannot replace them.
    expect(html).toContain(brandOf(SKU_HAZY));
    expect(html).toContain(brandOf(SKU_PILS));
    expect(html).toContain(">3<");
    expect(html).not.toMatch(/New pour|never a SKU/);
    expect(html).toMatch(/href="\/catalog\?q=ip&amp;brand=/);
  });

  it("still blanks an empty catalog", () => {
    const html = htmlOf(createElement(CatalogView, {
      model: toCatalogViewProps({ brands: [], priceGroups: catalogBrands.priceGroups }),
    }));
    expect(html).toMatch(/No brands yet/);
    expect(html).not.toMatch(/POUR SLOT/);
  });


  it("the format create verb reads New format in sentence case (#1026)", () => {
    expect(htmlOf(createElement(CatalogView, { model: toCatalogViewProps(catalogBrands), formats: toFormatsViewProps(formatsInventory) }))).toMatch(/>New format</);
    expect(readFileSync("app/(app)/catalog/format-form.tsx", "utf8")).not.toMatch(/New Format/);
  });


});

describe("Brand view", () => {
  it("uses brewery categories without supplying hardcoded choices", () => {
    expect(toBrandViewProps({ ...brandHazy, categories: ["Taproom only"] }).categoryOptions).toEqual(["Taproom only"]);
    expect(toBrandViewProps({ ...brandHazy, categories: undefined }).categoryOptions).toEqual([]);
  });
  it("maps list_brands onto style, ABV, category, price group, and Sells as", () => {
    const model = toBrandViewProps(brandHazy);
    expect(model.name).toBe(brandOf(SKU_HAZY));
    expect(model.style).toBe(brandOf(SKU_HAZY));
    expect(model.abv).toBe("6.8");
    expect(model.category).toBe("Core");
    expect(model.priceGroup).toBe(brandHazy.brand.price_group_id);
    expect(model.priceGroupOptions[0]).toEqual({ value: UNPRICED, label: "No price group" });
    expect(model.suggestion).toMatchObject({ kind: "group", title: "Suggested group 2" });
    expect(model.description).toBe("Juicy, soft, Citra-forward");
    expect(model.hops).toBe("Citra, Mosaic");
    expect(model.sells.packages.map((p) => [p.name, p.on])).toEqual([["Case", true], ["Half", true], ["Quarter", false], ["Sixtel", true]]);
    expect(model.sells.contents.map((c) => c.label)).toEqual(["Four Pack · 6 per Case"]);
    expect(model.sells.pours.map((p) => [p.name, p.size, p.prices])).toEqual([["Glass", "16 oz", "Taproom $8.00"]]);
    expect(model.styleOptions).toContain("Add “Cold IPA”");
    expect(model.compliance.map((row) => row.title)).toEqual(["COLA TTB ID 25318001000034", "OH registration"]);
    expect(model.compliance[0]).toMatchObject({ detail: "approved Jan 15, 2026 · serial 260135", verb: "Edit" });
    expect(model.compliance[1]).toMatchObject({ detail: "OH-88214 · expires Dec 31, 2026", verb: "Edit" });
  });

  it("keeps each saved approved COLA image with its own approval, never formulas or undated records", () => {
    const approval = brandHazy.compliance!.approvals[0];
    const model = toBrandViewProps({ ...brandHazy, compliance: { registrations: [], approvals: [
      { ...approval, id: "first", ttb_id: "00123456789012", approved_on: "2025-01-02", image_url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=First.jpg&filetype=l" },
      { ...approval, id: "second", ttb_id: "00123456789013", approved_on: "2026-01-02", image_url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=Second.jpg&filetype=l" },
      { ...approval, id: "undated", approved_on: null, image_url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=Undated.jpg&filetype=l" },
      { ...approval, id: "formula", kind: "formula", image_url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=Formula.jpg&filetype=l" },
      { ...approval, id: "without-image", image_url: null },
    ] } });
    expect(model.compliance.map(row => [row.key, row.image])).toEqual([
      ["first", { ttbId: "00123456789012", url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=First.jpg&filetype=l" }],
      ["second", { ttbId: "00123456789013", url: "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=Second.jpg&filetype=l" }],
      ["undated", undefined], ["formula", undefined], ["without-image", undefined],
    ]);
  });

  it("has no suggestion without a recipe, and Unpriced when on no group", () => {
    const model = toBrandViewProps({ ...brandHazy, cost: undefined, brand: { ...brandHazy.brand, price_group_id: null } });
    expect(model.suggestion).toBeNull();
    expect(model.priceGroup).toBe(UNPRICED);
  });

  it("puts the missing COLA row first even when registrations exist", () => {
    const model = toBrandViewProps({ ...brandHazy, compliance: { approvals: [], registrations: brandHazy.compliance!.registrations } });
    expect(model.compliance.map((row) => row.key)).toEqual(["cola-missing", "oh"]);
  });

  it("reports no COLA on file without claiming an application is pending", () => {
    const model = toBrandViewProps({ ...brandHazy, compliance: { approvals: [], registrations: [] } });
    expect(model.compliance).toEqual([{ key: "cola-missing", title: "COLA", detail: "None on file" }]);
  });

  it("renders the field row without a React key warning (E.cols owns the keys)", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    htmlOf(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    const errors = error.mock.calls.flat().join(" ");
    error.mockRestore();

    expect(errors).not.toContain('unique "key" prop');
  });

  it("renders Save brand, Sell sheet, and Sells as", () => {
    const html = htmlOf(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    expect(html).toMatch(/>Save brand</);
    expect(html).toMatch(/Sell sheet/);
    expect(html).toMatch(/>Sells as</);
    expect(html).not.toMatch(/SKU list/);
    expect(html.match(/role="switch"/g)).toHaveLength(4);
    expect(html).toContain('aria-label="Sells as Half"');
    expect(html).toMatch(/Four Pack · 6 per Case/);
    expect(html).toMatch(/>Glass</);
    // Pours sit in the Sells as list, tagged instead of switched; no section of their own.
    expect(html).not.toMatch(/>Pours</);
    expect(html).toMatch(/>Glass<[\s\S]*?>Pour<[\s\S]*>Compliance</);
    expect(html).toMatch(/>Edit pours</);
    expect(html.match(/>Edit SKU</g)).toHaveLength(3);
    expect(html).toMatch(/3 active packages/);
    expect(html).toMatch(/Compliance/);
    expect(html).toMatch(/COLA TTB ID 25318001000034/);
    expect(html).toMatch(/OH registration/);
    expect(html).toMatch(/Suggested group 2/);
    expect(html).toMatch(/>Use</);
    expect(html).toMatch(/>Add approval</);
    expect(html).toMatch(/>Add registration</);
    expect(html).not.toMatch(/Not on file/);
    expect(html).toContain(brandOf(SKU_HAZY));
    expect(html).not.toMatch(/→/);
  });

  it("footer null hides Save brand; linkRows links Edit pours", () => {
    const html = htmlOf(createElement(BrandView, {
      model: toBrandViewProps(brandHazy),
      footer: null,
      linkRows: true,
    }));
    expect(html).not.toMatch(/>Save brand</);
    expect(html).toContain(`href="/pricing?group=${brandHazy.brand.price_group_id}"`);
  });

  it("live Sells as: switches follow the model, details come from the slot, and sellsDisabled locks them", () => {
    const model = toBrandViewProps(brandHazy);
    const html = htmlOf(createElement(BrandView, {
      model,
      onSellsAs: () => {},
      sellsDetails: (row) => `DETAILS ${row.name}`,
      sellsDisabled: true,
    }));
    expect(html.match(/aria-checked="true"/g)).toHaveLength(3);
    expect(html.match(/role="switch"[^>]*disabled=""|disabled=""[^>]*role="switch"/g)).toHaveLength(4);
    // A format with no SKU yet has nothing to open.
    expect(html).toContain("DETAILS Half");
    expect(html).not.toContain("DETAILS Quarter");
    expect(html).not.toMatch(/>Edit SKU</);
  });

  it("titles the page with the saved name and alias, not the typed field", () => {
    const model = toBrandViewProps({ ...brandHazy, brand: { ...brandHazy.brand, alias: "Field Notes #14" }, saved: { ...brandHazy.brand, alias: "Field Notes #14" } });
    expect(model.title).toBe("Hazy IPA · Field Notes #14");
    expect(toBrandViewProps({ ...brandHazy, brand: { ...brandHazy.brand, name: "" }, saved: brandHazy.brand }).title).toBe("Hazy IPA");
    expect(toBrandViewProps({ ...brandHazy, brand: { ...brandHazy.brand, id: "" } }).title).toBe("New brand");
  });

  it("badges COLA state, price group, category, and active SKU count in the header", () => {
    expect(toBrandViewProps(brandHazy).badges).toEqual([
      { key: "group", label: "3", tone: "" },
      { key: "category", label: "Core", tone: "" },
      { key: "skus", label: "3 active packages · 1 pour", tone: "" },
    ]);
    const bare = toBrandViewProps({ ...brandHazy, compliance: { approvals: [], registrations: [] }, brand: { ...brandHazy.brand, price_group_id: null, category: null, skus: [], pours: [] } });
    expect(bare.badges).toEqual([
      { key: "cola", label: "COLA · None on file", tone: "", href: "#compliance" },
      { key: "group", label: "Unpriced", tone: "w" },
    ]);
  });

  it("links only switched-on price gaps, and clears the warning with the last missing price", () => {
    const sells = brandHazy.sells!;
    const [first] = brandHazy.brand.skus;
    const missing = { ...sells, prices: sells.prices.filter(p => p.format_id !== first!.format_id) };
    const model = toBrandViewProps({ ...brandHazy, sells: missing });
    expect(model.badges).toContainEqual({ key: "unpriced", label: "1 of 3 packages unpriced", tone: "w", href: "#sells-as" });
    const links = (linkRows: boolean) => htmlOf(createElement(BrandView, { model, linkRows, pricingHref: "/pricing" })).match(/href="\/pricing"[^>]*>Unpriced</g) ?? [];
    expect(links(true)).toHaveLength(1);
    expect(links(false)).toHaveLength(0);
    const paused = toBrandViewProps({ ...brandHazy, sells: missing, brand: { ...brandHazy.brand,
      skus: brandHazy.brand.skus.map(s => ({ ...s, active: s.id !== first!.id })),
    } });
    expect(paused.badges.map(b => b.key)).not.toContain("unpriced");
    expect(toBrandViewProps(brandHazy).badges.map(b => b.key)).not.toContain("unpriced");
  });

  it("badges the saved price group and category, not the typed ones", () => {
    const typed = { ...brandHazy.brand, price_group_id: null, category: "Seasonal" };
    expect(toBrandViewProps({ ...brandHazy, brand: typed, saved: brandHazy.brand }).badges.map((b) => b.label)).toEqual(["3", "Core", "3 active packages · 1 pour"]);
  });

  it("a new brand is not yet saved: no badges, no SKUs or compliance", () => {
    const model = toBrandViewProps({ ...brandHazy, brand: { ...brandHazy.brand, id: "" } });
    expect(model.isNew).toBe(true);
    expect(model.badges).toEqual([]);
    const html = htmlOf(createElement(BrandView, { model }));
    expect(html).toMatch(/Save the brand to add SKUs and compliance/);
    expect(html).not.toMatch(/>Sells as<|>Compliance</);
  });

  it("lays the form beside Sells as and Compliance, with Save brand pinned under both", () => {
    const html = htmlOf(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    const sells = html.indexOf('aria-label="Sells as and compliance"');
    const form = html.slice(html.indexOf('aria-label="Brand details"'), sells);
    expect(form).not.toMatch(/>Sells as</);
    expect(html).toMatch(/id="compliance"/);
    // Style, ABV, Category and Price group share one row; no heading splits them.
    const facts = form.slice(form.indexOf(">Style<"), form.indexOf(">Price group<"));
    expect(facts).toMatch(/ABV %/);
    expect(facts).toMatch(/>Category</);
    expect(facts).not.toMatch(/<h2/);
    expect(form).not.toMatch(/>Selling</);
    // Save stays in view under both columns; that a brand cannot be deleted is behind the title's ⓘ (record-lifecycle-view).
    expect(form).not.toMatch(/>Save brand</);
    const footer = html.indexOf("data-brand-footer");
    expect(footer).toBeGreaterThan(sells);
    expect(html.slice(footer)).toMatch(/>Save brand</);
    expect(html).not.toMatch(/cannot be deleted/);
  });

  it("keeps guidance quiet: no alert boxes on a saved brand", () => {
    const html = htmlOf(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    expect(html).not.toContain('data-slot="alert"');
    expect(helpTexts(createElement(BrandView, { model: toBrandViewProps(brandHazy) }))).toMatchObject({
      "Sells as": "Switching on a packaged format creates this brand’s SKU for it. A format alone is not a SKU. On the portal means buyers on a sale channel with a price see it there, even with none in stock. To take it off, switch off Orderable from stock in Edit SKU and withdraw any open release.",
      pours: "Pours are servings from the tap, not SKUs. Every brand on this price group shares them.",
    });
  });

  it("draws each Sells as format on one line, and Description as a multi-line box", () => {
    const html = htmlOf(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    const half = html.slice(html.indexOf(">Half"), html.indexOf('aria-label="Sells as Half"'));
    expect(half).not.toContain('data-slot="item-description"');
    expect(html).toMatch(/<textarea[^>]*aria-label="Description"/);
  });

  it("tucks the COLA label behind a thumbnail that opens", () => {
    const html = htmlOf(createElement(BrandView, { model: toBrandViewProps(brandHazy), images: { cola: createElement("img", { alt: "label" }) } }));
    expect(html).toMatch(/<details[^>]*><summary[^>]*><img alt="label"/);
  });

});

describe("SKU view", () => {
  it("maps list_skus / list_formats onto format, active, and UPC", () => {
    const model = toSkuViewProps(skuHazyHalf);
    expect(model.format).toBe("½ bbl keg");
    expect(model.formatOptions).toEqual(["½ bbl keg", "⅙ bbl keg", "case · 24×16 oz"]);
    expect(model.active).toBe(true);
    expect(model.upc).toBe("00810123450127");
    expect(model.volumeInfo).toMatch(/from the format/);
  });

  it("reads a saved fractional batch share as a percentage, with blank meaning unset", () => {
    expect(toSkuViewProps({ ...skuHazyHalf, sku: { ...skuHazyHalf.sku!, batch_share: 0.375 } }).batchSharePercent).toBe("37.5");
    expect(toSkuViewProps({ ...skuHazyHalf, sku: { ...skuHazyHalf.sku!, batch_share: null } }).batchSharePercent).toBe("");
    expect(toSkuViewProps({ formats: skuHazyHalf.formats }).batchSharePercent).toBeUndefined();
  });

  it("converts edit percentages to update_sku fractions and blank to null without changing create_sku", () => {
    const fields = { skuId: "sku", active: true, upc: "", batchSharePercent: "37.5" };
    expect(skuUpdateCommand(fields)).toEqual({ name: "update_sku", input: { skuId: "sku", active: true, upc: "", batchShare: 0.375 }, reason: null });
    expect(skuUpdateCommand({ ...fields, batchSharePercent: "" }).input.batchShare).toBeNull();
    for (const batchSharePercent of ["0", "-1", "100.1", "invalid"]) {
      expect(skuUpdateCommand({ ...fields, batchSharePercent }).reason).toBe("Still needed: a batch package share from 0.01% to 100%.");
    }
    expect(skuUpdateCommand({ ...fields, upc: "abc", batchSharePercent: "101" }).reason).toBe("Still needed: a UPC of 8, 12, 13 or 14 digits and a batch package share from 0.01% to 100%.");
    // batch_share keeps four decimals, so 0.01% is the smallest share it stores.
    expect(skuUpdateCommand({ ...fields, batchSharePercent: "0.01" })).toMatchObject({ input: { batchShare: 0.0001 }, reason: null });
    expect(skuUpdateCommand({ ...fields, batchSharePercent: "100" }).reason).toBeNull();
    expect(skuCreateCommand({ brandId: "brand", formatId: "format", name: "", upc: "" }).input).not.toHaveProperty("batchShare");
  });

  it("owns the optional numeric share control only for existing packaged SKUs", () => {
    const saved = htmlOf(createElement(SkuView, { model: toSkuViewProps(skuHazyHalf) }));
    expect(saved).toContain('aria-label="Batch package share (%)"');
    expect(saved).toContain('max="100"');
    // The field error states the range, so the ⓘ does not repeat it (#1518).
    expect(helpTexts(createElement(SkuView, { model: toSkuViewProps(skuHazyHalf) }))["Batch package share (%)"]).not.toContain("more than 0%");
    const creation = htmlOf(createElement(SkuView, { model: toSkuViewProps({ formats: skuHazyHalf.formats }) }));
    expect(creation).not.toContain('aria-label="Batch package share (%)"');
    expect(creation).not.toContain("Edit the SKU after creation");
  });

  // Edit SKU help is an ⓘ beside its field, not a standing note (#1518).
  it("explains share, format and keg pool behind an ⓘ; only a pool change's effect on orders stays on the page", () => {
    const model = toSkuViewProps(skuHazyHalf);
    // Edit SKU, as the sheet draws it: the format is fixed.
    const edit = createElement(SkuView, { model, locked: true });
    expect(helpTexts(edit)).toMatchObject({
      Format: model.volumeInfo,
      "Batch package share (%)": "All of a brand's SKU shares together may not exceed 100%. Clear it to stop projecting packaging materials for this SKU.",
      "Keg pool": "Wholesale orders charge this pool's deposit per keg; None charges no deposit.",
    });
    const keg = htmlOf(edit);
    expect(keg).not.toContain('role="note"');
    expect(keg.match(/data-slot="field-description"[^>]*>[^<]*/g)).toEqual([expect.stringContaining("Orders not yet shipped use the new pool")]);
    const caseSku = htmlOf(createElement(SkuView, { model: { ...toSkuViewProps(skuHazyHalf), showKegPool: false } }));
    expect(caseSku).not.toContain("Keg pool");
  });

  it("renders Save SKU, Active, and the UPC", () => {
    const html = htmlOf(createElement(SkuView, { model: toSkuViewProps(skuHazyHalf) }));
    expect(html).toMatch(/>Save SKU</);
    expect(html).toMatch(/Active/);
    expect(html).toContain("00810123450127");
    expect(html).toContain("UPC · optional");
    expect(html).toMatch(/aria-label="Format"/);
    expect(html).not.toMatch(/→/);
  });

  it("controls make the fields controlled and slots add the live Name", () => {
    const html = htmlOf(createElement(SkuView, {
      model: toSkuViewProps(skuHazyHalf),
      controls: { format: () => {}, active: () => {}, upc: () => {} },
      activeRow: null,
      fields: "NAME FIELD",
      footer: "LIVE FOOTER",
    }));
    expect(html).toMatch(/NAME FIELD/);
    expect(html).toMatch(/LIVE FOOTER/);
    expect(html).not.toMatch(/>Save SKU</);
    expect(html).not.toMatch(/available to price and sell/);
    expect(html).toContain("00810123450127");
  });

  it("a locked SKU shows its format as a fact, not a picker", () => {
    const html = htmlOf(createElement(SkuView, { model: toSkuViewProps(skuHazyHalf), locked: true }));
    expect(html).not.toMatch(/aria-label="Format"/);
    expect(html).toMatch(/½ bbl keg/);
  });

  it("the live SKU form mounts the shared controlled SkuView", () => {
    const form = readFileSync("app/(app)/catalog/sku-form.tsx", "utf8");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/sku"/);
    expect(form.match(/<SkuView\b/g)).toHaveLength(1);
    expect(form).toMatch(/controls=\{\{/);
    // Active and UPC are the view's; this file draws no inputs of its own.
    expect(form).not.toMatch(/<Select\b|<Input\b/);
    expect(form).not.toMatch(/aria-label="UPC/);
  });

});

describe("SKU list view", () => {
  it("shows derived package volume and preserves unknown totals", () => {
    const base = skuListHazy.skus[0];
    const model = toSkuListViewProps({ ...skuListHazy, pours: [], skus: [
      { ...base, formats: { name: "Case", bbl_per_unit: null, effective_bbl_per_unit: 384 / 3968 } },
      { ...base, formats: { name: "Unfinished", bbl_per_unit: "0.5", effective_bbl_per_unit: null } },
    ] });
    expect(model.rows.map(row => row.detail)).toEqual(["3 gal · active", "— · active"]);
  });
  it("maps list_skus through formatVolume of ½ / ⅙ / case", () => {
    const model = toSkuListViewProps(skuListHazy);
    expect(model.title).toBe(`${brandOf(SKU_HAZY)} · SKUs`);
    expect(model.rows.map((r) => [r.title, r.detail])).toEqual([
      ["½ bbl keg", `${formatVolume("0.50000000")} · active · No keg pool, no deposit`],
      ["⅙ bbl keg", `${formatVolume("0.16666667")} · active · No keg pool, no deposit`],
      ["case · 24×16 oz", `${formatVolume("0.09677419")} · active`],
      ["Pint", "16 oz · pour · drawn from keg"],
    ]);
  });

  it("shows each SKU's barcode: its own as an override, else its price group's code for the format", () => {
    const [half, sixth, cased] = skuListHazy.skus;
    const barcodes = [
      { price_group_id: "g1", format_id: cased.format_id, upc: "850051366040" },
      { price_group_id: "g1", format_id: half.format_id, upc: "860009737631" },
      // Another group's code for the same format never reaches this brand's rows.
      { price_group_id: "g2", format_id: sixth.format_id, upc: "860009737600" },
    ];
    const model = toSkuListViewProps({ ...skuListHazy, brand: { ...skuListHazy.brand, price_group_id: "g1" }, pours: [],
      skus: [{ ...half, upc: "012345678905" }, sixth, cased], barcodes });
    expect(model.rows.map((r) => r.detail.split(" · ").filter((p) => p.startsWith("UPC")))).toEqual([
      ["UPC 012345678905 (SKU override)"], [], ["UPC 850051366040"],
    ]);
    expect(barcodeOf(barcodes, "g2", sixth.format_id)).toBe("860009737600");
    expect(barcodeOf(barcodes, "g1", sixth.format_id)).toBeUndefined();
    expect(barcodeOf(barcodes, null, cased.format_id)).toBeUndefined();
  });

  it("an empty brand points at Sells as on the Brand page", () => {
    const model = toSkuListViewProps({ ...skuListHazy, skus: [], pours: [], backHref: "/catalog/brands/b#sells-as" });
    expect(model.empty).toEqual({ title: "No SKUs yet" });
    expect(htmlOf(createElement(SkuListView, { model }))).toMatch(/data-slot="empty-content"[\s\S]*href="\/catalog\/brands\/b#sells-as"[^>]*>Sells as</);
  });


  it("shows the packages and pours without edit controls for readers", () => {
    const html = htmlOf(createElement(SkuListView, { model: toSkuListViewProps(skuListHazy) }));
    expect(html).not.toMatch(/>Add SKU<|>Edit</);
    expect(html).toContain("Pint");
    expect(html).toMatch(/½ bbl keg/);
    expect(html).toMatch(/⅙ bbl keg/);
    expect(html).toMatch(/case · 24×16 oz/);
    expect(html).toContain(formatVolume("0.50000000"));
    expect(html).not.toMatch(/→/);
  });

  it("keeps an empty read-only list out of the brand editor", () => {
    const model = toSkuListViewProps({ ...skuListHazy, skus: [], pours: [] });
    const html = htmlOf(createElement(SkuListView, { model }));
    expect(html).toContain("No SKUs yet");
    expect(html).toContain('href="/beer"');
    expect(html).not.toMatch(/Sells as|Add SKU/);
  });

  it("renders the supplied edit sheet for each row", () => {
    const html = htmlOf(createElement(SkuListView, {
      model: toSkuListViewProps(skuListHazy),
      rowAction: () => "EDIT SHEET",
    }));
    expect(html).toMatch(/EDIT SHEET/);
    expect(html).not.toMatch(/>Edit</);
    expect(html).toMatch(/½ bbl keg/);
  });

  it("the live SKU list page mounts the shared SkuListView", () => {
    const page = readFileSync("app/(app)/catalog/brands/[id]/skus/page.tsx", "utf8");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/sku-list"/);
    expect(page).toMatch(/<SkuListView\b/);
    // Packages are switched on under Sells as; this page only edits them.
    expect(page).not.toMatch(/<SkuForm\b/);
    expect(page).toMatch(/<SkuEditForm\b/);
  });

});

describe("Formats view", () => {
  it("shows stored can and bottle cases in gallons while sorting on the actual barrel volume", () => {
    const formats = ["can", "bottle"].map(package_type => ({ id: package_type, name: package_type,
      basis: "packaged" as const, package_type, bbl_per_unit: "0.05806452" }));
    const { rows } = toFormatsViewProps({ formats });
    expect(rows.map(r => [r.cells[1], r.sort[1]])).toEqual([["1.8 gal", 0.05806452], ["1.8 gal", 0.05806452]]);
  });
  it("shows the resolved volume and contents without treating a composed format as atomic", () => {
    const formats = [
      { id: "can", name: "16 oz can", basis: "packaged" as const, package_type: "can", bbl_per_unit: 16 / 3968 },
      { id: "four", name: "Four Pack", basis: "packaged" as const, package_type: "can", bbl_per_unit: null, effective_bbl_per_unit: 64 / 3968, components: [{ parent_format_id: "four", child_format_id: "can", qty: 4 }] },
      { id: "unfinished", name: "Unfinished", basis: "packaged" as const, package_type: "can", bbl_per_unit: null, effective_bbl_per_unit: null },
    ];
    const model = toFormatsViewProps({ formats });
    // All packaged, so there is no Basis column.
    expect(model.rows[1].cells.slice(1)).toEqual([formatVolume(64 / 3968), "4 × can"]);
    expect(model.rows[2].cells[1]).toBe("—");
    expect(formats[1].bbl_per_unit).toBeNull();
  });
  it("maps list_formats plus components onto Basis / Volume / Contains", () => {
    const model = toFormatsViewProps(formatsInventory);
    expect(model.headers).toEqual(["Format", "Basis", "Volume", "Contains"]);
    expect(model.rows.map((r) => r.cells)).toEqual([
      ["16 oz can", "packaged", formatVolume("0.00403226"), "—"],
      ["four-pack", "packaged", formatVolume("0.01612903"), "4 × can"],
      ["case · 24×16oz", "packaged", formatVolume("0.09677419"), "6 × four-pack"],
      ["½ bbl keg", "packaged", formatVolume("0.50000000"), "—"],
      ["Hazy IPA · Pint", "poured", "16 oz", "Hazy IPA"],
    ]);
  });

  it("leaves Basis out when every format has the same one, as Catalog's packaged list does", () => {
    const model = toFormatsViewProps({ ...formatsInventory, formats: formatsInventory.formats.filter((format) => format.basis === "packaged") });
    expect(model.headers).toEqual(["Format", "Volume", "Contains"]);
    expect(model.rows[1].cells).toEqual(["four-pack", formatVolume("0.01612903"), "4 × can"]);
    expect(model.rows[1].sort).toEqual(["four-pack", 0.01612903]);
  });

  it("sorts Volume by barrels across oz, gal and bbl, and a missing figure as empty", () => {
    const model = toFormatsViewProps(formatsInventory);
    expect(model.rows.map((r) => r.sort[2])).toEqual([0.00403226, 0.01612903, 0.09677419, 0.5, 16 / 3968]);
    const unfinished = toFormatsViewProps({ formats: [{ id: "u", name: "Unfinished", basis: "packaged", package_type: "can", bbl_per_unit: null }] });
    expect(unfinished.rows[0].sort[1]).toBeNull();
  });

  it("renders Add format and the five format names", () => {
    const html = htmlOf(createElement(FormatsView, { model: toFormatsViewProps(formatsInventory) }));
    expect(html).toMatch(/>Add format</);
    expect(html).toMatch(/16 oz can/);
    expect(html).toMatch(/four-pack/);
    expect(html).toMatch(/½ bbl keg/);
    expect(html).toMatch(/Pint/);
    expect(html).toContain(formatVolume("0.50000000"));
    expect(html).not.toMatch(/→|Open format/);
  });

});

describe("Format view", () => {
  it("maps a 16 oz can onto packaged chips, can, and 16 oz", () => {
    const model = toFormatViewProps(formatCan);
    expect(model.name).toBe("16 oz can");
    expect(model.basis).toBe("packaged");
    expect(model.packageType).toBe("can");
    expect(model.volumeValue).toBe("16");
    expect(model.volumeUnits[model.volumeUnitIndex]).toBe("oz");
    expect(model.bom.map((l) => [l.material, l.qty, l.onBreak])).toEqual([
      ["Can body", "1", "consumed"],
      ["Can end", "1", "consumed"],
    ]);
  });

  it("keeps basic fields prominent and materials in an optional section", () => {
    const html = htmlOf(createElement(FormatView, { model: toFormatViewProps(formatCan) }));
    expect(html).toMatch(/>Save format</);
    expect(html).toMatch(/Packaging materials · optional/);
    expect(html).toMatch(/Container/);
    expect(html).not.toMatch(/Basis|New SKU, then Pour,/);
    expect(html).toMatch(/Can body/);
    expect(html).not.toMatch(/→/);
  });

  it("does not link New format, itself a sheet on Catalog, to a page that adds a smaller package", () => {
    const html = htmlOf(createElement(FormatView, { model: { ...toFormatViewProps(formatCan), composed: true }, canCompose: true }));
    expect(html).toContain("No eligible smaller packages exist yet. Create a package format, then return here.");
    expect(html).not.toContain("<a ");
  });

  it("offers Pallet fit only to Admin, with what it means", () => {
    expect(htmlOf(createElement(FormatView, { model: toFormatViewProps(formatCan) }))).not.toMatch(/Pallet fit/);
    const html = htmlOf(createElement(FormatView, { model: toFormatViewProps(formatCan), canSetPalletFit: true }));
    expect(html).toMatch(/Pallet fit/);
    expect(helpTexts(createElement(FormatView, { model: toFormatViewProps(formatCan), canSetPalletFit: true }))["Pallet fit"]).toBe("How many of this package fill one layer or pallet the way you load. Advisory only.");
    const keg = toFormatViewProps({ format: { id: "half", name: "Half keg", basis: "packaged", package_type: "keg", keg_size: "half_bbl", bbl_per_unit: "0.5" } });
    expect(helpTexts(createElement(FormatView, { model: keg, canSetPalletFit: true }))).toMatchObject({
      "Fit when mixed": "How many fill a layer shared with another keg size, such as 6 half kegs beside sixtels. Blank uses the pallet fit.",
      "Packaging weight (lb)": `What the empty package adds: a keg shell, or the cans and cardboard. The beer in it weighs about ${keg.beerLb} lb.`,
      "Height (in)": "How tall one keg stands, or one case sits in a layer. Blank counts no height.",
    });
  });

  it("shows Save format on the format form", () => {
    expect(htmlOf(createElement(FormatView, { model: toFormatViewProps(formatCan) }))).toMatch(/>Save format</);
  });

  it("FormatView and CatalogCategoriesControl keep no fixture state", () => {
    for (const file of ["components/mgr/views/format.tsx", "components/mgr/views/catalog-categories.tsx"]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/setLocal|localError|localComponents/);
    }
  });

  it("the live format form mounts the shared controlled FormatView", () => {
    const form = readFileSync("app/(app)/catalog/format-form.tsx", "utf8");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/format"/);
    expect(form).toMatch(/<FormatView\b/);
    expect(form).toMatch(/controls=\{controls\}/);
    expect(form).not.toMatch(/<Label\b|<Input\b|<Select\b/);
  });
});

describe("Package BOM view", () => {
  it("maps replace_format_bom lines onto quantity rows", () => {
    const model = toPackageBomViewProps(packageBomCase);
    expect(model.rows.map((r) => [r.title, r.detail])).toEqual([
      ["16 oz can", "quantity 24 · consumed"],
      ["Can end", "quantity 24 · consumed"],
      ["Case tray", "quantity 1 · return to stock"],
    ]);
  });

  it("renders Replace BOM and the three materials", () => {
    const html = htmlOf(createElement(PackageBomView, { model: toPackageBomViewProps(packageBomCase) }));
    expect(html).toMatch(/>Replace BOM</);
    expect(html).toMatch(/16 oz can/);
    expect(html).toMatch(/Can end/);
    expect(html).toMatch(/Case tray/);
    expect(html).not.toMatch(/→/);
  });

  // The Format page's header already names the format, and the row linked nowhere (#1517).
  it("draws no Format row naming the page's own format", () => {
    const html = htmlOf(createElement(PackageBomView, { model: toPackageBomViewProps(packageBomCase) }));
    expect(html).not.toMatch(/>Format</);
    expect(html).not.toContain("case · 24×16 oz");
  });

  it("footer null hides Replace BOM", () => {
    const html = htmlOf(createElement(PackageBomView, {
      model: toPackageBomViewProps(packageBomCase),
      footer: null,
    }));
    expect(html).not.toMatch(/>Replace BOM</);
    expect(html).toMatch(/Case tray/);
  });

  it("draws no row verb unless the caller passes one", () => {
    const model = toPackageBomViewProps(packageBomCase);
    expect(htmlOf(createElement(PackageBomView, { model }))).not.toMatch(/data-row-action/);
    expect(htmlOf(createElement(PackageBomView, { model, rowAction: E.act("Edit") }))).toMatch(/data-row-action[^>]*>Edit</);
    expect(readFileSync("app/(app)/catalog/formats/[id]/page.tsx", "utf8")).not.toMatch(/rowAction=/);
  });


  it("the live format page mounts the shared PackageBomView", () => {
    const page = readFileSync("app/(app)/catalog/formats/[id]/page.tsx", "utf8");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/package-bom"/);
    expect(page).toMatch(/<PackageBomView\b/);
    expect(page).toContain("Smaller packages inside this one, such as six four-packs in a case. Change them in Edit format.");
  });
});

describe('format editing clarity', () => {
  it('shows saved keg volume in barrels and leaves out case-only fields', () => {
    const model = toFormatViewProps({format:{id:'half',name:'Half keg',basis:'packaged',package_type:'keg',keg_size:'half_bbl',bbl_per_unit:'0.50000000'}});
    expect(model.volumeValue).toBe('0.5');
    expect(model.volumeUnits[model.volumeUnitIndex]).toBe('bbl');
    const html = htmlOf(createElement(FormatView,{model}));
    expect(html).toContain('Half keg');
    expect(html).not.toContain('Containers per case');
    expect(html).toContain('½ bbl');
    expect(html).not.toContain('aria-label="Volume"');
    expect(html).not.toContain('aria-label="Custom keg volume"');
  });
  it('does not offer direct volume editing on a format built from contents', () => {
    const model = toFormatViewProps({format:{id:'case',name:'Case',basis:'packaged',package_type:'can',bbl_per_unit:null,composed:true}});
    const html = htmlOf(createElement(FormatView,{model}));
    expect(html).toContain('Calculated from package contents');
    expect(html).not.toContain('aria-label="Volume"');
  });
  it('offers smaller packages and quantities before a composed format is saved', () => {
    const model = toFormatViewProps({format:{id:'new',name:'Case',basis:'packaged',package_type:'can',bbl_per_unit:null,composed:true}});
    const html = htmlOf(createElement(FormatView, { model, componentOptions: [{ id: 'can', name: '16 oz can' }] }));
    expect(html).toContain('Choose package');
    const selected = htmlOf(createElement(FormatView, { model, componentOptions: [{ id: 'can', name: '16 oz can' }], componentRows: [{ id: 'can', qty: '24' }] }));
    expect(selected).toContain('16 oz can');
    expect(html).toContain('Quantity 1');
    expect(html).not.toContain('Save this format, then add its contents');
  });
});

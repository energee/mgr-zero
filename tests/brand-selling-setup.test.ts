import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandView } from "@/components/mgr/views/brand";
import { toBrandViewProps } from "@/lib/mgr/brand-view";
import { toCatalogViewProps } from "@/lib/mgr/catalog-view";
import { brandHazy } from "./fixtures/catalog";

const emptyBrand = { ...brandHazy.brand, price_group_id: null, skus: [], pours: [] };

function brandHtml(formats = brandHazy.sells!.formats) {
  return renderToStaticMarkup(createElement(BrandView, {
    model: toBrandViewProps({ ...brandHazy, brand: emptyBrand, sells: { formats, prices: [], channels: [] } }),
  }));
}

describe("Brand selling setup", () => {
  it("offers format setup without SKU switches or pricing when no formats exist", () => {
    const html = brandHtml([]);
    expect(html).toContain("Manage formats");
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain("Edit pours");
  });

  it("shows Sales the assigned group without a pricing picker or suggestion action", () => {
    const html = renderToStaticMarkup(createElement(BrandView, {
      model: toBrandViewProps(brandHazy), canAssignPriceGroup: false, pricingHref: "/pricing", linkRows: true,
    }));
    expect(html).toContain("Price group");
    expect(html).toContain('href="/pricing"');
    expect(html).not.toContain('aria-label="Price group"');
    expect(html).not.toContain(">Use<");
    expect(html).toMatch(new RegExp(`<a[^>]*href="/pricing\\?group=${brandHazy.brand.price_group_id}"[^>]*>View pours</a>`));
    expect(html).not.toContain("Edit pours");
  });

  it("offers eligible off switches without claiming an existing SKU", () => {
    const html = brandHtml();
    expect(html).toContain('aria-label="Sells as Half"');
    expect(html).not.toContain("Edit SKU");
  });

  it("says a keg has no pool only while its format is switched on (#2461)", () => {
    const model = toBrandViewProps(brandHazy);
    const html = (on: boolean) => renderToStaticMarkup(createElement(BrandView, {
      model: { ...model, sells: { ...model.sells, packages: [{ ...model.sells.packages[0], on, warning: "No keg pool, no deposit" }] } },
    }));
    expect(html(true)).toContain("No keg pool, no deposit");
    expect(html(false)).not.toContain("No keg pool, no deposit");
  });

  it("says beside the price whether buyers can order a switched-on package (#2517)", () => {
    const model = toBrandViewProps(brandHazy);
    const html = (on: boolean) => renderToStaticMarkup(createElement(BrandView, {
      model: { ...model, sells: { ...model.sells, packages: [{ ...model.sells.packages[0], on, portal: "On the portal" as const }] } },
    }));
    expect(html(true)).toContain(" · On the portal");
    expect(html(false)).not.toContain(" · On the portal");
  });

  it("retains pricing access when the saved group has no pours", () => {
    const html = renderToStaticMarkup(createElement(BrandView, {
      model: toBrandViewProps({ ...brandHazy, brand: { ...brandHazy.brand, pours: [] } }),
      linkRows: true,
    }));
    expect(html).toContain(`href="/pricing?group=${brandHazy.brand.price_group_id}"`);
  });

  it("does not offer unauthorized format or pricing actions", () => {
    const html = renderToStaticMarkup(createElement(BrandView, {
      model: toBrandViewProps(brandHazy), formatAction: null, linkRows: false, sellsDisabled: true,
    }));
    expect(html).not.toContain("Manage formats");
    expect(html).not.toContain("Edit pours");
    const switches = html.match(/<button[^>]*role="switch"[^>]*>/g)!;
    expect(switches).toHaveLength(4);
    for (const control of switches) expect(control).toContain("disabled");
  });

  it("says beside the price when a switched-on keg has no pool", () => {
    const sells = { ...brandHazy.sells!, formats: brandHazy.sells!.formats.map((format) => ({ ...format, package_type: format.name === "Half" ? "keg" : "case" })) };
    const html = renderToStaticMarkup(createElement(BrandView, { model: toBrandViewProps({ ...brandHazy, sells }) }));
    expect(html).toContain("Wholesale $240.00 · On the portal · No keg pool, no deposit");
    expect(html.match(/No keg pool, no deposit/g)).toHaveLength(1);
  });

  it("keeps pricing setup tied to the saved group until Save brand", () => {
    const model = toBrandViewProps({ ...brandHazy, saved: emptyBrand });
    expect(model.sells.unpriced).toBe(true);
    expect(model.sells.packages.every(row => row.prices === "Unpriced")).toBe(true);
  });

  it("counts only saved packaged SKU records, not pours or eligible formats", () => {
    const brand = { ...emptyBrand, colas: [], pours: [{ id: "pour" }] };
    expect(toCatalogViewProps({ brands: [brand], priceGroups: [] }).brands[0]!.skus).toBe("0");
    const inactive = { id: "inactive", format_id: "case", active: false };
    const active = { id: "active", format_id: "bottle", active: true };
    expect(toCatalogViewProps({ brands: [{ ...brand, skus: [inactive] }], priceGroups: [] }).brands[0]!.skus).toBe("1");
    expect(toCatalogViewProps({ brands: [{ ...brand, skus: [inactive, active] }], priceGroups: [] }).brands[0]!.skus).toBe("2");
  });
});

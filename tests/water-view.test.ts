// tests/water-view.test.ts — the Water screen's suggestion verb and ion read-out (spec 2026-09-14).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WaterView } from "@/components/mgr/views/water";
import { waterGallons, waterLiters, type WaterDraft } from "@/lib/mgr/recipe-process-view";

const profiles = [
  { id: "denver", name: "Municipal · Denver", ions: { calcium: 42, magnesium: 8, sodium: 22, sulfate: 65, chloride: 30, bicarbonate: 110 } },
  { id: "hazy", name: "Hazy target", ions: { calcium: 110, magnesium: 10, sodium: 15, sulfate: 90, chloride: 180, bicarbonate: 40 } },
];
const salts = [{ id: "gypsum", name: "Gypsum", salt: "gypsum" as const }, { id: "lactic", name: "Lactic acid", salt: null }];
const draft: WaterDraft = { targetProfileId: "hazy", sourceProfileId: "denver", mashGal: "9.5", spargeGal: "12", targetMashPh: "", additions: [{ materialId: "gypsum", qty: 4, unit: "g", stage: "mash" }] };
const html = (props: Partial<Parameters<typeof WaterView>[0]>) => renderToStaticMarkup(createElement(WaterView, { water: draft, profiles, materials: salts, chemistryKnown: true, ...props }));

describe("WaterView", () => {
  it("draws the suggestion verb and six ion rows against the target", () => {
    const out = html({});
    expect(out).toMatch(/Suggest additions/);
    expect(out).toMatch(/Against target/);
    for (const ion of ["Calcium", "Magnesium", "Sodium", "Sulfate", "Chloride", "Bicarbonate"]) expect(out).toContain(ion);
    expect(out).toMatch(/30 of 180 ppm · −150/);
  });
  it("hides the verb and the read-out when no material carries a salt yet (#1481)", () => {
    for (const water of [draft, { ...draft, targetProfileId: "" }]) {
      const out = html({ chemistryKnown: false, water });
      expect(out).not.toMatch(/Suggest additions|Against target|data-gated/);
      expect(out).not.toContain("Salt suggestions aren");
    }
  });
  it("hides the read-out and disables the verb without a target", () => {
    const out = html({ water: { ...draft, targetProfileId: "" } });
    expect(out).not.toMatch(/Against target/);
    expect(out).toMatch(/<button[^>]*disabled[^>]*>[^<]*Suggest additions/);
  });
  it("survives a negative volume: no crash, verb disabled, no read-out", () => {
    let out = "";
    expect(() => { out = html({ water: { ...draft, mashGal: "-1" } }); }).not.toThrow();
    expect(out).toMatch(/<button[^>]* disabled=""[^>]*>Suggest additions/);
    expect(out).not.toMatch(/Against target/);
  });
  it("an unpicked source reads No source", () => {
    const out = html({ water: { ...draft, sourceProfileId: "" } });
    expect(out).toContain("No source");
    expect(out).not.toMatch(/brewery default/i);
  });
  it("the enabled verb is a clickable action, the disabled one a plain disabled button", () => {
    expect(html({})).toMatch(/<button[^>]*>Suggest additions/);
    expect(html({})).not.toMatch(/<button[^>]* disabled=""[^>]*>Suggest additions/);
    expect(html({ water: { ...draft, mashGal: "0", spargeGal: "0" } })).toMatch(/<button[^>]*disabled/);
  });
});

describe("water volume in liters", () => {
  it("draws the gal and L switch, on gallons until the browser remembers liters", () => {
    const out = html({});
    expect(out).toMatch(/<button[^>]*role="tab"[^>]*>gal<\/button>/);
    expect(out).toMatch(/<button[^>]*role="tab"[^>]*>L<\/button>/);
    expect(out).toMatch(/role="group" aria-label="Water volume unit"/);
    expect(out).toContain("Mash water gal");
    expect(out).toContain("Sparge water gal");
  });
  it("typed liters become gallons at the column's two decimals and read back as typed", () => {
    expect(waterGallons("2670")).toBe("705.34");
    expect(waterLiters("705.34")).toBe("2670");
    expect(waterGallons("1330")).toBe("351.35");
    expect(waterLiters("351.35")).toBe("1330");
  });
  it("leaves an empty or unreadable entry alone, so the field's own check still speaks", () => {
    for (const text of ["", "abc"]) { expect(waterGallons(text)).toBe(text); expect(waterLiters(text)).toBe(text); }
  });
});

it("the live sheet mounts WaterView with profile ions and no salt identity yet, so it hides suggestions", () => {
  const sheets = readFileSync("app/(app)/recipes/[id]/schedule-sheets.tsx", "utf8");
  expect(sheets).toMatch(/<WaterView\b/);
  expect(sheets).not.toMatch(/Suggest additions|Against target|salt:/);
  for (const page of ["app/(app)/recipes/new/page.tsx", "app/(app)/recipes/[id]/page.tsx"]) expect(readFileSync(page, "utf8")).toMatch(/toWaterProfileOption/);
});

it("links Water profiles from the Water sheet, the Brewer's way in (Brewer cannot open Catalog)", () => {
  expect(html({ profilesHref: "/catalog/water-profiles" })).toMatch(/href="\/catalog\/water-profiles"[^>]*>[\s\S]*?Water profiles/);
  expect(readFileSync("app/(app)/recipes/[id]/schedule-sheets.tsx", "utf8")).toMatch(/profilesHref="\/catalog\/water-profiles"/);
});

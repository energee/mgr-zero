// tests/pricing-view.test.ts — Price groups and Price group adapters plus
// HTML. Views own no sample data.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { helpTexts } from "./help-texts";
import { DeletePriceGroupControl, PriceGroupView } from "../components/mgr/views/price-group";
import { PriceCellInput, PriceGroupsView } from "../components/mgr/views/price-groups";
import { priceGroupTwo, pricingGrid } from "./fixtures/pricing";
import { money } from "../lib/mgr/money";
import { priceGroupFieldErrors, priceGroupReason, toPriceGroupViewProps } from "../lib/mgr/price-group-view";
import { cellCommit, pricingBack, stepCell, toPriceGroupsViewProps } from "../lib/mgr/price-groups-view";
import { toCatalogViewProps } from "../lib/mgr/catalog-view";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

describe("Price groups view", () => {
  const [wholesale, taproom] = pricingGrid.channels;

  it("opens Wholesale ahead of an earlier channel unless the link picks another one", () => {
    const channels = [{ id: "direct", name: "DTC" }, wholesale!, taproom!];
    const current = (channelId?: string) => toPriceGroupsViewProps({ ...pricingGrid, channels, channelId }).channel?.id;
    expect(current()).toBe(wholesale!.id);
    expect(current("direct")).toBe("direct");
    expect(current(taproom!.id)).toBe(taproom!.id);
    expect(toPriceGroupsViewProps({ ...pricingGrid, channels: [channels[0], taproom!] }).channel?.name).toBe("DTC");
  });

  it("tabs every sale channel and shows Wholesale's prices by default", () => {
    const model = toPriceGroupsViewProps(pricingGrid);
    expect(model.tabs).toEqual(["Wholesale", "Taproom"]);
    expect(model.tab).toBe(0);
    expect(model.tabHrefs).toBeUndefined();
    // Every format is a column, as the live grid draws it: an unpriced format
    // still needs a cell to type in. null is unpriced; a cell is dollars text.
    expect(model.formats).toEqual(["½ bbl keg", "sixtel", "case · 24×16oz", "pint", "crowler"]);
    expect(model.channel?.name).toBe("Wholesale");
    expect(model.channel?.rows.map((r) => [r.name, ...r.cells])).toEqual([
      ["1", "132.00", "53.00", "46.00", null, null],
      ["2", "150.00", "95.00", "38.00", null, null],
      ["3", "240.00", "140.00", null, null, null],
    ]);
    expect(model.channel?.rows[1]?.id).toBe(pricingGrid.groups[1]?.id);
  });

  it("shows the channel the id names, links each tab, and falls back to the first for an unknown id", () => {
    const model = toPriceGroupsViewProps({ ...pricingGrid, channelId: taproom!.id, channelHref: (id) => `/pricing?channel=${id}` });
    expect(model.tab).toBe(1);
    expect(model.channel?.rows.map((r) => [r.name, ...r.cells])).toEqual([
      ["1", null, null, null, "7.00", "14.00"],
      ["2", null, null, null, "8.00", "16.00"],
      ["3", null, null, null, "11.00", null],
    ]);
    expect(model.tabHrefs).toEqual([["Wholesale", `/pricing?channel=${wholesale!.id}`], ["Taproom", `/pricing?channel=${taproom!.id}`]]);
    expect(toPriceGroupsViewProps({ ...pricingGrid, channelId: "gone" }).channel?.name).toBe("Wholesale");
  });

  it("collapses group-owned pours of the same name into one column", () => {
    const pg1 = pricingGrid.groups[0]!.id;
    const pg2 = pricingGrid.groups[1]!.id;
    const model = toPriceGroupsViewProps({
      ...pricingGrid,
      channelId: taproom!.id,
      formats: [
        { id: "half", name: "½ Keg", basis: "packaged" },
        { id: "p1", name: "14 oz pour", basis: "poured", price_group_id: pg1, ounces: 14 },
        { id: "p2", name: "14 oz pour", basis: "poured", price_group_id: pg2, ounces: 14 },
      ],
      cells: [
        { sale_channel_id: taproom!.id, price_group_id: pg1, format_id: "p1", unit_price_cents: 700 },
      ],
    });
    expect(model.formats).toEqual(["½ Keg", "14 oz pour"]);
    // The heading says a pour column is a pour, so a keg and a pour of one name differ (#1516).
    expect(model.headers).toEqual(["½ Keg", "Pour · 14 oz pour"]);
    expect(model.channel?.rows[0]?.formatIds).toEqual(["half", "p1"]);
    expect(model.channel?.rows[0]?.cells[1]).toBe("7.00");
    expect(model.channel?.rows[1]?.formatIds).toEqual(["half", "p2"]);
    expect(model.channel?.rows[2]?.formatIds[1]).toBeNull();
  });

  it("labels a brand's format with its brand", () => {
    const model = toPriceGroupsViewProps({ ...pricingGrid, formats: [{ id: "f", name: "sixtel", brands: { name: "Hazy" } }] });
    expect(model.formats).toEqual(["Hazy · sixtel"]);
  });

  it("renders New price group, the channel tabs, group links, and one table of inline dollar fields", () => {
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }));
    expect(html).toMatch(/>New price group</);
    expect(html).toMatch(/role="tablist"/);
    expect(html).toMatch(/>Wholesale</);
    expect(html).toMatch(/>Taproom</);
    expect(html.match(/<table\b/g)).toHaveLength(1);
    expect(html).toContain(">2</");
    expect(html).toContain('value="150.00"');
    expect(html).toContain('aria-label="2 · case · 24×16oz on Wholesale"');
    expect(html).toMatch(/placeholder="—"/);
    // Emptying a field clears it; no cell carries its own Clear button (#1516).
    expect(html).not.toContain("Clear");
  });

  it("folds the formats no group prices on the showing channel, and none when nothing is priced", () => {
    expect(toPriceGroupsViewProps(pricingGrid).channel?.folded).toEqual([false, false, false, true, true]);
    expect(toPriceGroupsViewProps({ ...pricingGrid, channelId: taproom!.id }).channel?.folded).toEqual([true, true, true, false, false]);
    // A channel with no prices yet keeps every column: there is nothing to tell apart.
    expect(toPriceGroupsViewProps({ ...pricingGrid, cells: [] }).channel?.folded).toEqual([false, false, false, false, false]);
  });

  it("offers one switch that shows the folded formats, and none when no column folds", () => {
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }));
    expect(html.match(/role="switch"/g)).toHaveLength(1);
    expect(html).toContain("Show 2 formats not priced on Wholesale");
    // Folded cells stay in the table, so the switch needs no reload to show them.
    expect(html).toContain('aria-label="1 · pint on Wholesale"');
    const all = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps({ ...pricingGrid, cells: [] }) }));
    expect(all).not.toMatch(/role="switch"/);
  });

  it("says each group's cost ceiling under its name", () => {
    expect(toPriceGroupsViewProps(pricingGrid).channel?.rows.map((r) => r.note)).toEqual(["No cost ceiling", "Up to $65.00/bbl cost", "No cost ceiling"]);
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid), renderGroup: (row) => `G:${row.name}` }));
    expect(html).toContain("Up to $65.00/bbl cost");
  });

  it("names each price cell's format beside it for the phone, where the header row is hidden", () => {
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }));
    expect(html.match(/<span class="[^"]*md:hidden[^"]*">sixtel<\/span>/g)).toHaveLength(3);
  });

  it("keeps Saved on the field's line and an error under it", () => {
    const saved = htmlOf(createElement(PriceCellInput, { label: "x", value: "7.00", status: "Saved" }));
    expect(saved.indexOf("Saved")).toBeLessThan(saved.indexOf('data-slot="input-group"'));
    const bad = htmlOf(createElement(PriceCellInput, { label: "x", value: "abc", error: "Enter a price." }));
    expect(bad.indexOf("Enter a price.")).toBeGreaterThan(bad.indexOf('data-slot="input-group"'));
    expect(saved).toContain("data-quiet-field");
  });

  it("offers to add a missing pour where a group has none of that column's name", () => {
    const pg1 = pricingGrid.groups[0]!.id;
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps({
      ...pricingGrid,
      formats: [{ id: "p1", name: "Half", basis: "poured", price_group_id: pg1, ounces: 9 }],
    }) }));
    expect(html.match(/\+ add/g)).toHaveLength(2);
    expect(html).toContain(">Pour · Half<");
    expect(html).toMatch(/Half pour to 2/);
    expect(html).toMatch(/Half pour to 3/);
  });

  it("createAction and the row slots replace the inventory button, links and cells inside the same table", () => {
    const html = htmlOf(createElement(PriceGroupsView, {
      model: toPriceGroupsViewProps({ ...pricingGrid, channelId: taproom!.id }),
      createAction: "CREATE",
      renderGroup: (row) => `G:${row.name}`,
      renderCell: (channel, row, col, value) => createElement("b", null, `${channel.name}/${row.name}/${col}/${value ?? "none"}`),
    }));
    expect(html).toMatch(/CREATE/);
    expect(html).not.toMatch(/New price group/);
    expect(html).toMatch(/G:2/);
    expect(html).toContain("<b>Taproom/2/3/8.00</b>");
    expect(html).toContain("<b>Taproom/3/4/none</b>");
  });

  it("keeps the group rows and links to Formats only when there are no formats", () => {
    const grid = (formats: typeof pricingGrid.formats) => htmlOf(createElement(PriceGroupsView, {
      model: toPriceGroupsViewProps({ ...pricingGrid, cells: [], formats }),
      renderGroup: row => createElement("button", null, row.name),
    }));
    const empty = grid([]);
    expect(empty).toContain("<button>1</button>");
    expect(empty).toMatch(/href="\/catalog#formats"[^>]*>Add a format<\/a> to set prices\./);
    expect(grid(pricingGrid.formats)).not.toContain("Add a format");
  });

  it("draws one blank state: no groups first, then no channels", () => {
    const none = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps({ ...pricingGrid, groups: [], channels: [] }) }));
    expect(none).toMatch(/Add a price group/);
    expect(none).not.toMatch(/No sale channels/);
    const noChannels = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps({ ...pricingGrid, channels: [] }) }));
    expect(noChannels).toMatch(/No sale channels yet/);
    expect(noChannels).not.toMatch(/role="tablist"/);
  });

  it("explains the grid behind the title's ⓘ, not in a box above it", () => {
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }));
    expect(html.match(/data-slot="alert"/g)?.length ?? 0).toBe(0);
    expect(html).toMatch(/<\/h1><button[^>]*aria-label="About this page"/);
    expect(html).not.toMatch(/one table per sale channel/);
  });

  it("leaving a cell saves changed dollars, asks before clearing a priced cell, and refuses non-numbers", () => {
    expect(cellCommit("12.50", "12.50")).toEqual({ kind: "none" });
    expect(cellCommit("", "  ")).toEqual({ kind: "none" });
    expect(cellCommit("", "7")).toEqual({ kind: "save", cents: 700 });
    expect(cellCommit("7.00", "$8.25")).toEqual({ kind: "save", cents: 825 });
    expect(cellCommit("7.00", "0")).toEqual({ kind: "save", cents: 0 });
    expect(cellCommit("7.00", "7")).toEqual({ kind: "none" });
    expect(cellCommit("7.00", "")).toEqual({ kind: "clear" });
    expect(cellCommit("7.00", "abc")).toEqual({ kind: "invalid" });
    expect(cellCommit("7.00", "-1")).toEqual({ kind: "invalid" });
  });

  it.each(["1e3", "1E3", "12.345", "0.001", "0x10", "Infinity", "900719925474099.99"])("refuses %s instead of silently changing its price", (text) => {
    expect(cellCommit("7.00", text)).toEqual({ kind: "invalid" });
  });

  it.each(["Saving…", "Saved"])("associates %s with its shared price input", status => {
    const html = htmlOf(createElement(PriceCellInput, { label: "Core · Pint on Taproom", value: "7.00", status }));
    const feedbackId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(feedbackId).toBeTruthy();
    expect(html).toContain(`id="${feedbackId}" role="status"`);
    expect(html).toContain(status);
  });

  it("associates inline validation with its input and prefers errors over save feedback", () => {
    const html = htmlOf(createElement(PriceCellInput, { label: "Core · Pint on Taproom", value: "abc", error: "Enter a price.", status: "Saved" }));
    const feedbackId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(`id="${feedbackId}" role="alert"`);
    expect(html).toContain("Enter a price.");
    expect(html).not.toContain("Saved");
  });

  it("the live page fills the shared table's slots and reuses the group view for create", () => {
    const src = readFileSync("app/(app)/pricing/page.tsx", "utf8");
    expect(src).not.toMatch(/E\.tbl|E\.blank|E\.tabs|LinkTabs/);
    expect(src).toMatch(/renderGroup=/);
    expect(src).toMatch(/renderCell=/);
    expect(src).toMatch(/channelHref: \(id\) => `\/pricing\?channel=\$\{id\}\$\{from === "catalog" \? "&from=catalog" : ""\}`/);
    expect(src).toMatch(/back=\{pricingBack\(from\)\}/);
    const form = readFileSync("app/(app)/pricing/group-form.tsx", "utf8");
    expect(form).not.toMatch(/<Input\b/);
    expect(form.match(/<PriceGroupView\b/g)?.length).toBe(1);
    expect(form).toMatch(/<PourForm key=\{`\$\{pour\.id\}/);
    const cell = readFileSync("app/(app)/pricing/price-cell-form.tsx", "utf8");
    expect(cell).toMatch(/<PriceCellInput\b/);
  });


  it("goes back to Catalog when opened from Catalog, and to More otherwise", () => {
    expect(pricingBack("catalog")).toEqual({ label: "Catalog", href: "/catalog" });
    expect(pricingBack(undefined)).toEqual({ label: "More", href: "/more" });
    expect(toCatalogViewProps({ brands: [], priceGroups: [] }).priceGroupsHref).toBe("/pricing?from=catalog");
    const html = htmlOf(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid), back: pricingBack("catalog") }));
    expect(html).toMatch(/href="\/catalog"[^>]*>[\s\S]*?Catalog/);
  });

  it("the live pricing page mounts PriceGroupsView", () => {
    const src = readFileSync("app/(app)/pricing/page.tsx", "utf8");
    expect(src).toMatch(/from "@\/components\/mgr\/views\/price-groups"/);
    expect(src).toMatch(/<PriceGroupsView\b/);
    expect(src).toMatch(/<GroupForm\b/);
    expect(src).toMatch(/<PriceCellForm\b/);
  });
});

describe("Price group view", () => {
  const inputTag = (html: string, id: string) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

  it("Save price group names a missing group name instead of submitting (#1133)", () => {
    expect(priceGroupReason({ name: "", position: "1", costCeilingInput: "" })).toBe("Still needed: a group name.");
    expect(priceGroupReason({ name: "  ", position: "1", costCeilingInput: "" })).toBe("Still needed: a group name.");
    expect(priceGroupReason({ name: "Core", position: "1", costCeilingInput: "" })).toBeNull();
    const form = readFileSync("app/(app)/pricing/group-form.tsx", "utf8");
    expect(form).toContain("reason: priceGroupReason(draft)");
  });

  it("keeps Save disabled when Position exceeds Postgres's integer range (#1385)", () => {
    const fields = { name: "Core", position: "99999999999", costCeilingInput: "" };
    expect(priceGroupFieldErrors(fields).position).toBeTruthy();
    expect(priceGroupReason(fields)).toBeTruthy();
  });

  it("marks Group name required, says what Position does, and marks Cost ceiling optional (#1133)", () => {
    const view = createElement(PriceGroupView, { model: toPriceGroupViewProps(pricingGrid), footer: null });
    const html = htmlOf(view);
    expect(inputTag(html, "price-group-name")).toContain('required=""');
    expect(helpTexts(view).Position).toBe("This group’s row in the price grid: lower numbers sit higher.");
    expect(html).toContain("Cost ceiling ($/bbl) · optional");
    expect(inputTag(html, "price-group-ceiling")).not.toContain("required");
    // What the ceiling does; what saving it does not do is left out.
    const ceiling = helpTexts(view)["Cost ceiling ($/bbl) · optional"];
    expect(ceiling).toContain("whose ceiling is at or above the brand’s recipe cost");
    expect(ceiling).not.toMatch(/never move/);
  });

  it("maps group 2's ceiling, previous none, and the Hazy featured cell", () => {
    const model = toPriceGroupViewProps(priceGroupTwo);
    expect(model.name).toBe("2");
    expect(model.position).toBe("2");
    expect(model.costCeilingInput).toBe("65.00");
    expect(model.previousCeilingLabel).toBe("Ceiling of the previous group (1)");
    expect(model.previousCeiling).toBe("none");
    expect(model.prices).toBe(`${money(15000)} on Wholesale · ½ bbl keg, and 4 more prices`);
  });

  it("keeps group facts, pours and barcodes visible without mutation controls in read-only mode", () => {
    const model = {
      ...toPriceGroupViewProps(priceGroupTwo),
      pours: [{ id: "pint", name: "Pint", ounces: "16" }],
    };
    const html = htmlOf(createElement(PriceGroupView, { model, readOnly: true }));
    for (const fact of ["Group name", "Position", "65.00", "Pint", "16 oz", "UPC · case · 24×16oz", "00810123450127"]) {
      expect(html).toContain(fact);
    }
    expect(html).not.toMatch(/<input|Edit pour|Remove Pint|Save price group|Delete price group/);
  });

  it("lists one barcode row per packaged format, an empty one reading none (spec D4)", () => {
    const model = toPriceGroupViewProps(priceGroupTwo);
    // The fixture's formats carry no basis, so all five read as packaged, as the grid draws them.
    expect(model.barcodes?.map((b) => [b.format, b.upc])).toEqual([
      ["½ bbl keg", ""], ["sixtel", ""], ["case · 24×16oz", "00810123450127"], ["pint", ""], ["crowler", ""],
    ]);
    // A pour never scans.
    const pour = { id: "pour-1", name: "Glass", basis: "poured" as const, price_group_id: priceGroupTwo.groupId };
    expect(toPriceGroupViewProps({ ...priceGroupTwo, formats: [...priceGroupTwo.formats, pour] }).barcodes?.map((b) => b.format)).not.toContain("Glass");
    const html = htmlOf(createElement(PriceGroupView, { model }));
    expect(html).toMatch(/UPC · case · 24×16oz/);
    expect(html).toMatch(/00810123450127/);
    // The create form has no group yet, so no barcode rows.
    expect(toPriceGroupViewProps({ ...priceGroupTwo, groupId: undefined }).barcodes).toBeUndefined();
  });

  it("keys each pour row so a group with two pours does not warn", () => {
    const src = readFileSync("components/mgr/views/price-group.tsx", "utf8");
    expect(src).toMatch(/<Fragment key=\{pour\.id\}>/);
    const html = htmlOf(createElement(PriceGroupView, {
      model: { ...toPriceGroupViewProps(priceGroupTwo), pours: [{ id: "p1", name: "14 oz pour", ounces: "14" }, { id: "p2", name: "taster", ounces: "5" }] },
    }));
    expect(html).toMatch(/14 oz pour/);
    expect(html).toMatch(/taster/);
    // Each pour's Remove opens a confirm sheet (#760).
    expect(html.match(/>Remove</g)?.length).toBe(2);
  });

  it("renders the inventory edits and Prices line", () => {
    const view = createElement(PriceGroupView, { model: toPriceGroupViewProps(priceGroupTwo) });
    expect(helpTexts(view).Barcodes).toBe("Every SKU on this group scans as the group's code for its format, unless the SKU has its own. Kegs usually have none.");
    const html = htmlOf(view);
    expect(html).toMatch(/Group name/);
    expect(html).toMatch(/Position/);
    expect(html).toMatch(/Cost ceiling/);
    expect(inputTag(html, "price-group-ceiling")).toContain('value="65.00"');
    expect(html).toContain("Ceiling of the previous group (1)");
    expect(html).toMatch(/none/);
    expect(html).toContain(`${money(15000)} on Wholesale · ½ bbl keg, and 4 more prices`);
    expect(html).not.toMatch(/→/);
  });

  it("keeps Delete price group in its own section after Save price group", () => {
    const view = createElement(PriceGroupView, { model: toPriceGroupViewProps(priceGroupTwo), footer: "Save price group", remove: createElement(DeletePriceGroupControl, { group: "2" }) });
    const html = htmlOf(view);
    const section = /<section aria-label="Delete price group"[^>]*>([\s\S]*?)<\/section>/.exec(html);
    expect(section?.[1]).toMatch(/aria-label="Delete 2"/);
    expect(helpTexts(view)["Delete price group"]).toBe("Only a group with no brands, prices or pours can be deleted.");
    expect(html.indexOf("Save price group")).toBeLessThan(html.indexOf('aria-label="Delete price group"'));
  });

  it("a new group starts blank at the next position, under the last ceiling, with no Prices line", () => {
    const model = toPriceGroupViewProps(pricingGrid);
    expect(model.name).toBe("");
    expect(model.position).toBe("4");
    expect(model.costCeilingInput).toBe("");
    expect(model.previousCeilingLabel).toBe("Ceiling of the previous group (3)");
    expect(model.previousCeiling).toBe("none");
    expect(model.prices).toBeUndefined();
    const html = htmlOf(createElement(PriceGroupView, { model, footer: null }));
    expect(html).not.toMatch(/Prices/);
    expect(html).not.toMatch(/Remove/);
  });

  it("a new group starts past the highest position when a middle group was removed (#423)", () => {
    // Positions 1 and 3 remain; count + 1 would be 3, which collides with
    // unique (brewery_id, position).
    const groups = pricingGrid.groups.filter((g) => g.position !== 2);
    expect(toPriceGroupViewProps({ ...pricingGrid, groups }).position).toBe("4");
  });

  it("keeps the ceiling note to one sentence", () => {
    const html = htmlOf(createElement(PriceGroupView, { model: toPriceGroupViewProps(priceGroupTwo) }));
    const note = html.match(/<div data-slot="alert-description"[^>]*>(.*?)<\/div>/)?.[1] ?? "";
    expect(note.split(/\. /).length).toBeLessThanOrEqual(2);
  });

});

it("bounds Position as the command does: a required whole number from 1 (#447)", () => {
  const html = htmlOf(createElement(PriceGroupView, { model: toPriceGroupViewProps(pricingGrid), controls: { position: () => undefined }, back: null }));
  const position = /<input[^>]*aria-label="Position"[^>]*>/.exec(html)?.[0] ?? "";
  expect(position).toContain('min="1"');
  expect(position).toContain('step="1"');
  expect(position).toContain("required");
});

describe("stepCell: arrow keys move between price fields like a spreadsheet", () => {
  // Row 1 has no field in column 1 (an add-pour button, or a folded column).
  const fields = [
    [true, true, true],
    [true, false, true],
    [true, true, false],
  ];

  it("moves one field in the arrow's direction", () => {
    expect(stepCell(fields, 0, 0, "ArrowDown")).toEqual([1, 0]);
    expect(stepCell(fields, 1, 0, "ArrowUp")).toEqual([0, 0]);
    expect(stepCell(fields, 0, 0, "ArrowRight")).toEqual([0, 1]);
    expect(stepCell(fields, 0, 2, "ArrowLeft")).toEqual([0, 1]);
  });

  it("skips a cell with no field", () => {
    expect(stepCell(fields, 0, 1, "ArrowDown")).toEqual([2, 1]);
    expect(stepCell(fields, 1, 0, "ArrowRight")).toEqual([1, 2]);
  });

  it("stays put at an edge, and ignores other keys", () => {
    expect(stepCell(fields, 0, 0, "ArrowUp")).toBeNull();
    expect(stepCell(fields, 2, 1, "ArrowRight")).toBeNull();
    expect(stepCell(fields, 0, 0, "Enter")).toBeNull();
  });
});

it("the price grid is wrapped in the arrow-key handler", () => {
  const view = readFileSync("components/mgr/views/price-groups.tsx", "utf8");
  expect(view).toContain("<ArrowKeyGrid data-price-grid");
});

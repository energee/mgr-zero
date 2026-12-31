// What the three taproom screens share: one page header, and the empty state
// when the brewery has no taproom location (an admin gets the way to add one,
// everyone else is told who to ask).
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { TapBoardView } from "@/components/mgr/views/tap-board";
import { TaproomVarianceView } from "@/components/mgr/views/taproom-variance";
import { WeeklyCountView } from "@/components/mgr/views/weekly-count";

const timeZone = "America/New_York";
const screens = {
  "Weekly count": (locationsHref: string | null) => createElement(WeeklyCountView, { model: { backHref: "/beer", locations: [], location: "", roles: [], lotLabels: {}, history: [], timeZone, locationsHref } }),
  "Tap board": (locationsHref: string | null) => createElement(TapBoardView, { state: { snapshot: { open: [], history: [] }, sheet: null }, skus: [], timeZone, navigation: { backHref: "/beer", locations: [], location: "", locationsHref } }),
  "Variance by brand": (locationsHref: string | null) => createElement(TaproomVarianceView, { model: { timeZone, weeks: 4, locationsHref } }),
};

describe.each(Object.entries(screens))("%s with no taproom location", (_name, screen) => {
  it("links a user who may add locations to Locations, and does not tell them to ask an admin", () => {
    const html = renderToStaticMarkup(screen("/locations"));
    expect(html).toContain("No taproom locations yet.");
    expect(html).toContain('href="/locations"');
    expect(html).toContain("Add a location");
    expect(html).not.toContain("Ask Admin");
  });

  it("tells everyone else to ask an admin, with no link", () => {
    const html = renderToStaticMarkup(screen(null));
    expect(html).toContain("No taproom locations yet. Ask Admin to add one under Locations.");
    expect(html).not.toContain('href="/locations"');
  });
});

const countHref = "/taproom?location=a", boardHref = "/taproom/board?location=a", varianceHref = "/taproom/variance?location=a";
const TWO = [{ value: "a", label: "Front bar" }, { value: "b", label: "Beer garden" }];
type Locations = typeof TWO;
const headers = {
  "Weekly count": (locations: Locations) => createElement(WeeklyCountView, { model: { boardHref, varianceHref, locations, location: "a", roles: [], lotLabels: {}, history: [], timeZone }, draft: null }),
  "Tap board": (locations: Locations) => createElement(TapBoardView, { state: { snapshot: { open: [], history: [] }, sheet: null }, skus: [], timeZone, navigation: { countHref, varianceHref, locations, location: "a" } }),
  "Variance by brand": (locations: Locations) => createElement(TaproomVarianceView, { model: { countHref, boardHref, locations, location: "a", timeZone, weeks: 4 } }),
};

describe.each(Object.entries(headers))("%s header", (title, screen) => {
  it("follows the title with links to the other two pages, keeping the location in them", () => {
    const html = renderToStaticMarkup(screen(TWO));
    const links = new RegExp(`<h1[^>]*>${title}</h1>(?:<button[^>]*aria-label="About this page"[\\s\\S]*?</button>)?(?:</div>)+<div[^>]*>((?:<a [^>]*>[^<]*</a>)+)</div>`).exec(html)?.[1];
    const pages = [["Weekly count", countHref], ["Tap board", boardHref], ["Variance by brand", varianceHref]].filter(([label]) => label !== title);
    expect([...links?.matchAll(/href="([^"]*)"[^>]*>([^<]*)</g) ?? []].map(([, href, label]) => [label, href])).toEqual(pages);
  });

  it("names a lone taproom, and offers the picker only when there is a choice", () => {
    const lone = renderToStaticMarkup(screen(TWO.slice(0, 1)));
    expect(lone).toContain(">Front bar</p>");
    expect(lone).not.toMatch(/<label[^>]*>Location<\/label>/);
    expect(renderToStaticMarkup(screen(TWO))).toMatch(/<label[^>]*>Location<\/label>/);
  });
});

describe("Move stock in the header", () => {
  const moveStockHref = "/locations/a?moveStock=1";
  it.each([
    ["Weekly count", createElement(WeeklyCountView, { model: { moveStockHref, locations: TWO, location: "a", roles: [], lotLabels: {}, history: [], timeZone }, draft: null })],
    ["Tap board", createElement(TapBoardView, { state: { snapshot: { open: [], history: [] }, sheet: null }, skus: [], timeZone, navigation: { moveStockHref, locations: TWO, location: "a" } })],
  ])("%s links to it for someone who may restock the taproom", (_title, view) => {
    expect(renderToStaticMarkup(view)).toContain(`href="${moveStockHref}">Move stock</a>`);
  });
});

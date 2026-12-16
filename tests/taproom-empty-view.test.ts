// The three taproom screens' empty state when the brewery has no taproom
// location: an admin gets the way to add one, everyone else is told who to ask.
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

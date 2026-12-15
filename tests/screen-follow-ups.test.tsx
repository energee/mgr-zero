import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BrewPrepView } from "@/components/mgr/views/brew-prep";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { EntryView } from "@/components/mgr/views/entry";
import { TodayView } from "@/components/mgr/views/today";
import { resetPasswordModel, portalForgotPasswordModel } from "@/lib/mgr/entry-view";
import { brewPrepQuarry, brewTimelineQuarry } from "./fixtures/production";
import { toTodayViewProps } from "@/lib/mgr/today-view";
import { taproomTodayRows } from "@/lib/mgr/taproom-today";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ replace() {} }) }));

describe("workflow follow-ups", () => {
  it("names every ingredient in prep and the brew timeline", () => {
    const prep = renderToStaticMarkup(createElement(BrewPrepView, { model: brewPrepQuarry }));
    const timeline = renderToStaticMarkup(createElement(BrewTimelineView, { model: brewTimelineQuarry }));
    for (const [html, ingredients] of [[prep, brewPrepQuarry.ingredients], [timeline, brewTimelineQuarry.ingredients]] as const) {
      for (const ingredient of ingredients) expect(html).toContain(ingredient.name);
    }
  });

  it.each([
    ["/login", resetPasswordModel],
    ["/portal/login", portalForgotPasswordModel],
  ] as const)("keeps the reset submission separate from Back to %s", (href, model) => {
    const html = renderToStaticMarkup(createElement(EntryView, { model, secondaryHref: href, action: vi.fn() }));
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Send reset link<\/button>/);
    expect(html).toContain(`href="${href}"`);
    expect(html).toContain(">Back to sign in</a>");
    expect(html).not.toMatch(/<a[^>]*>Send reset link<\/a>/);
  });

  it("opens taproom work at its live destination rather than obsolete inventory anchors", () => {
    const taproom = taproomTodayRows({ id: "taproom-1", name: "Taproom" }, [], [], {
      as_of: "2026-12-12T12:00:00Z", reason: null, rows: [], periods: [],
    }, "UTC");
    const model = toTodayViewProps({ taproom });
    const html = renderToStaticMarkup(createElement(TodayView, { model, linkRows: true }));
    expect(model.rows.map(row => row.href)).toEqual([
      "/taproom/board?location=taproom-1",
      "/taproom?location=taproom-1",
      "/taproom/variance?location=taproom-1&weeks=4",
    ]);
    for (const row of taproom) expect(html).toContain(`href="${row.href.replaceAll("&", "&amp;")}"`);
    expect(html).not.toMatch(/href="\/(?:inventory#taproom|inventory#taps|catalog#menu)"/);
  });
});

// tests/work-tab-scroll.test.ts — #1129: at phone width the Work kind strip
// scrolls, so the page's own tab can start off-screen. `nearestScroll` says how
// far to scroll the strip, and only the strip, to show that tab clear of the
// scroll-cue fade. The numbers are the strip measured at 390px on /routes.
// Price groups' channel tabs share the strip's classes and its scroll (#2764).
import { readFileSync } from "node:fs";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LinkTabs } from "../components/mgr/link-tabs";
import { PriceGroupsView } from "../components/mgr/views/price-groups";
import { nearestScroll } from "../components/mgr/views/work-kind-tabs";
import { toPriceGroupsViewProps } from "../lib/mgr/price-groups-view";
import { pricingGrid } from "./fixtures/pricing";

// Run the tabs' effect against a measured strip, without a DOM.
const dom = vi.hoisted(() => ({ box: null as unknown }));
vi.mock("react", async original => {
  const react = await original<typeof React>();
  return { ...react,
    useRef: (initial: unknown) => dom.box ? { current: dom.box } : react.useRef(initial),
    useEffect: (effect: () => void, deps?: unknown[]) => dom.box ? effect() : react.useEffect(effect, deps),
  };
});

const strip = { left: 19, right: 371 };

describe("nearestScroll", () => {
  it("scrolls right to show a tab past the right edge, clear of the fade", () => {
    // Deliveries at 451–529: 158px past the edge, plus the 32px padding.
    expect(nearestScroll(strip, { left: 451, right: 529 }, 32)).toBe(190);
  });

  it("scrolls left to show a tab before the left edge", () => {
    expect(nearestScroll(strip, { left: -50, right: 10 }, 32)).toBe(-101);
  });

  it("leaves a tab that is already in view where it is", () => {
    expect(nearestScroll(strip, { left: 60, right: 120 }, 32)).toBe(0);
  });
});

it("keeps the shared Work strips horizontal without native scrollbar steppers (#1129)", () => {
  const css = readFileSync("app/globals.css", "utf8").split("@utility scroll-cue {")[1]?.split("@keyframes scroll-cue")[0];
  expect(css).toContain("overflow-y: hidden;");
  expect(css).toContain("scrollbar-width: none;");
  for (const view of ["work", "work-kind-tabs"]) {
    const source = readFileSync(`components/mgr/views/${view}.tsx`, "utf8");
    expect(source).toContain("overflow-x-auto justify-start scroll-cue");
  }
});

it("hides the Work page strip at desktop width while the sidebar is open, but not on phones (#1513)", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { WorkKindTabs } = await import("../components/mgr/views/work-kind-tabs");
  const html = renderToStaticMarkup(createElement(WorkKindTabs, { chips: ["all", "orders"], current: "orders", hrefs: { all: "/work", orders: "/orders" } }));
  // The sidebar's desktop element carries data-state=expanded; on phones it is a sheet with none.
  expect(html).toMatch(/class="[^"]*\bmd:group-has-\[\[data-slot=sidebar\]\[data-state=expanded\]\]\/sidebar-wrapper:hidden\b/);
  expect(readFileSync("components/ui/sidebar.tsx", "utf8")).toMatch(/group\/sidebar-wrapper/);
});

describe("Price groups' channel tabs (#2764)", () => {
  it("start at the left, scroll, and show an edge fade, drawn as links or as plain tabs", () => {
    for (const channelHref of [undefined, (id: string) => `/pricing?channel=${id}`]) {
      const html = renderToStaticMarkup(createElement(PriceGroupsView, { model: toPriceGroupsViewProps({ ...pricingGrid, channelHref }) }));
      const strip = html.match(/<div role="tablist"[^>]*>/)?.[0];
      expect(strip).toMatch(/class="[^"]*\bjustify-start\b[^"]*\bscroll-cue\b/);
      expect(strip).toContain("overflow-x-auto");
      expect(strip).not.toContain("justify-center");
    }
  });

  it("open with the selected tab in view, moving only the strip", () => {
    const tab = { getBoundingClientRect: () => ({ left: 451, right: 529 }) };
    const tablist = { scrollLeft: 10, querySelector: () => tab, getBoundingClientRect: () => strip };
    vi.stubGlobal("getComputedStyle", () => ({ scrollPaddingInlineStart: "32px" }));
    dom.box = { querySelector: () => tablist };
    try {
      const tabs = LinkTabs({ items: [["Wholesale", "/pricing?channel=w"]], current: "Wholesale", className: "" });
      expect(tabs.props.ref.current).toBe(dom.box);
      expect(tablist.scrollLeft).toBe(200);
    } finally { dom.box = null; vi.unstubAllGlobals(); }
  });
});

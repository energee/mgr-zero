// tests/sidebar-rail.test.ts — collapsing the desktop rail leaves an icon rail
// rather than sliding the whole sidebar off-canvas behind a zero-width wrapper
// (#305). The pixels are checked by eye (AGENTS.md step 4); this pins what the
// shell renders in each state.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
import { AppShell, type AppShellProps } from "@/components/mgr/app-shell";
import type { StaffRole } from "@/lib/commands/registry";
import { navFor, STAFF_NAV } from "@/lib/mgr/nav";

const shell = (sidebarOpen: boolean, role: StaffRole = "admin") => {
  const props: AppShellProps = { brand: "Demo Brewing", items: navFor(STAFF_NAV, [role]), sidebarOpen, children: "body" };
  return renderToStaticMarkup(createElement(AppShell, props));
};

describe("desktop rail", () => {
  it("collapses to icons, not off-canvas", () => {
    expect(shell(false)).toMatch(/data-collapsible="icon"/);
    expect(shell(false)).not.toMatch(/data-collapsible="offcanvas"/);
    expect(shell(true)).toMatch(/data-state="expanded"/);
  });

  it("keeps every tab in the collapsed rail and names it in a tooltip", () => {
    const html = shell(false);
    for (const tab of navFor(STAFF_NAV, ["admin"])) {
      // Once as the menu button's own label, once as its tooltip content.
      expect(html.split(`>${tab.label}<`).length - 1).toBeGreaterThanOrEqual(2);
    }
  });

  const openLists = (pathname: string, role?: StaffRole) => {
    route.pathname = pathname;
    const html = shell(true, role);
    route.pathname = "/";
    return html.match(/<ul[^>]*data-sidebar="menu-sub"[^>]*>.*?<\/ul>/g) ?? [];
  };

  it("opens only the section holding the current page", () => {
    expect(openLists("/")).toHaveLength(0);
    for (const [pathname, sibling] of [["/beer", "/kegs"], ["/orders/abc", "/transfers"], ["/more", "/settings"]]) {
      const lists = openLists(pathname);
      expect.soft(lists, pathname).toHaveLength(1);
      expect.soft(lists[0], pathname).toContain(`href="${sibling}"`);
    }
  });

  it("keeps More open and Settings lit on Locations, a Settings page at its own address", () => {
    for (const pathname of ["/locations", "/locations/abc"]) {
      const lists = openLists(pathname);
      expect.soft(lists, pathname).toHaveLength(1);
      expect.soft(lists[0], pathname).toMatch(/<a(?=[^>]*href="\/settings")(?=[^>]*aria-current="page")/);
    }
  });

  it("keeps Beer open and lit on Locations for Warehouse, who has no Settings (#2464)", () => {
    route.pathname = "/locations";
    const html = shell(true, "warehouse");
    route.pathname = "/";
    expect(openLists("/locations", "warehouse").join()).toContain('href="/kegs"');
    expect(html).toMatch(/<a(?=[^>]*href="\/beer")(?=[^>]*aria-current="page")/);
    expect(html).not.toMatch(/<a(?=[^>]*href="\/more")(?=[^>]*aria-current="page")/);
  });

  it("opens the section of a page the role can read but has no link to, listing only the role's links", () => {
    const hrefs = (pathname: string, role: StaffRole) =>
      openLists(pathname, role).map((list) => [...list.matchAll(/href="([^"]+)"/g)].map((m) => m[1]));
    expect(hrefs("/transfers", "sales")).toEqual([["/orders", "/replenishment"]]);
    expect(hrefs("/routes", "sales")).toEqual([["/orders", "/replenishment"]]);
    expect(hrefs("/invoices/abc", "warehouse")).toEqual([["/menu", "/vendors", "/planning"]]);
    expect(hrefs("/settings/chat", "taproom")).toEqual([]); // Taproom has no More.
  });

  it("draws only links under a tab, with no headings between them", () => {
    const more = openLists("/more")[0] ?? "";
    expect(more).not.toBe("");
    expect(more.match(/<li\b/g)?.length).toBe(more.match(/<a\b/g)?.length);
  });

  it("wraps the label so the collapsed width can hide it", () => {
    expect(shell(false)).toMatch(/<span>Today<\/span>/);
  });
});

// catalog-L272: on a child page (Settings, under More) only the sub-item was lit, and the
// collapsed rail hides sub-items, so the rail showed no active tab at all.
describe("active tab in the collapsed rail", () => {
  const moreButton = (html: string) => html.match(/<a[^>]*href="\/more"[^>]*>/)?.[0] ?? "";

  it("lights the parent tab in the rail on a child page, and leaves it plain when expanded", () => {
    route.pathname = "/settings";
    const html = shell(false);
    route.pathname = "/";
    expect(moreButton(html)).toContain("group-data-[collapsible=icon]:bg-sidebar-accent");
    expect(moreButton(html)).not.toContain('data-active="true"');
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/settings"|<a[^>]*href="\/settings"[^>]*aria-current="page"/);
  });

  it("adds no rail fill to a tab that is already active or not current", () => {
    expect(moreButton(shell(false))).not.toContain("group-data-[collapsible=icon]:bg-sidebar-accent");
    expect(shell(false).match(/group-data-\[collapsible=icon\]:bg-sidebar-accent/g)).toBeNull();
  });
});

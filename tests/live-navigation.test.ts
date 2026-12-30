import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MeSheetActions } from "../components/mgr/me-sheet";
import { LifecycleButtons, OrderActionScope } from "@/app/(app)/orders/[id]/lifecycle-buttons";
import { AppShell, type AppShellProps } from "@/components/mgr/app-shell";
import type * as CommandFormModule from "@/components/mgr/command-form";
import type * as SearchStateModule from "@/lib/mgr/search-palette-state";
import { E } from "@/components/mgr/e";
import { SearchCacheProvider, SearchSheet } from "@/components/mgr/search-palette";
import { canOpen } from "@/lib/mgr/nav";
import { openingScrollTop, usePageScroll } from "@/lib/mgr/page-scroll";

vi.mock("@/app/(auth)/actions", () => ({ logout: async () => {} }));
vi.mock("@/app/(auth)/masquerade/actions", () => ({ endMasquerade: async () => {} }));
const pushed = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => "/unmapped", useRouter: () => ({ push: pushed }) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery" }));
// A command that is saved at once.
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({ busy: false, error: null, run: (_name: string, _input: unknown, onSuccess: () => void) => onSuccess() }),
}));
// A search that found one page.
vi.mock("@/lib/mgr/search-palette-state", async importOriginal => ({
  ...await importOriginal<typeof SearchStateModule>(),
  searchDestinations: () => [{ label: "Orders", href: "/orders" }],
}));
const sheet = vi.hoisted(() => ({ children: null as unknown }));
vi.mock("@/components/mgr/command-form", async importOriginal => ({
  ...await importOriginal<typeof CommandFormModule>(),
  CommandForm: ({ children }: { children: unknown }) => { sheet.children = children; return null; },
}));
const { layoutEffects, effects } = vi.hoisted(() => ({ layoutEffects: [] as { run: () => void; deps: unknown[] }[], effects: [] as (() => void)[] }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useLayoutEffect: (run: () => void, deps: unknown[]) => { layoutEffects.push({ run, deps }); },
  useEffect: (run: () => void) => { effects.push(run); },
  useRef: (current: unknown) => ({ current }),
}));

describe("Me guide link (#718)", () => {
  it("opens the audience's guide in a new tab", () => {
    for (const guide of ["/docs/staff-guide", "/docs/portal-guide"] as const) {
      const markup = renderToStaticMarkup(createElement(MeSheetActions, { guide }));
      expect(markup).toContain(`href="${guide}"`);
      expect(markup).toMatch(/target="_blank" rel="noopener noreferrer"/);
      expect(markup).toContain("(opens in a new tab)");
    }
  });
});

it("tells Sign out which sign-in page this audience returns to", () => {
  const field = '<input type="hidden" name="portal" value="1"/>';
  expect(renderToStaticMarkup(createElement(MeSheetActions, { guide: "/docs/portal-guide" }))).toContain(field);
  expect(renderToStaticMarkup(createElement(MeSheetActions, { guide: "/docs/staff-guide" }))).not.toContain(field);
});

it("keeps staff navigation scoped to the held roles", () => {
  expect(canOpen(["warehouse"], "/invoices")).toBe(false);
  expect(canOpen(["sales"], "/invoices")).toBe(true);
  expect(canOpen(["brewer"], "/orders")).toBe(false);
});

it("opens the reading form from the occupancy deep link", () => {
  const reading = readFileSync("app/(app)/cellar/[occupancyId]/reading/page.tsx", "utf8");
  expect(reading).toContain("openByDefault");
});

it("redirects the Repack bookmark to its Packaging dialog", async () => {
  const config = (await import("@/next.config")).default;
  expect(await config.redirects!()).toContainEqual({
    source: "/packaging/repack", destination: "/packaging?repack=1", permanent: false,
  });
  const page = readFileSync("app/(app)/packaging/page.tsx", "utf8");
  expect(page).toContain('autoOpen={repack === "1"}');
});

describe("where a page opens in the shell's scroll box (#2752)", () => {
  const historyEntry = (state: unknown) => ({ state, replaceState(next: unknown) { this.state = next; } });

  it("is the place saved for Back, else the top, and an address with a # target is left alone", () => {
    expect(openingScrollTop({ pageScrollTop: 700 }, "")).toBe(700);
    expect(openingScrollTop({ pageScrollTop: 0 }, "#change-plan")).toBe(0);
    expect(openingScrollTop({ __NA: true }, "")).toBe(0);
    expect(openingScrollTop(null, "")).toBe(0);
    expect(openingScrollTop(null, "#change-plan")).toBeNull();
  });

  it("is applied by the shell each time the path changes", () => {
    const props: AppShellProps = { brand: "Demo", items: [], children: "body" };
    renderToStaticMarkup(createElement(AppShell, props));
    const [{ run, deps }] = layoutEffects;
    expect(deps).toEqual(["/unmapped"]);
    const page = { scrollTop: 500 };
    const open = (state: unknown, hash = "") => {
      vi.stubGlobal("document", { getElementById: (id: string) => id === "main" ? page : null });
      vi.stubGlobal("history", { state });
      vi.stubGlobal("location", { hash });
      run();
      return page.scrollTop;
    };
    try {
      expect(open(null, "#pending-reconciliation")).toBe(500);
      expect(open(null)).toBe(0);
      expect(open({ pageScrollTop: 700 })).toBe(700);
    } finally { vi.unstubAllGlobals(); }
  });

  it("is the top after a reload, where a form says what it restored, but the saved place on the next Back", () => {
    const page = { scrollTop: 0 };
    vi.stubGlobal("document", { getElementById: () => page });
    vi.stubGlobal("history", historyEntry({ __NA: true, pageScrollTop: 700 }));
    vi.stubGlobal("location", { hash: "" });
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] });
    try {
      layoutEffects.length = 0;
      usePageScroll("/batches/batch");
      const [{ run }] = layoutEffects;
      run();
      expect(page.scrollTop).toBe(0);
      // React runs effects twice in development.
      run();
      expect(page.scrollTop).toBe(0);
      expect(history.state).toMatchObject({ __NA: true });
      history.replaceState({ pageScrollTop: 300 }, "");
      run();
      expect(page.scrollTop).toBe(300);
    } finally { vi.unstubAllGlobals(); }
  });

  describe("is saved on the history entry before the page is left, so Back opens there", () => {
    /** What a press lands on: an element inside a control with this tag. */
    class Target {
      constructor(private tag: string) {}
      closest(selector: string) { return selector.split(", ").some(part => part.split("[")[0] === this.tag) ? this : null; }
    }
    let press: (tag: string) => void;
    const placeOnBack = () => openingScrollTop(history.state, "");
    beforeEach(() => {
      let onClick: (event: { target: unknown }) => void;
      vi.stubGlobal("Element", Target);
      vi.stubGlobal("document", { getElementById: () => ({ scrollTop: 700 }), addEventListener: (_type: string, listener: typeof onClick) => { onClick = listener; } });
      vi.stubGlobal("history", historyEntry({ __NA: true }));
      pushed.mockReset();
      effects.length = 0;
      usePageScroll("/orders");
      effects.forEach(run => run());
      press = tag => onClick({ target: new Target(tag) });
      return () => vi.unstubAllGlobals();
    });

    it("by a link, but not by a click on the page itself", () => {
      press("div");
      expect(placeOnBack()).toBe(0);
      press("a");
      expect(placeOnBack()).toBe(700);
      // Next.js keeps its own marks on the entry.
      expect(history.state).toMatchObject({ __NA: true });
    });

    it("by Submit on an order's sheet, which opens Confirm through the router", () => {
      const drawn = vi.spyOn(E, "btn");
      const html = renderToStaticMarkup(createElement(OrderActionScope, null,
        createElement(LifecycleButtons, { orderId: "order", status: "draft", canSell: true, canFulfill: false })));
      const submit = drawn.mock.calls.find(([label]) => label === "Submit")![3]!;
      drawn.mockRestore();
      pushed.mockImplementation(() => { expect(placeOnBack()).toBe(700); });
      press(html.match(/<(\w+)[^>]*>Submit</)![1]);
      submit();
      expect(pushed).toHaveBeenCalledExactlyOnceWith("/orders/order/confirm");
    });

    it("by a search result, which Enter opens without a click", () => {
      renderToStaticMarkup(createElement(SearchCacheProvider, null, createElement(SearchSheet, { roles: ["admin"] })));
      pushed.mockImplementation(() => { expect(placeOnBack()).toBe(700); });
      (sheet.children as ReactElement<{ onSelect: (key: string) => void }>).props.onSelect("page:/orders");
      expect(pushed).toHaveBeenCalledExactlyOnceWith("/orders");
    });
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MeSheetActions } from "../components/mgr/me-sheet";
import { AppShell, type AppShellProps } from "@/components/mgr/app-shell";
import { canOpen } from "@/lib/mgr/nav";
import { openingScrollTop, usePageScroll } from "@/lib/mgr/page-scroll";

vi.mock("@/app/(auth)/actions", () => ({ logout: async () => {} }));
vi.mock("@/app/(auth)/masquerade/actions", () => ({ endMasquerade: async () => {} }));
vi.mock("next/navigation", () => ({ usePathname: () => "/unmapped" }));
const { layoutEffects, effects } = vi.hoisted(() => ({ layoutEffects: [] as { run: () => void; deps: unknown[] }[], effects: [] as (() => void)[] }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useLayoutEffect: (run: () => void, deps: unknown[]) => { layoutEffects.push({ run, deps }); },
  useEffect: (run: () => void) => { effects.push(run); },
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

  it("is saved on the history entry when a link is followed, and Back opens there", () => {
    class Target { constructor(private link: boolean) {} closest(selector: string) { return this.link && selector === "a[href]" ? this : null; } }
    let click: (event: { target: unknown }) => void = () => {};
    const history = { state: { __NA: true } as object, replaceState(state: object) { this.state = state; } };
    vi.stubGlobal("Element", Target);
    vi.stubGlobal("document", { getElementById: () => ({ scrollTop: 700 }), addEventListener: (_type: string, listener: typeof click) => { click = listener; } });
    vi.stubGlobal("history", history);
    try {
      effects.length = 0;
      usePageScroll("/orders");
      effects.forEach(run => run());
      click({ target: new Target(false) });
      expect(openingScrollTop(history.state, "")).toBe(0);
      click({ target: new Target(true) });
      expect(openingScrollTop(history.state, "")).toBe(700);
      // Next.js keeps its own marks on the entry.
      expect(history.state).toMatchObject({ __NA: true });
    } finally { vi.unstubAllGlobals(); }
  });
});

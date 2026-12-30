// tests/keyboard-focus.test.ts — keyboard focus in the shared shell and forms
// (#1474). A form opened from state (Tap keg) has no Radix trigger to give
// focus back to, and a form with a trigger can be opened by another control (a
// fact in Recipe's sentence), so CommandForm remembers its opener; the shell's
// first Tab stop skips the sidebar. Focus itself is DOM behavior checked by eye
// (AGENTS.md step 4); this pins the logic and the markup.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
// The sheet draws through a portal, which static markup leaves out, so this keeps the handlers RecordSheet gives it.
const recordSheet = vi.hoisted(() => ({ props: {} as { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void } }));
vi.mock("@/components/ui/sheet", async original => ({
  ...await original<object>(), SheetContent: (props: typeof recordSheet.props) => { recordSheet.props = props; return null; },
}));
import { focusOnOpen, rememberOpener, returnToOpener } from "@/components/mgr/command-form";
import { RecordSheet } from "@/components/mgr/record-sheet";
import { E } from "@/components/mgr/e";
import { AppShell, type AppShellProps } from "@/components/mgr/app-shell";
import { navFor, PORTAL_NAV, STAFF_NAV } from "@/lib/mgr/nav";

afterEach(() => vi.unstubAllGlobals());

describe("CommandForm focus return", () => {
  it("focuses the control that had focus when the form opened", () => {
    const opener = { focus: vi.fn(), isConnected: true };
    vi.stubGlobal("document", { activeElement: opener });
    const ref = { current: null };
    rememberOpener(ref);
    expect(returnToOpener(ref, false)).toBe(true);
    expect(opener.focus).toHaveBeenCalled();
    expect(ref.current).toBeNull();
  });

  it("keeps the opener and focus in the form when a resize swaps sheet for dialog", () => {
    const opener = { focus: vi.fn(), isConnected: true };
    vi.stubGlobal("document", { activeElement: opener });
    const ref = { current: null };
    rememberOpener(ref);
    expect(returnToOpener(ref, true)).toBe(true);
    vi.stubGlobal("document", { activeElement: { focus: vi.fn(), isConnected: true } });
    rememberOpener(ref);
    expect(opener.focus).not.toHaveBeenCalled();
    returnToOpener(ref, false);
    expect(opener.focus).toHaveBeenCalled();
  });

  it("says when there is no control to return to, so a form with a trigger leaves the return to that trigger", () => {
    // A fact that opened the sheet and left the page while it was open (its number was cleared).
    const gone = { focus: vi.fn(), isConnected: false };
    vi.stubGlobal("document", { activeElement: gone });
    const ref = { current: null };
    rememberOpener(ref);
    expect(returnToOpener(ref, false)).toBe(false);
    expect(gone.focus).not.toHaveBeenCalled();
    expect(ref.current).toBeNull();
    // A tap that focused nothing leaves the page body as the active element.
    const body = { focus: vi.fn(), isConnected: true };
    vi.stubGlobal("document", { activeElement: body, body });
    rememberOpener(ref);
    expect(returnToOpener(ref, false)).toBe(false);
    expect(body.focus).not.toHaveBeenCalled();
  });

  it("returns focus to the opener of a form with a trigger too, and stops Radix only when it did or there is no trigger", () => {
    const source = readFileSync("components/mgr/command-form.tsx", "utf8");
    expect(source).toMatch(/onCloseAutoFocus: \(event: Event\) => \{ if \(returnToOpener\(opener, open\) \|\| !trigger\) event\.preventDefault\(\); \}/);
    expect(source).not.toMatch(/returnFocus = trigger \?/);
  });

  it("applies to both the phone sheet and the desk dialog", () => {
    const source = readFileSync("components/mgr/command-form.tsx", "utf8");
    expect(source.match(/\{\.\.\.returnFocus\}/g)).toHaveLength(2);
  });
});

// #2724: an order, customer or brand sheet opens from a row's link, which is no Radix trigger, so closing it left
// focus on the page body and the next Tab started at the top of the page.
describe("RecordSheet focus return", () => {
  function openFrom(control: { focus: () => void; isConnected: boolean }, coarse = false) {
    vi.stubGlobal("matchMedia", () => ({ matches: coarse }));
    vi.stubGlobal("document", { activeElement: control });
    const order = { title: "Order", children: "ORD-0001" };
    renderToStaticMarkup(createElement(RecordSheet, order));
    const surface = { isConnected: true, focus: vi.fn(), querySelectorAll: () => [] };
    const event = { target: surface, preventDefault: vi.fn() } as unknown as Event;
    recordSheet.props.onOpenAutoFocus!(event);
    return { surface, event, close: () => recordSheet.props.onCloseAutoFocus?.(event) };
  }

  it("gives focus back to the row link that opened the sheet", () => {
    const link = { focus: vi.fn(), isConnected: true };
    const { surface, event, close } = openFrom(link);
    surface.isConnected = false; // the closed sheet has left the page
    close();
    expect(link.focus).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("keeps the opener while the sheet is still on the page: Strict Mode closes and reopens it as it mounts", () => {
    const link = { focus: vi.fn(), isConnected: true };
    const { surface, close } = openFrom(link);
    close();
    expect(link.focus).not.toHaveBeenCalled();
    surface.isConnected = false;
    close();
    expect(link.focus).toHaveBeenCalledOnce();
  });

  it.each([false, true])("focuses a record surface instead of an edit field (coarse pointer: %s)", coarse => {
    const { surface, event } = openFrom({ focus: vi.fn(), isConnected: true }, coarse);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(surface.focus).toHaveBeenCalledOnce();
  });

  it("focuses nothing when the row left the list while its sheet was open", () => {
    const link = { focus: vi.fn(), isConnected: false };
    const { surface, close } = openFrom(link);
    surface.isConnected = false;
    close();
    expect(link.focus).not.toHaveBeenCalled();
  });
});

// catalog-L275: Radix focused and selected a form's first field on open, which popped the
// phone keyboard over an edit sheet before anything was read.
describe("what a form focuses as it opens", () => {
  const opening = (coarse: boolean, tips: { disabled: boolean }[] = []) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: coarse && query === "(pointer: coarse)" }));
    const surface = { focus: vi.fn(), querySelectorAll: (selector: string) => selector === "button[data-help]" ? tips : [] };
    const event = { target: surface, preventDefault: vi.fn() } as unknown as Event;
    focusOnOpen(event);
    return { surface, event };
  };

  it("focuses the surface, not its first field, under a coarse pointer", () => {
    const { surface, event } = opening(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(surface.focus).toHaveBeenCalled();
  });

  it("leaves Radix to focus the first field under a mouse", () => {
    const { surface, event } = opening(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(surface.focus).not.toHaveBeenCalled();
  });

  it("holds back an ⓘ before the first field while Radix picks, so its tooltip does not open over the form", async () => {
    expect(renderToStaticMarkup(E.help("What it means"))).toMatch(/<button[^>]*data-help=/);
    const tip = { disabled: false };
    opening(false, [tip]);
    expect(tip.disabled).toBe(true);
    await Promise.resolve();
    expect(tip.disabled).toBe(false);
  });

  it("is wired into the command form", () => {
    expect(readFileSync("components/mgr/command-form.tsx", "utf8")).toContain("onOpenAutoFocus: (event: Event) => { rememberOpener(opener); focusOnOpen(event); }");
  });
});

describe.each([
  ["staff", navFor(STAFF_NAV, ["admin"])],
  ["portal", PORTAL_NAV],
] as const)("%s shell landmarks and skip link", (_audience, items) => {
  const props: AppShellProps = { brand: "Demo Brewing", items, children: "body" };
  const html = renderToStaticMarkup(createElement(AppShell, props));

  it("is the first link, ahead of the sidebar", () => {
    expect(html).toContain(">Skip to main content</a>");
    expect(html.indexOf("<a")).toBe(html.indexOf('<a href="#main"'));
  });

  it("targets focusable page content after the header controls", () => {
    expect(html).toMatch(/<div[^>]*id="main"[^>]*tabindex="-1"[^>]*data-mgr-page-scroll=""/);
    expect(html.match(/id="main"/g)).toHaveLength(1);
    expect(html.indexOf('id="main"')).toBeGreaterThan(html.indexOf("</header>"));
  });

  // Without it a hidden date input or select low on the page stretches the clipped frame around the scroll,
  // and jumping to it moves the header off screen (#2469).
  it("holds a field's hidden control inside the page scroll", () => {
    expect(html).toMatch(/<div[^>]*id="main"[^>]*class="relative /);
  });

  it("exposes the header as a banner and the sidebar menu as primary navigation", () => {
    expect(html).toMatch(/<header[^>]*role="banner"/);
    const primaryNavigation = html.match(/<nav aria-label="Primary">[\s\S]*?<\/nav>/)?.[0];
    expect(primaryNavigation).toContain(`href="${items[0].href}"`);
    expect(primaryNavigation).toContain(items[0].label);
  });
});

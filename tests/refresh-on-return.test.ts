// tests/refresh-on-return.test.ts — Today and Work refresh when their tab is looked at again
// (Weekly count too: tests/multi-role-exclusions.test.ts).
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
const effects = vi.hoisted(() => [] as (() => (() => void) | void)[]);
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useEffect: (effect: () => (() => void) | void) => effects.push(effect) }));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", name: "Brewery", roles: ["warehouse"], timeZone: "UTC" }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ userId: "actor", breweryId: "brewery", roles: ["warehouse"] }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: async () => [] }));
import { RefreshOnReturn } from "@/components/mgr/refresh-on-return";
import TodayPage from "@/app/(app)/page";
import WorkPage from "@/app/(app)/work/page";

function includesElement(value: unknown, type: unknown): boolean {
  if (Array.isArray(value)) return value.some(child => includesElement(child, type));
  if (!isValidElement(value)) return false;
  const element = value as ReactElement<{ children?: unknown }>;
  return element.type === type || includesElement(element.props.children, type);
}

afterEach(() => { effects.length = 0; router.refresh.mockReset(); vi.unstubAllGlobals(); });

it("refreshes once each time the tab becomes visible while online, and stops after leaving the page", () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const connection = { onLine: true };
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", connection);
  renderToStaticMarkup(createElement(RefreshOnReturn));
  const cleanup = effects[0]();
  const show = (state: string) => { page.visibilityState = state; page.dispatchEvent(new Event("visibilitychange")); };
  expect(router.refresh).not.toHaveBeenCalled();
  show("hidden");
  expect(router.refresh).not.toHaveBeenCalled();
  show("visible");
  expect(router.refresh).toHaveBeenCalledTimes(1);
  // Offline, a failed refresh makes Next reload the page, which would lose the list on screen.
  connection.onLine = false;
  show("visible");
  expect(router.refresh).toHaveBeenCalledTimes(1);
  connection.onLine = true;
  cleanup?.();
  show("visible");
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

describe.each([["Today", TodayPage], ["Work", WorkPage]])("%s", (_name, Page) => {
  const mounts = async (address: Record<string, string>) => includesElement(await Page({ searchParams: Promise.resolve(address) }), RefreshOnReturn);

  it("refreshes on return while only the list is open", async () => {
    expect(await mounts({})).toBe(true);
  });

  // A refresh that brings changed lines remounts the sheet's line editor, which would drop unsaved quantities.
  it("does not refresh on return while the order sheet is open", async () => {
    expect(await mounts({ order: "3f0b7c1e-5a53-4c0e-9a3b-0d6a1f4e2b11" })).toBe(false);
  });
});

// tests/refresh-on-return.test.ts — Today and Work refresh when their tab is looked at again.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
const effects = vi.hoisted(() => [] as (() => (() => void) | void)[]);
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useEffect: (effect: () => (() => void) | void) => effects.push(effect) }));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
import { RefreshOnReturn } from "@/components/mgr/refresh-on-return";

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

it.each(["app/(app)/page.tsx", "app/(app)/work/page.tsx"])("%s mounts it", path => {
  expect(readFileSync(path, "utf8")).toContain("<RefreshOnReturn />");
});

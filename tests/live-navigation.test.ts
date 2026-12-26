import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MeSheetActions } from "../components/mgr/me-sheet";
import { canOpen } from "@/lib/mgr/nav";

vi.mock("@/app/(auth)/actions", () => ({ logout: async () => {} }));
vi.mock("@/app/(auth)/masquerade/actions", () => ({ endMasquerade: async () => {} }));
vi.mock("next/navigation", () => ({ usePathname: () => "/unmapped" }));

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

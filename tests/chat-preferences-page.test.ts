import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { StaffRole } from "@/lib/commands/registry";
import { personalChatPreferences } from "./fixtures/chat";

const state = vi.hoisted(() => ({ roles: ["pricing_manager"] as StaffRole[] }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", roles: state.roles }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery", roles: state.roles }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: async () => personalChatPreferences }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({ busy: false, error: "", succeeded: undefined, run: vi.fn() }),
}));

import ChatPreferencesPage from "@/app/(app)/settings/chat/preferences/page";

it.each([
  [["pricing_manager"], false],
  [["taproom"], false],
  [["pricing_manager", "taproom"], false],
  [["pricing_manager", "sales"], true],
  [["pricing_manager", "warehouse"], true],
  [["pricing_manager", "brewer"], true],
  [["admin"], true],
] as [StaffRole[], boolean][])("shows personal quiet hours only to authorized roles %j", async (roles, allowed) => {
  state.roles = roles;
  const html = renderToStaticMarkup(await ChatPreferencesPage());
  expect(html.includes("Save my quiet hours")).toBe(allowed);
  expect(html).toContain("Brewery quiet hours");
  expect(html).toContain("Pick due");
});

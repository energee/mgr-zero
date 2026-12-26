// tests/taproom-bin-form.test.ts — Admin's Taproom bin pick on Location detail
// (app/(app)/locations/taproom-bin-form.tsx): picking a bin saves it for that
// location alone. No database: the command hook and E.pick are observed.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
const seen = vi.hoisted(() => ({ run: vi.fn(async () => true), pick: [] as unknown[] }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: seen.run }) }));
vi.mock("@/components/mgr/e", async original => {
  const { E } = await original<typeof import("@/components/mgr/e")>();
  return { E: { ...E, pick: (...args: Parameters<typeof E.pick>) => { seen.pick = args; return E.pick(...args); } } };
});
import { TaproomBinForm } from "../app/(app)/locations/taproom-bin-form";

it("saves under its own location, so an unanswered save at another taproom does not block it", () => {
  renderToStaticMarkup(createElement(TaproomBinForm, { locationId: "here", bins: [{ id: "cold", name: "Cold" }], currentId: "" }));
  (seen.pick[3] as { onChange: (value: string) => void }).onChange("cold");
  expect(seen.run).toHaveBeenCalledWith("set_taproom_bin", { locationId: "here", binId: "cold" }, undefined, { target: "here" });
});

// tests/search-openable-kinds.test.ts — search_entities only returns hits a
// role can open (#478). Each kind's href is a page whose registry reads decide
// access; a kind whose page would send the role to No access is not searched.
// Pure: canRun reads registration metadata, never Postgres.
import { describe, expect, it, vi } from "vitest";
import type { Ctx, StaffRole } from "../lib/commands/registry";
import * as registry from "../lib/commands/registry";
import { openableKinds, SEARCH_KINDS } from "../lib/commands/search";
import "../lib/commands/all";

const ctxFor = (role: StaffRole) => ({ breweryId: "11111111-1111-4111-8111-111111111111", roles: [role], userId: "22222222-2222-4222-8222-222222222222" } as unknown as Ctx);

describe("openableKinds", () => {
  it.each(["get_bin_on_hand", "list_bins"])("does not offer SKU results when the page's %s read is denied", read => {
    const canRun = registry.canRun;
    const denied = vi.spyOn(registry, "canRun").mockImplementation((ctx, name) => name !== read && canRun(ctx, name));
    try {
      expect(openableKinds(ctxFor("sales"), ["sku"])).toEqual([]);
    } finally {
      denied.mockRestore();
    }
  });
  it("admin searches every kind", () => {
    expect(openableKinds(ctxFor("admin"), [...SEARCH_KINDS])).toEqual([...SEARCH_KINDS]);
  });
  it("brewer only searches what brewer pages open", () => {
    expect(openableKinds(ctxFor("brewer"), [...SEARCH_KINDS])).toEqual(["batch", "packaging_run", "recipe", "vessel", "vendor", "material", "bin", "water_profile"]);
  });
  it("warehouse cannot open lot traces, batches, recipes, vessels, licenses or water profiles", () => {
    expect(openableKinds(ctxFor("warehouse"), [...SEARCH_KINDS])).toEqual(["sku", "order", "invoice", "customer", "po", "packaging_run", "transfer", "route", "vendor", "ship_to", "material", "keg_pool", "bin"]);
  });
  it("sales cannot open purchase orders, batches, packaging runs or cellar and material records", () => {
    expect(openableKinds(ctxFor("sales"), [...SEARCH_KINDS])).toEqual(["sku", "order", "invoice", "lot", "customer", "material_lot", "transfer", "route", "ship_to", "bin", "license"]);
  });
});

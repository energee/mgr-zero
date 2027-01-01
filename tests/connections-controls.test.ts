import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandAction } from "@/lib/commands/use-command-form";
import { PosItemControl, PosMenuControl, SquareLocationsControl, SquareSyncControls, useExactCommand, type ExactCommand } from "@/components/mgr/views/pos-controls";
import { PosItemView, PosMenuView, SquareLocationsView } from "@/components/mgr/views/pos";
import { E } from "@/components/mgr/e";

const action = vi.hoisted(() => ({
  busy: false, error: null, failure: null, succeeded: null, fieldErrors: {},
  pending: null as CommandAction["pending"], blocked: false, setError: vi.fn(),
  run: vi.fn<CommandAction["run"]>(),
}));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

function capture<T extends ReactElement>(make: () => T): T {
  let element!: T;
  function Capture() { element = make(); return element; }
  renderToStaticMarkup(createElement(Capture));
  return element;
}

beforeEach(() => {
  action.pending = null;
  action.blocked = false;
  action.run.mockReset().mockImplementation(async (_name, _input, onSuccess, options) => {
    options?.onSent?.(options.requestId ?? "new-request");
    onSuccess?.({ locations: 1, variations: 0 });
    return true;
  });
});

describe("Square reconciliation", () => {
  it("does not start a sales scan after a superseded catalog response", async () => {
    action.run.mockImplementationOnce(async (_name, _input, onSuccess) => {
      onSuccess?.({ synced: false, superseded: true, errorCode: "connection_changed" });
      return true;
    });
    const view = capture(() => SquareSyncControls());
    await view.props.onSync();
    expect(action.run.mock.calls.map(call => call[0])).toEqual(["sync_square_catalog"]);
  });

  it("keeps an empty confirmed catalog eligible for the sales scan", async () => {
    const view = capture(() => SquareSyncControls());
    await view.props.onSync();
    expect(action.run.mock.calls.map(call => call[0])).toEqual(["sync_square_catalog", "sync_square_sales"]);
  });

  it.each(["admin", "warehouse"])("starts a corrected menu publication from a fresh %s page", async role => {
    const model = { locations: [], selectedLocationId: "square-location", locationName: "Taproom", items: [], excluded: [], externalItems: [] };
    const view = capture(() => PosMenuControl({ roles: [role], model, bins: [], channels: [], targets: [] }));
    await view.props.onPublish();
    expect(action.run).toHaveBeenCalledWith("publish_pos_menu",
      { posLocationId: "square-location", retryConflict: true }, expect.any(Function),
      expect.objectContaining({ target: "menu:square-location" }));
  });

  it.each([[["admin"]], [["warehouse", "pricing_manager"]]])("saves and starts a corrected item publication from a fresh %j page", async roles => {
    const item = { brand: "Hazy", format: "Pint", sources: "Keg", serving: "16 oz", price: "$7.00", priceCents: 700, override: "", websitePublished: false, available: true };
    const view = capture(() => PosItemControl({ roles, posLocationId: "square-location", brandId: "brand", formatId: "pint", item, backHref: "/menu" })).props.children;
    await view.props.onSave("8.50");
    expect(action.run.mock.calls.map(call => call[0])).toEqual(["set_pos_price_override", "publish_pos_item"]);
    expect(action.run).toHaveBeenLastCalledWith("publish_pos_item",
      { posLocationId: "square-location", brandId: "brand", retryConflict: true }, expect.any(Function),
      expect.objectContaining({ target: "square-location:brand" }));
  });

  it.each(["publish_pos_menu", "publish_pos_item"])("replays a pre-change %s request without adding conflict confirmation", async name => {
    const input = { posLocationId: "square-location", ...(name === "publish_pos_item" ? { brandId: "brand" } : {}) };
    const target = name === "publish_pos_item" ? "square-location:brand" : "menu:square-location";
    action.pending = {
      name, input, requestId: "saved-original-request", target,
      path: "/menu", expectedContext: { actorId: "actor", breweryId: "brewery" },
    };
    action.blocked = true;
    let exact!: ExactCommand;
    function Capture() { exact = useExactCommand(target); return null; }
    renderToStaticMarkup(createElement(Capture));
    await exact.run(name, { ...input, retryConflict: true }, false, target);
    expect(action.run).toHaveBeenCalledWith(name, input, expect.any(Function),
      expect.objectContaining({ requestId: "saved-original-request", target }));
  });

  it("restores the frozen corrected publication input after a reload", async () => {
    const input = { posLocationId: "square-location", brandId: "brand", retryConflict: true };
    action.pending = {
      name: "publish_pos_item", input, requestId: "saved-corrected-request", target: "square-location:brand",
      path: "/menu/item/pint", expectedContext: { actorId: "actor", breweryId: "brewery" },
    };
    action.blocked = true;
    let exact!: ExactCommand;
    function Capture() { exact = useExactCommand("square-location:brand"); return null; }
    renderToStaticMarkup(createElement(Capture));
    await exact.run("publish_pos_item", { posLocationId: "square-location", brandId: "brand" }, false, "square-location:brand");
    expect(action.run).toHaveBeenCalledWith("publish_pos_item", input, expect.any(Function), expect.objectContaining({ requestId: "saved-corrected-request", target: "square-location:brand" }));
  });

  it("saves a menu publication under a target no location mapping request uses", async () => {
    const model = { locations: [], selectedLocationId: "square-location", locationName: "Taproom", items: [], excluded: [], externalItems: [] };
    const menu = capture(() => PosMenuControl({ roles: ["admin"], model, bins: [], channels: [], targets: [] }));
    await menu.props.onPublish();
    const locations = capture(() => SquareLocationsControl({ rows: [], locations: [], posHref: "/more/pos" }));
    await locations.props.children.props.onRetire({ externalLocationId: "square-location", name: "Taproom", mgrLocationId: "location" });
    const [publish, retire] = action.run.mock.calls.map(call => [call[0], call[3]?.target]);
    expect(publish[0]).toBe("publish_pos_menu");
    expect(retire[0]).toBe("retire_pos_location_mapping");
    expect(publish[1]).toBeTruthy();
    expect(publish[1]).not.toBe(retire[1]);
  });

  it("freezes saved publication inputs while leaving exact retry available after reload", () => {
    action.pending = {
      name: "publish_pos_item", input: { posLocationId: "square-location", brandId: "brand" }, requestId: "saved-publication",
      target: "square-location:brand", path: "/menu/item/pint", expectedContext: { actorId: "actor", breweryId: "brewery" },
    };
    action.blocked = true;
    const item = { brand: "Hazy", format: "Pint", sources: "Keg", serving: "16 oz", price: "$7.00", priceCents: 700, override: "", websitePublished: false, available: true };
    const view = capture(() => PosItemControl({ roles: ["admin"], posLocationId: "square-location", brandId: "brand", formatId: "pint", item, backHref: "/menu" })).props.children;
    expect(view.type).toBe(PosItemView);
    const html = renderToStaticMarkup(view);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save and publish/);
    expect(html).toContain("price snapshot is already frozen");
    expect(html).toMatch(/<button(?![^>]* disabled="")[^>]*>Retry exact attempt/);
    expect(html).toContain("saved-publication");
  });
});

describe("Square pricing permissions", () => {
  const item = { brand: "Hazy", format: "Pint", sources: "Keg", serving: "16 oz", price: "$7.00", priceCents: 850, override: "8.50", websitePublished: false, available: true };

  it.each<[string, number | null]>([["8.50", 850], ["", null]])("saves a pricing-only override %j without publishing", async (value, cents) => {
    const view = capture(() => PosItemControl({ roles: ["pricing_manager"], posLocationId: "L1", brandId: "brand", formatId: "pint", item, backHref: "/menu" })).props.children;
    await view.props.onSave(value);
    expect(action.run.mock.calls.map(call => call[0])).toEqual(["set_pos_price_override"]);
    expect(action.run.mock.calls[0][1]).toEqual({ posLocationId: "L1", brandId: "brand", formatId: "pint", unitPriceCents: cents });
  });

  it("lets combined Warehouse and Pricing Manager save and publish", async () => {
    const view = capture(() => PosItemControl({ roles: ["warehouse", "pricing_manager"], posLocationId: "L1", brandId: "brand", formatId: "pint", item, backHref: "/menu" })).props.children;
    await view.props.onSave("9.00");
    expect(action.run.mock.calls.map(call => call[0])).toEqual(["set_pos_price_override", "publish_pos_item"]);
  });

  it("keeps Warehouse's menu channel fixed when changing its availability bin", () => {
    const model = { locations: [], selectedLocationId: "L1", locationName: "Taproom", binId: "cold", binName: "Cold", channelId: "retail", channelName: "Retail", items: [], excluded: [], externalItems: [] };
    const onConfigure = vi.fn();
    const view = capture(() => PosMenuView({ roles: ["warehouse"], model, bins: [{ id: "cold", name: "Cold" }], onConfigure }));
    const form = view.props.children.find((child: ReactElement | false) => child && child.type === "form");
    form.props.onSubmit({ preventDefault() {} });
    expect(onConfigure).toHaveBeenCalledWith("cold", "retail");
  });
});

describe("Square mapping serialization", () => {
  const row = { externalLocationId: "square-location", mgrLocationId: "taproom", name: "Taproom" };
  const locations = [{ id: "taproom", name: "Taproom" }, { id: "warehouse", name: "Warehouse" }, { id: "other", name: "Other" }];

  it("does not send a second mapping while the first outcome is still pending", async () => {
    const { promise: pending, resolve: finish } = Promise.withResolvers<boolean>();
    const onSave = vi.fn(() => pending);
    const pick = vi.spyOn(E, "pick");
    try {
      renderToStaticMarkup(createElement(SquareLocationsView, { rows: [row], locations, onSave }));
      const change = pick.mock.calls.at(-1)![3]!.onChange!;
      change("warehouse");
      change("other");
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(row, "warehouse");
      finish(true);
      await pending;
    } finally { pick.mockRestore(); }
  });

  it("withholds every variation picker while another mapping is saving", () => {
    const onMap = vi.fn(async () => true);
    const pick = vi.spyOn(E, "pick");
    try {
      const variation = { externalItemId: "item", externalVariationId: "variation", label: "House pint", disposition: "queued" as const, target: "" };
      renderToStaticMarkup(createElement(PosMenuView, { roles: ["admin"],
        model: { locations: [], selectedLocationId: "square-location", locationName: "Taproom", binName: "Cold", channelName: "Taproom", items: [], excluded: [], externalItems: [variation, { ...variation, externalVariationId: "second" }] },
        busy: true, savingKey: "item:variation", onMap,
      }));
      expect(pick.mock.calls).toHaveLength(4);
      for (const call of pick.mock.calls) {
        expect(call[3]?.disabled).toBe(true);
        call[3]?.onChange?.("ignore");
      }
      expect(onMap).not.toHaveBeenCalled();
    } finally { pick.mockRestore(); }
  });
});

// tests/brand-labels-view.test.ts — the Labels row on a beer's Catalog page
// (lib/mgr/brand-view.ts, components/mgr/views/brand.tsx): no row, "Not
// tracked" with Track labels, or the tracked label's stock linking to
// Materials. No database: the label read is a get_brand_label result built by
// hand. The button (app/(app)/catalog/brands/[id]/track-labels-button.tsx)
// renders with its command hook and E.act observed, so its recovery target and
// click are checked.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const { action, acts } = vi.hoisted(() => ({
  action: { busy: false, error: null, run: vi.fn() },
  acts: [] as unknown[][],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("@/components/mgr/e", async (original) => {
  const { E } = await original<typeof import("@/components/mgr/e")>();
  return { E: { ...E, act: (...args: Parameters<typeof E.act>) => { acts.push(args); return E.act(...args); } } };
});
import { TrackLabelsButton } from "../app/(app)/catalog/brands/[id]/track-labels-button";
import { BrandView } from "../components/mgr/views/brand";
import { toBrandViewProps, type BrandSnapshot } from "../lib/mgr/brand-view";
import { brandHazy } from "./fixtures/catalog";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const text = (html: string) => html.replace(/<[^>]+>/g, "");
const NOT_TRACKED = "Not tracked. A scheduled can run starts it.";

function brandHtml(label: BrandSnapshot["label"], labelAction?: ReactNode) {
  return htmlOf(createElement(BrandView, { model: toBrandViewProps({ ...brandHazy, label }), labelAction }));
}

describe("the Labels row", () => {
  it("is not drawn when the beer cannot be tracked, or when the label was not read", () => {
    for (const html of [brandHtml({ label: null, canTrackLabels: false }), brandHtml(undefined)]) {
      expect(text(html)).not.toContain("Labels");
      expect(text(html)).not.toContain("Track labels");
    }
  });

  it("says Not tracked with Track labels for a member who can order", () => {
    const html = brandHtml({ label: null, canTrackLabels: true }, createElement("button", null, "Track labels live"));
    expect(text(html)).toContain("Labels");
    expect(text(html)).toContain(NOT_TRACKED);
    expect(text(html)).toContain("Track labels live");
  });

  it("says Not tracked with no action for a member who cannot order", () => {
    const html = brandHtml({ label: null, canTrackLabels: true }, null);
    expect(text(html)).toContain(NOT_TRACKED);
    expect(text(html)).not.toContain("Track labels");
  });

  it("gives a tracked label's stock and opens it on Materials", () => {
    const html = brandHtml({ label: { materialId: "m-1", name: "Label · Lantern", onHand: 4000, onOrder: 3264 }, canTrackLabels: false });
    expect(text(html)).toContain("4,000 on hand · 3,264 on order");
    expect(html).toContain(`href="/materials?q=${encodeURIComponent("Label · Lantern")}"`);
    expect(text(html)).not.toContain(NOT_TRACKED);
    expect(text(html)).not.toContain("Track labels");
  });
});

describe("Track labels", () => {
  it("tracks the beer under its own recovery target", () => {
    const html = htmlOf(createElement(TrackLabelsButton, { brandId: "brand-1" }));
    expect(text(html)).toContain("Track labels");
    const onClick = acts.at(-1)![3] as () => void;
    onClick();
    expect(action.run).toHaveBeenCalledWith("track_brand_labels", { brandId: "brand-1" }, expect.any(Function), { target: "track-labels:brand-1" });
  });
});

// The per-page "?" map and the structural inventory used by documentation audits.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GUIDE_ANCHORS, guideHrefFor } from "@/lib/mgr/guide-anchors";
import { guideCoverage } from "../scripts/guide-coverage";

describe("guide anchors", () => {
  it("names only headings that exist in the guide", () => {
    for (const href of Object.values(GUIDE_ANCHORS)) {
      const [guide, anchor] = href.split("#");
      const mdx = readFileSync(`content${guide}.mdx`, "utf8");
      expect(mdx, href).toMatch(new RegExp(`^#{1,6} .+ \\[#${anchor}\\]$`, "m"));
    }
  });

  it("preserves the published integration sections and their recovery guidance", () => {
    const mdx = readFileSync("content/docs/integrations.mdx", "utf8");
    const anchors = [
      "quickbooks-online", "square", "slack",
      "screen-pushed-invoice", "screen-payment", "screen-credit-memo", "screen-push-rejected", "screen-square-sales-receipt",
      "screen-taproom-sale", "screen-refund", "screen-item-library", "screen-published-item", "screen-retired-item",
      "screen-link-identity", "screen-personal-queue", "screen-personal-dm", "screen-team-digest",
      "screen-notification-preferences", "screen-fermentation-reading-form", "screen-order-confirmation-form",
    ];
    for (const anchor of anchors) expect(mdx, anchor).toContain(`[#${anchor}]`);
    for (const href of mdx.matchAll(/\]\(\/docs\/([a-z-]+)#([a-z0-9-]+)\)/g)) {
      expect(readFileSync(`content/docs/${href[1]}.mdx`, "utf8"), href[0]).toContain(`[#${href[2]}]`);
    }
  });

  it("inventories real nested staff and portal pages in route order", () => {
    const coverage = guideCoverage();
    expect(coverage.map((entry) => entry.route)).toEqual(coverage.map((entry) => entry.route).sort());
    expect(coverage).toContainEqual({ route: "/orders/[id]/pick", href: "/docs/staff-guide#order-actions", covered: true });
    expect(coverage).toContainEqual({ route: "/portal/invoices/[id]", href: "/docs/portal-guide#invoices", covered: true });
    expect(coverage.some((entry) => entry.route === "/portal/invoices/[id]/pay")).toBe(false);
  });

  it("picks the most specific entry, and a detail page inherits its area", () => {
    expect(guideHrefFor("/")).toBe("/docs/staff-guide#navigation");
    expect(guideHrefFor("/orders/abc")).toBe("/docs/staff-guide#orders");
    expect(guideHrefFor("/orders/abc/pick")).toBe("/docs/staff-guide#order-actions");
    expect(guideHrefFor("/orders/changes")).toBe("/docs/staff-guide#changes-after-confirm");
    expect(guideHrefFor("/pick")).toBe("/docs/staff-guide#pick-sheet");
    expect(guideHrefFor("/beer")).toBe("/docs/staff-guide#navigation");
    expect(guideHrefFor("/catalog")).toBe("/docs/staff-guide#catalog");
    expect(guideHrefFor("/settings/team")).toBe("/docs/staff-guide#team");
    expect(guideHrefFor("/settings")).toBe("/docs/staff-guide#settings");
    expect(guideHrefFor("/portal/orders/abc")).toBe("/docs/portal-guide#orders");
    expect(guideHrefFor("/portal/pre-order")).toBe("/docs/portal-guide#pre-order");
    expect(guideHrefFor("/planning")).toBe("/docs/staff-guide#planning");
    expect(guideHrefFor("/ordersX")).toBeUndefined();
    expect(guideHrefFor("/docs/integrations")).toBeUndefined();
  });

  it.each([
    ["/settings/accounting", "accounting"],
    ["/settings/accounting/mappings", "accounting"],
    ["/settings/chat", "admin-chat"],
    ["/settings/chat/health", "admin-chat"],
    ["/settings/chat/disconnect", "admin-chat"],
    ["/settings/chat/preferences", "slack"],
    ["/settings/pos", "pos"],
    ["/settings/pos/locations", "pos"],
    ["/settings/pos/sales/abc", "square-sale-status"],
  ])("opens the integration help for %s", (path, anchor) => {
    expect(guideHrefFor(path)).toBe(`/docs/staff-guide#${anchor}`);
  });
});

describe("guide coverage inventory", () => {
  let root: string;

  function fixture(path: string, text = ""): void {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mgr-guide-coverage-"));
    mkdirSync(join(root, "app/(app)"), { recursive: true });
    mkdirSync(join(root, "app/(portal)"), { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("discovers only pages, strips route groups and slots, and preserves dynamic routes", () => {
    fixture("app/(app)/(staff)/page.tsx");
    fixture("app/(app)/(staff)/orders/[orderId]/page.tsx");
    fixture("app/(app)/(staff)/orders/[orderId]/pick/page.tsx");
    fixture("app/(app)/(staff)/orders/[[...filters]]/page.jsx");
    fixture("app/(app)/(staff)/orders/@summary/[orderId]/page.tsx");
    fixture("app/(app)/(staff)/orders/_draft/page.tsx");
    fixture("app/(app)/layouts-only/layout.tsx");
    fixture("app/(app)/form-only/form.tsx");
    fixture("app/(app)/orders/submit/route.ts");
    fixture("app/(portal)/portal/(buyer)/orders/[id]/page.js");
    fixture("app/(portal)/portal/[...missing]/page.tsx");
    fixture("app/(app)/[...missing]/page.tsx");
    fixture("content/docs/staff-guide.mdx", "# Navigation [#navigation]\n## Orders [#orders]\n### Order actions [#order-actions]\n");
    fixture("content/docs/portal-guide.mdx", "## Shop [#shop]\n## Orders [#orders]\n");

    expect(guideCoverage(root)).toEqual([
      { route: "/", href: "/docs/staff-guide#navigation", covered: true },
      { route: "/orders/[[...filters]]", href: "/docs/staff-guide#orders", covered: true },
      { route: "/orders/[orderId]", href: "/docs/staff-guide#orders", covered: true },
      { route: "/orders/[orderId]/pick", href: "/docs/staff-guide#order-actions", covered: true },
      { route: "/portal/orders/[id]", href: "/docs/portal-guide#orders", covered: true },
    ]);
  });

  it("reports unmapped routes and mapped links whose guide is missing", () => {
    fixture("app/(app)/undocumented/page.tsx");
    fixture("app/(app)/orders/page.tsx");
    fixture("app/(portal)/portal/invoices/[id]/page.tsx");

    expect(guideCoverage(root)).toEqual([
      { route: "/orders", href: "/docs/staff-guide#orders", covered: false },
      { route: "/portal/invoices/[id]", href: "/docs/portal-guide#invoices", covered: false },
      { route: "/undocumented", href: undefined, covered: false },
    ]);
  });

  it("requires the exact stable heading ID in the linked guide, not prose, comments or examples", () => {
    fixture("app/(app)/orders/page.tsx");
    fixture("app/(portal)/portal/orders/page.tsx");
    fixture("content/docs/staff-guide.mdx", [
      "---",
      "example: |",
      "  ## Orders [#orders]",
      "---",
      "See [#orders] for help.",
      "## Orders without a stable ID",
      "## Another section [#orders-extra]",
      "> ## Quoted heading [#orders]",
      "    ## Indented code [#orders]",
      "<!--",
      "## Commented heading [#orders]",
      "-->",
      "{/*",
      "## MDX comment [#orders]",
      "*/}",
      "```md",
      "## Example [#orders]",
      "````",
      "~~~md",
      "## Another example [#orders]",
      "~~~",
    ].join("\n"));
    fixture("content/docs/portal-guide.mdx", "## Real portal heading [#orders]\n");

    expect(guideCoverage(root)).toEqual([
      { route: "/orders", href: "/docs/staff-guide#orders", covered: false },
      { route: "/portal/orders", href: "/docs/portal-guide#orders", covered: true },
    ]);
  });

  it("rereads updated headings rather than retaining stale coverage", () => {
    fixture("app/(app)/orders/page.tsx");
    fixture("content/docs/staff-guide.mdx", "## Orders [#orders]");
    expect(guideCoverage(root)[0].covered).toBe(true);
    fixture("content/docs/staff-guide.mdx", "## Replaced [#other]");
    expect(guideCoverage(root)[0].covered).toBe(false);
  });
});

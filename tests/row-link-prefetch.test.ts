// Pins the #1606 rule: a row link that names a record is not prefetched, so a
// visible row runs no record read; links without a record id keep Next's default.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";

const ID = "53d50a9f-2c04-4cdc-a90c-f58718605d7a";

describe("rowLinkPrefetch", () => {
  it.each([
    `/orders/${ID}`,
    `/orders/${ID}/ship`,
    `/routes/${ID}`,
    `/portal?reorder=${ID}`,
    `/orders?order=${ID}`,
    `/cellar/vessels/${ID}`,
  ])("does not prefetch the record link %s", (href) => {
    expect(rowLinkPrefetch(href)).toBe(false);
  });

  it.each(["/", "/work", "/pick", "/orders", "/settings/water", "/compliance/2026-09", "#"])(
    "keeps the default for %s, which names no record",
    (href) => {
      expect(rowLinkPrefetch(href)).toBeUndefined();
    },
  );

  it.each([
    "components/mgr/e.tsx",
    "components/mgr/views/record-table.tsx",
    "components/mgr/views/portal-orders.tsx",
    "components/mgr/views/lot-trace.tsx",
    "components/mgr/order-sheet-link.tsx",
  ])("%s passes its row links through the rule", (file) => {
    expect(readFileSync(file, "utf8")).toContain("prefetch={rowLinkPrefetch(");
  });

  // docs/plans/hosted-latency.md F4: a vessel tile's link had no rule, so
  // opening Cellar requested every vessel page.
  it("every link E draws goes through the rule", () => {
    const links = readFileSync("components/mgr/e.tsx", "utf8").split("\n").filter(line => line.includes("<Link "));
    expect(links.filter(line => !line.includes("prefetch={rowLinkPrefetch("))).toEqual([]);
  });

  // docs/plans/hosted-latency.md, decision D1, undone on 2026-12-15 as a
  // precaution. With these links set to prefetch={false}, Packaging took 2.9
  // to 4.5 s to load three times on Production, soon after new builds went
  // live; the cause is not established. Turning prefetch off again is the
  // owner's decision, and this test is changed with it. The tab bar's links
  // are navigation too: on a phone the Work strip stands in for the sidebar's
  // list of the same pages (#1513).
  it.each(["components/mgr/app-shell.tsx", "components/mgr/qty.tsx"])("no navigation link %s draws turns prefetch off", (file) => {
    const links = readFileSync(file, "utf8").split("<Link").slice(1);
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter(link => /^[^>]*\bprefetch=\{false\}/.test(link))).toEqual([]);
  });
});

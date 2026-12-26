// Pins the #1606 rule: a row link that names a record is not prefetched, so a
// visible row runs no record read; links without a record id keep Next's default.
import { readFileSync } from "node:fs";
import Link from "next/link";
import { describe, expect, it } from "vitest";
import { E } from "@/components/mgr/e";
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

  // A bare <Link> around E.nav skips the rule, so each customer row in view read its customer.
  it.each(["components/mgr/views/keg-fleet.tsx", "app/(app)/kegs/customers/[customerId]/page.tsx"])("%s leaves its row links to E.nav", (file) => {
    expect(readFileSync(file, "utf8")).not.toContain("<Link");
  });

  it("E.link opens a page in place and leaves a jump on the same page to the browser", () => {
    expect(E.link("Batch", `/batches/${ID}`)).toMatchObject({ type: Link, props: { href: `/batches/${ID}`, prefetch: false } });
    for (const jump of [E.link("Enter a lot code", "#receipt-1-lot"), E.link("Edit pours")]) expect(jump.type).toBe("a");
  });

  // docs/plans/hosted-latency.md F5, decision D1: no staff route has a loading
  // boundary, so a prefetch brings back nothing a click can use. The shell's
  // links are on every page, so each one asked the server twice per page load.
  // The tab bar's links are navigation too: on a phone the Work strip stands
  // in for the sidebar's list of the same pages (#1513).
  it.each(["components/mgr/app-shell.tsx", "components/mgr/qty.tsx"])("no navigation link %s draws is prefetched", (file) => {
    const links = readFileSync(file, "utf8").split("<Link").slice(1);
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter(link => !/^[^>]*\bprefetch=\{false\}/.test(link))).toEqual([]);
  });
});

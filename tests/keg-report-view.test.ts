// tests/keg-report-view.test.ts — get_keg_report → Keg report view-model (issue #278).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KegReportView } from "@/components/mgr/views/keg-report";
import { toKegReportViewProps } from "@/lib/mgr/keg-report-view";

const report = {
  fleet: { out: 142, total: 203, utilization: 142 / 203 },
  bySize: [{ pool_id: "p", pool_name: "Owned", keg_size: "sixth_bbl", out: 18, total: 36 }],
  aging: [{ bucket: "0-30", kegs: 96, deposit_cents: 288000 }, { bucket: "90+", kegs: 9, deposit_cents: 27000 }],
  customers: [{ customer_id: "c", name: "Ridgeline Tap Room", over_90: 9, oldest_at: "2026-05-12T16:00:00+00:00" }],
  mismatches: [],
  shortages: [],
  activePools: 1,
};

describe("toKegReportViewProps", () => {
  it("prints utilization, buckets, customers and sizes the way the inventory draws them", () => {
    const m = toKegReportViewProps(report, "America/New_York");
    expect(m.headline).toEqual(["70%", "142 of 203 kegs out"]);
    expect(m.aging).toEqual([["0–30 days", "96", "$2,880.00"], ["Over 90 days", "9", "$270.00"]]);
    expect(m.customers).toEqual([{ key: "c", href: undefined, title: "Ridgeline Tap Room", detail: "9 over 90 days · oldest shipped May 12, 2026", overdue: true }]);
    expect(toKegReportViewProps(report, "America/New_York", "/kegs").customers[0].href).toBe("/kegs/customers/c");
    expect(m.sizes).toEqual([{ key: "p-sixth_bbl", title: "Owned ⅙ bbl", detail: "18 of 36 out", trailing: "50% utilized" }]);
    expect(m.empty).toBeUndefined();
  });
  it("flags every shell shortage and avoids misleading utilization across sizes", () => {
    const model = toKegReportViewProps({ ...report,
      fleet: { out: 6, total: 20, utilization: 0.3 },
      bySize: [{ ...report.bySize[0], out: 6, total: 0 }, { ...report.bySize[0], keg_size: "half_bbl", out: 0, total: 20 }],
      shortages: ["Main", "Annex"].map(location => ({ location, pool: "Owned", keg_size: "sixth_bbl", short: 3 })),
    }, "UTC", "/kegs");
    const html = renderToStaticMarkup(createElement(KegReportView, { model }));
    expect(html).toContain("Owned ⅙ bbl · Main: 3 kegs short");
    expect(html).toContain("Owned ⅙ bbl · Annex: 3 kegs short");
    expect(html).toContain('href="/kegs?recordEvent=1"');
    expect(html).toContain("6 out · fleet not recorded");
    expect(html).toContain("0 of 20 out");
    expect(html).not.toMatch(/6 of 0|30%|— utilized/);
  });
  it("also suppresses impossible percentages when some acquisitions were recorded", () => {
    const model = toKegReportViewProps({ ...report, bySize: [{ ...report.bySize[0], out: 6, total: 2 }] }, "UTC", "/kegs");
    expect(model.sizes[0].detail).toBe("6 out · fleet not recorded");
    expect(model.sizes[0].trailing).toBeUndefined();
  });
  it("lists each deposit mismatch as a flagged row opening that customer's balance (#577)", () => {
    const mismatches = [{ customer_id: "c", name: "Al’s Bar", pool_id: "p", pool_name: "Owned", keg_size: "half_bbl", kegs_out: 3, kegs_on_deposit: 2 }];
    expect(toKegReportViewProps({ ...report, mismatches }, "America/New_York").mismatches).toEqual([
      { key: "c-p-half_bbl", href: undefined, title: "Al’s Bar", detail: "Owned ½ bbl · 3 out · 2 on deposit" },
    ]);
    expect(toKegReportViewProps({ ...report, mismatches }, "America/New_York", "/kegs").mismatches[0].href).toBe("/kegs/customers/c");
  });
  it("customer and mismatch rows are row links to the balance, not an Open balance verb (#1026)", () => {
    const mismatches = [{ customer_id: "m", name: "Al’s Bar", pool_id: "p", pool_name: "Owned", keg_size: "half_bbl", kegs_out: 3, kegs_on_deposit: 2 }];
    const model = toKegReportViewProps({ ...report, mismatches }, "America/New_York", "/kegs");
    const html = renderToStaticMarkup(createElement(KegReportView, { model }));
    expect(html).toMatch(/<a[^>]*href="\/kegs\/customers\/c"[^>]*>(?:(?!<\/a>)[\s\S])*Ridgeline Tap Room/);
    expect(html).toMatch(/<a[^>]*href="\/kegs\/customers\/m"[^>]*>(?:(?!<\/a>)[\s\S])*Al’s Bar/);
    expect(html).not.toMatch(/Open balance/);
  });
  it("no pool at all is the add-a-pool empty state", () => {
    const m = toKegReportViewProps({ fleet: { out: 0, total: 0, utilization: null }, bySize: [], aging: [], customers: [], mismatches: [], shortages: [], activePools: 0 }, "America/New_York");
    expect(m.headline).toEqual(["—", "0 of 0 kegs out"]);
    expect(m.empty).toEqual({ title: "No keg pools", action: "Open Keg fleet" });
  });
  it("a pool with no kegs acquired says to record them, not that no pool exists (#988)", () => {
    const m = toKegReportViewProps({ fleet: { out: 0, total: 0, utilization: null }, bySize: [], aging: [], customers: [], mismatches: [], shortages: [], activePools: 1 }, "America/New_York");
    expect(m.empty).toEqual({ title: "No kegs recorded yet", action: "Record keg event" });
  });
  it("with a pool in service, the empty state's action opens Record keg event on Keg fleet (#1517)", () => {
    const model = toKegReportViewProps({ fleet: { out: 0, total: 0, utilization: null }, bySize: [], aging: [], customers: [], mismatches: [], shortages: [], activePools: 1 }, "America/New_York", "/kegs");
    const html = renderToStaticMarkup(createElement(KegReportView, { model }));
    expect(html).toMatch(/<a[^>]*href="\/kegs\?recordEvent=1"[^>]*>(?:(?!<\/a>)[\s\S])*Record keg event/);
  });
  it("the empty state's action opens Keg fleet, where pools are added and kegs recorded (#1119)", () => {
    const model = toKegReportViewProps({ fleet: { out: 0, total: 0, utilization: null }, bySize: [], aging: [], customers: [], mismatches: [], shortages: [], activePools: 0 }, "America/New_York", "/kegs");
    const html = renderToStaticMarkup(createElement(KegReportView, { model }));
    expect(html).toMatch(/<a[^>]*href="\/kegs"[^>]*>(?:(?!<\/a>)[\s\S])*Open Keg fleet/);
  });
  it("a customer with nothing over 90 days still lists with the oldest date", () => {
    const m = toKegReportViewProps({ ...report, customers: [{ customer_id: "c", name: "Al’s", over_90: 0, oldest_at: "2026-09-01T00:00:00+00:00" }] }, "America/New_York");
    // Midnight UTC is 8 PM the evening before in New York: the brewery's day, not the UTC prefix (#442).
    expect(m.customers[0]).toMatchObject({ detail: "none over 90 days · oldest shipped Aug 31, 2026", overdue: false });
  });
});

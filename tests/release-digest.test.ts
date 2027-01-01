// tests/release-digest.test.ts — the weekly release digest's wording
// (docs/plans/release-pool-and-ceilings.md, stage 3): one email per portal user
// with new releases, limits about to lift and beer open to everyone, nothing
// for a user with none of those, and a job route that only its secret opens.
import { describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database";
import { queueReleaseDigests } from "@/lib/email/digest";
import { buildReleaseDigests, type DigestRow } from "../lib/mgr/release-digest";
import { fitSuggestions, type ShopCatalogItem } from "../lib/mgr/shop-view";

const row = (over: Partial<DigestRow> = {}): DigestRow => ({
  brewery_id: "b1", brewery_name: "Demo Brewing", customer_id: "c1", customer_name: "Demo Bar", user_id: "u1", digest_week: "2026-11-23", today: "2026-11-23", lift_days: 14,
  brand: "Animal #34", package: "Sixtel", release_id: "r1", batch_id: "batch-1", sku_id: "s1", ships_from: "2026-12-16", orders_close_on: "2026-12-09",
  new_this_week: true, badge: "in", bbl_per_unit: 0.1, limit_left_bbl: null, limit_lifts_on: null, suggested_qty: null, ...over,
});

describe("release digest", () => {
  it("leads with new beers: their packages, the buyer's usual order and their limit", () => {
    const [digest] = buildReleaseDigests([
      row({ suggested_qty: 4, limit_left_bbl: 2.3, limit_lifts_on: "2026-12-02" }),
      row({ package: "Case", release_id: "r2", sku_id: "s2", suggested_qty: 10, limit_left_bbl: 2.3, limit_lifts_on: "2026-12-02" }),
      row({ package: "Half", release_id: "r3", sku_id: "s3", badge: "out", limit_left_bbl: 2.3, limit_lifts_on: "2026-12-02" }),
    ], "https://mgr.test");
    expect(digest).toMatchObject({ breweryId: "b1", customerId: "c1", userId: "u1", week: "2026-11-23", subject: "Demo Brewing: 1 new beer to pre-order for Demo Bar" });
    expect(digest.text).toBe([
      "Pre-orders from Demo Brewing for Demo Bar", "",
      "NEW THIS WEEK",
      "Animal #34 · ships Dec 16, 2026 · order by Dec 9, 2026",
      // The sold-out half is left off.
      "  Sixtel, Case",
      "  Your usual: 4 × Sixtel, 10 × Case",
      "  You can order 2.3 bbl more of this batch until Dec 2.",
      "",
      "Pre-order may round quantities up to full pallet layers and adjust them based on current availability and what’s in your cart.",
      "Review suggested order: https://mgr.test/portal/pre-order?suggested=1",
    ].join("\n"));
  });

  it.each([
    row(),
    row({ suggested_qty: 4, limit_left_bbl: 0, limit_lifts_on: "2026-12-02" }),
    row({ new_this_week: false, ships_from: "2026-12-02", suggested_qty: 10 }),
  ])("uses a neutral link when no quantities are shown (suggested: $suggested_qty)", (beer) => {
    const [digest] = buildReleaseDigests([beer], "https://mgr.test");
    expect(digest.text).not.toContain("Your usual");
    expect(digest.text).not.toContain("pallet layers");
    expect(digest.text).toContain("View pre-orders: https://mgr.test/portal/pre-order?suggested=1");
  });

  it("holds the usual quantities to the buyer's limit on the batch", () => {
    const [digest] = buildReleaseDigests([
      row({ bbl_per_unit: 0.5, suggested_qty: 6, limit_left_bbl: 2.2, limit_lifts_on: "2026-12-02" }),
      row({ package: "Case", release_id: "r2", sku_id: "s2", suggested_qty: 10, limit_left_bbl: 2.2, limit_lifts_on: "2026-12-02" }),
    ], "https://mgr.test");
    // 2.2 bbl: four half-barrel units, then two 0.1 bbl cases from what is left.
    expect(digest.text).toContain("Your usual: 4 × Sixtel, 2 × Case");
  });

  it("shares the limit between a batch's two ship dates, and keeps two batches on one date apart", () => {
    const capped = { bbl_per_unit: 0.5, limit_left_bbl: 2, limit_lifts_on: "2026-12-02" };
    const [slipped] = buildReleaseDigests([
      row({ ...capped, suggested_qty: 3 }),
      row({ ...capped, package: "Case", release_id: "r2", sku_id: "s2", bbl_per_unit: 0.1, suggested_qty: 20, ships_from: "2026-12-23" }),
    ], "https://mgr.test");
    // 2 bbl: three half-barrel units on the first date leave five 0.1 bbl cases for the second.
    expect(slipped.text.match(/Your usual: .*/g)).toEqual(["Your usual: 3 × Sixtel", "Your usual: 5 × Case"]);
    const [brews] = buildReleaseDigests([row(capped), row({ ...capped, release_id: "r2", batch_id: "batch-2", limit_left_bbl: 1 })], "https://mgr.test");
    expect(brews.text.match(/You can order .*? bbl/g)).toEqual(["You can order 2 bbl", "You can order 1 bbl"]);
  });

  describe("against Pre-order, which suggests from the same rows", () => {
    const keg = { package: "Keg", release_id: "r1", sku_id: "s1", bbl_per_unit: 0.5, limit_left_bbl: 2, limit_lifts_on: "2026-12-02" };
    const cases = { ...keg, package: "Case", release_id: "r2", sku_id: "s2", bbl_per_unit: 0.1, suggested_qty: 20, ships_from: "2026-12-23" };
    const usual = (rows: DigestRow[]) => buildReleaseDigests(rows, "https://mgr.test")[0].text.match(/(?<=Your usual: ).*/g) ?? [];
    /** What Pre-order fills in from the same releases when each ship date's suggestion is accepted in turn, worded as the email words it. */
    const page = (rows: DigestRow[]) => {
      const catalog = rows.map((r): ShopCatalogItem => ({ skuId: r.sku_id, name: r.package, product: r.brand, unitPriceCents: 100, badge: null, qty: 0,
        releases: [{ releaseId: r.release_id, shipsFrom: r.ships_from, ordersCloseOn: null, badge: "in", fromBatch: true, batchId: r.batch_id, bblPerUnit: r.bbl_per_unit, limitLeftBbl: r.limit_left_bbl }] }));
      // portal_suggested_order lists by ship date, then release id.
      const suggested = rows.toSorted((a, b) => a.ships_from.localeCompare(b.ships_from) || a.release_id.localeCompare(b.release_id))
        .map((r) => ({ releaseId: r.release_id, skuId: r.sku_id, qty: r.suggested_qty! }));
      for (const date of new Set(rows.map((r) => r.ships_from).toSorted())) {
        for (const s of fitSuggestions(suggested, catalog)) {
          const item = catalog.find((i) => i.skuId === s.skuId)!;
          if (item.releases![0].shipsFrom === date) item.qty = s.qty;
        }
      }
      return catalog.filter((i) => i.qty > 0).map((i) => `${i.qty} × ${i.name}`);
    };

    it.each([
      ["two dates of one batch share its limit", [row({ ...keg, suggested_qty: 3 }), row(cases)], ["3 × Keg", "5 × Case"]],
      ["a date whose limit has lifted is not cut, and its order counts against the other", [row({ ...keg, suggested_qty: 5, limit_left_bbl: null, limit_lifts_on: null }), row(cases)], ["5 × Keg"]],
      ["a lifted date leaves the rest of the limit", [row({ ...keg, suggested_qty: 3, limit_left_bbl: null, limit_lifts_on: null }), row(cases)], ["3 × Keg", "5 × Case"]],
      ["on one date the first release takes its turn first, however the rows are sorted", [row({ ...cases, ships_from: "2026-12-16" }), row({ ...keg, suggested_qty: 3 })], ["3 × Keg", "5 × Case"]],
    ])("%s", (_, rows, expected) => {
      expect(page(rows).toSorted()).toEqual(expected.toSorted());
      expect(usual(rows).flatMap((line) => line.split(", ")).toSorted()).toEqual(expected.toSorted());
    });

    it("gives new beer its usual quantity when an older date of the batch is not in the email", () => {
      expect(usual([row({ ...keg, suggested_qty: 4, new_this_week: false }), row(cases)])).toEqual(["20 × Case"]);
    });
  });

  it("keeps a usual order of sixtels that fills the limit exactly (#2701)", () => {
    const [digest] = buildReleaseDigests([row({ bbl_per_unit: 0.16666667, suggested_qty: 6, limit_left_bbl: 1, limit_lifts_on: "2026-12-02" })], "https://mgr.test");
    expect(digest.text).toContain("Your usual: 6 × Sixtel");
    // 31 cases of 0.09677419 bbl leave a hair of a 3 bbl limit, which is nothing to order.
    const [filled] = buildReleaseDigests([row({ bbl_per_unit: 0.09677419, limit_left_bbl: 3 - 31 * 0.09677419, limit_lifts_on: "2026-12-02" })], "https://mgr.test");
    expect(filled.text).toContain("You have reached your limit on this batch");
  });

  it("names limits that lift within a week, and beer past its lift date as open to everyone", () => {
    const [digest] = buildReleaseDigests([
      // The limit lifts in five days.
      row({ brand: "Reptile #7", ships_from: "2026-12-12", orders_close_on: null, new_this_week: false, limit_left_bbl: 0, limit_lifts_on: "2026-11-28" }),
      // Ships in nine days: past the 14-day lift, so no limit applies.
      row({ brand: "Priam", ships_from: "2026-12-02", orders_close_on: "2026-11-25", new_this_week: false }),
      // An older release still under its limit, not lifting this week: not mentioned.
      row({ brand: "Akko", ships_from: "2026-12-30", new_this_week: false, limit_left_bbl: 3, limit_lifts_on: "2026-12-16" }),
    ], "https://mgr.test");
    expect(digest.subject).toBe("Demo Brewing: pre-orders open this week for Demo Bar");
    expect(digest.text).toContain("LIMITS LIFTING SOON\nReptile #7 · ships Dec 12, 2026: the limit lifts Nov 28. You have reached your limit on this batch until Nov 28.");
    expect(digest.text).toContain("OPEN TO EVERYONE\nPriam · ships Dec 2, 2026 · order by Nov 25, 2026");
    expect(digest.text).not.toContain("NEW THIS WEEK");
    expect(digest.text).not.toContain("Akko");
  });

  it("tells a buyer with two accounts which one each digest is for", () => {
    const digests = buildReleaseDigests([row(), row({ customer_id: "c2", customer_name: "Demo Cafe" })], "https://mgr.test");
    expect(digests.map((d) => [d.subject, d.text.split("\n")[0]])).toEqual([
      ["Demo Brewing: 1 new beer to pre-order for Demo Bar", "Pre-orders from Demo Brewing for Demo Bar"],
      ["Demo Brewing: 1 new beer to pre-order for Demo Cafe", "Pre-orders from Demo Brewing for Demo Cafe"],
    ]);
  });

  it("keeps a customer name with a line break on one subject line", () => {
    expect(buildReleaseDigests([row({ customer_name: "Demo Bar\n(Main St)" })], "https://mgr.test")[0]!.subject).toBe("Demo Brewing: 1 new beer to pre-order for Demo Bar (Main St)");
  });

  it("writes one email per portal user and none for a user with nothing to read", () => {
    const digests = buildReleaseDigests([
      row(), row({ user_id: "u2" }),
      row({ customer_id: "c2", user_id: "u3", new_this_week: false, ships_from: "2026-12-30", limit_left_bbl: 3, limit_lifts_on: "2026-12-16" }),
      row({ customer_id: "c3", user_id: "u4", badge: "out" }),
    ], "https://mgr.test");
    expect(digests.map((d) => [d.customerId, d.userId])).toEqual([["c1", "u1"], ["c1", "u2"]]);
  });
});

describe("release digest job route", () => {
  it.each(["complete", "duplicate", "failed"])("queues only complete weekly digests across pages (%s)", async scenario => {
    const rows = [
      row({ package: "Keg" }),
      row({ package: "Case", release_id: scenario === "duplicate" ? "r1" : "r2", sku_id: "s2" }),
      row({ customer_id: "c2", user_id: "u2", brand: "Priam" }),
    ];
    const queued: { p_user: string; p_text: string }[] = [];
    const db = createClient<Database>("https://digest.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        if (url.pathname.endsWith("/queue_release_digest")) {
          queued.push(JSON.parse(String(init?.body)));
          return Response.json(true);
        }
        const start = Number(url.searchParams.get("offset"));
        if (scenario === "failed" && start > 0) return Response.json({ code: "57014", message: "buyer@example.test" }, { status: 500 });
        return Response.json(rows.slice(start, start + 1), {
          headers: { "content-range": `${start}-${start}/${rows.length}` },
        });
      } },
    });
    if (scenario !== "complete") {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await expect(queueReleaseDigests(db, "https://mgr.test")).rejects.toMatchObject(
          scenario === "duplicate" ? { status: 409 } : { message: "buyer@example.test" },
        );
        expect(queued).toEqual([]);
        // The database's code for a read that ran out of time, and never its message.
        expect(log.mock.calls).toEqual([["Release digest failure", { stage: "read", code: scenario === "duplicate" ? "conflict" : "57014" }]]);
      } finally {
        log.mockRestore();
      }
      return;
    }
    await expect(queueReleaseDigests(db, "https://mgr.test")).resolves.toEqual({ digests: 2, queued: 2 });
    expect(queued.map(({ p_user }) => p_user)).toEqual(["u1", "u2"]);
    expect(queued[0].p_text).toContain("Case, Keg");
    expect(queued[0].p_text).not.toContain("Priam");
    expect(queued[1].p_text).toContain("Priam");
  });

  it("answers 401 without the order email job's secret, before any work", async () => {
    vi.stubEnv("ORDER_EMAIL_JOB_SECRET", "email-only");
    const { POST } = await import("../app/api/email/jobs/digest/route");
    const response = await POST(new Request("https://mgr.test/api/email/jobs/digest", { method: "POST", headers: { authorization: "Bearer wrong" } }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false });
    vi.unstubAllEnvs();
  });
});

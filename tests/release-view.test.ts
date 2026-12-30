// tests/release-view.test.ts — the release form's view-model (Phase A task A8 of
// docs/plans/portal-release-windows.md, and release-pool-and-ceilings.md): a
// batch form's pool and packages, the stock form, the release_sku payload and
// its withheld reason, and how a release row reads.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const targets = vi.hoisted((): unknown[] => []);
vi.mock("../lib/commands/use-command-form", () => ({ useCommandForm: (_name: string, options: { target?: string }) => { targets.push(options.target); return { open: false, setOpen() {}, submitting: false, error: null, submit() {} }; } }));
import { EditReleaseForm } from "../app/(app)/catalog/release-form";
import { ReleaseView } from "../components/mgr/views/release";
import { helpTexts } from "./help-texts";
import { breweryDate } from "../lib/date-format";
import { batchReleaseForms, releaseCommand, releaseDetail, skuReleaseForms, updateReleaseCommand, type ReleaseBatchRow, type ReleaseRow } from "../lib/mgr/release-view";

const batchRow = (skuId: string, name: string): ReleaseBatchRow => ({
  batch_id: "b1", batch_no: 12, sku_id: skuId, planned_bbl: 17, wholesale_bbl: null, needed_by: "2026-12-04", skus: { name, brands: { name: "Stout" } },
});
const rows = [batchRow("s-keg", "Stout · ⅙ bbl keg"), batchRow("s-case", "Stout · case"), { ...batchRow("x", "Pils · case"), batch_id: "b2", batch_no: 13, needed_by: "2026-12-11", skus: { name: "Pils · case", brands: { name: "Pils" } } }];

const release: ReleaseRow = {
  id: "r1", batch_id: "b1", batch_no: 12, sku_id: "s-keg", sku_name: "Stout · ⅙ bbl keg", qty: 40, ships_from: "2026-12-04",
  orders_close_on: "2026-11-27", withdrawn_at: null, ready_on: "2026-12-04", open: true, cancelled: false, confirmed: 20, preordered: 8, remaining: 12,
};

it("names a release's Edit with its batch, so two releases of one SKU read apart", () => {
  const html = (row: ReleaseRow) => renderToStaticMarkup(createElement(EditReleaseForm, { release: row, today: "2026-11-18" }));
  expect(html(release)).toContain('aria-label="Edit Release · Batch 12 · Stout · ⅙ bbl keg"');
  expect(html({ ...release, batch_id: null, batch_no: null })).toContain('aria-label="Edit Release · Packaged stock · Stout · ⅙ bbl keg"');
});

it("locks an unanswered edit on the batch, whose pool every release of it shares", () => {
  targets.length = 0;
  for (const row of [release, { ...release, id: "r2" }, { ...release, id: "r3", batch_id: null, batch_no: null }]) renderToStaticMarkup(createElement(EditReleaseForm, { release: row, today: "2026-11-18" }));
  expect(targets).toEqual(["batch-releases:b1", "batch-releases:b1", "r3"]);
});

describe("release form view-model", () => {
  it("leaves past suggested cutoffs blank in both forms and recalculates a moved batch's ready date", () => {
    const today = "2026-11-28";
    const sku = { id: "s-keg", name: "Stout · ⅙ bbl keg" };
    expect(batchReleaseForms(rows, today).map((form) => form.ordersCloseOn)).toEqual(["", "2026-12-04"]);
    expect(skuReleaseForms(sku, rows, today)[1].ordersCloseOn).toBe("");
    const moved = rows.map((row) => ({ ...row, needed_by: "2026-12-11" }));
    expect(batchReleaseForms(moved, today)[0].ordersCloseOn).toBe("2026-12-04");
    expect(skuReleaseForms(sku, moved, today)[1].ordersCloseOn).toBe("2026-12-04");
  });

  it("uses the brewery's day at a UTC date boundary, allowing today and refusing yesterday", () => {
    const today = breweryDate("America/Los_Angeles", new Date("2026-11-28T02:00:00Z"));
    const form = skuReleaseForms({ id: "s-keg", name: "Stout" }, rows, today)[1];
    expect(form.ordersCloseOn).toBe("2026-11-27");
    expect(releaseCommand(form).reason).toBeNull();
    expect(releaseCommand({ ...form, ordersCloseOn: "2026-11-26" }).reason).toContain("an order-by date of today or later");
    expect(releaseCommand({ ...form, ordersCloseOn: "" }).reason).toBeNull();
  });

  it("refuses a newly past edit cutoff but allows unchanged expired cutoffs and clearing or reopening", () => {
    const closed = { ...release, open: false, pool_bbl: 12.75, planned_bbl: 17 };
    const today = "2026-11-29";
    expect(updateReleaseCommand(closed, "", "2026-11-28", today).reason).toContain("an order-by date of today or later");
    expect(updateReleaseCommand(closed, "", "2026-11-27", today, "10").reason).toBeNull();
    expect(updateReleaseCommand(closed, "", "", today).reason).toBeNull();
    expect(updateReleaseCommand(closed, "", today, today).reason).toBeNull();
    expect(updateReleaseCommand(closed, "", "2026-11-30", today).reason).toBeNull();
  });

  it("prefills one form per planned batch with its pool, every package and the batch's ready date", () => {
    const forms = batchReleaseForms(rows, "2026-11-18");
    expect(forms.map((f) => [f.key, f.title, f.source])).toEqual([
      ["b1", "B-0012 · Stout", "B-0012 · ready Dec 4, 2026"],
      ["b2", "B-0013 · Pils", "B-0013 · ready Dec 11, 2026"],
    ]);
    // 75% of 17 bbl, and ordering closes 7 days before ship: the brewery defaults.
    expect(forms[0]).toMatchObject({ batchId: "b1", shipsFrom: "2026-12-04", ordersCloseOn: "2026-11-27", wholesaleBbl: "12.75", plannedBbl: 17 });
    expect(forms[0].lines).toEqual([
      { skuId: "s-keg", name: "Stout · ⅙ bbl keg", qty: "", include: true },
      { skuId: "s-case", name: "Stout · case", qty: "", include: true },
    ]);
    expect(forms[0].detail).toBe("ready Dec 4, 2026 · 17 bbl · 2 packages");
  });

  it("uses the brewery's defaults, and a batch's own pool once it has one", () => {
    expect(batchReleaseForms(rows, "2026-11-18", [], { openPct: 50, orderByDays: 10 })[0]).toMatchObject({ wholesaleBbl: "8.5", ordersCloseOn: "2026-11-24" });
    expect(batchReleaseForms(rows.map((r) => ({ ...r, wholesale_bbl: 9 })), "2026-11-18")[0]).toMatchObject({ wholesaleBbl: "9" });
    // At 100% the default rounds down, so it never reads above what is planned.
    expect(batchReleaseForms(rows.map((r) => ({ ...r, planned_bbl: 17.0468 })), "2026-11-18", [], { openPct: 100, orderByDays: 7 })[0]).toMatchObject({ wholesaleBbl: "17.04" });
  });

  it("offers a SKU packaged stock first, then each planned batch that projects it", () => {
    const forms = skuReleaseForms({ id: "s-keg", name: "Stout · ⅙ bbl keg" }, rows, "2026-11-18");
    expect(forms.map((f) => [f.key, f.source, f.shipsFrom])).toEqual([
      ["stock", "Packaged stock", "2026-11-18"],
      ["b1", "B-0012 · ready Dec 4, 2026", "2026-12-04"],
    ]);
    expect(forms[0].lines).toEqual([{ skuId: "s-keg", name: "Stout · ⅙ bbl keg", qty: "", include: true }]);
    expect(forms[1]).toMatchObject({ wholesaleBbl: "12.75", lines: [{ skuId: "s-keg", name: "Stout · ⅙ bbl keg", qty: "", include: true }] });
  });

  it("builds release_sku from the ticked lines: a pool for a batch, a whole quantity for stock", () => {
    const [form] = batchReleaseForms(rows, "2026-11-18");
    const unticked = { ...form, lines: [form.lines[0], { ...form.lines[1], include: false }] };
    expect(releaseCommand(unticked)).toEqual({
      name: "release_sku", reason: null,
      input: { batchId: "b1", wholesaleBbl: 12.75, shipsFrom: "2026-12-04", ordersCloseOn: "2026-11-27", lines: [{ skuId: "s-keg" }] },
    });
    // The pool is above zero and within the planned batch.
    expect(releaseCommand({ ...form, wholesaleBbl: "" }).reason).toMatch(/barrels open to wholesale above zero/);
    expect(releaseCommand({ ...form, wholesaleBbl: "18" }).reason).toMatch(/no more than the 17 bbl planned/);
    const stock = skuReleaseForms({ id: "s-keg", name: "Stout · ⅙ bbl keg" }, [], "2026-11-18")[0];
    expect(releaseCommand(stock).reason).toMatch(/whole quantity/);
    expect(releaseCommand({ ...stock, lines: [{ ...stock.lines[0], qty: "2.5" }] }).reason).toMatch(/whole quantity/);
    expect(releaseCommand({ ...stock, lines: [{ ...stock.lines[0], qty: "6" }] }).input).toEqual({ shipsFrom: "2026-11-18", lines: [{ skuId: "s-keg", qty: 6 }] });
  });

  it("reads a release as left of total, confirmed and pre-ordered, then its dates", () => {
    expect(releaseDetail(release)).toBe("12 of 40 left · 20 confirmed · 8 pre-ordered · ships Dec 4, 2026 · order by Nov 27, 2026");
  });

  it("edits quantity and order-by date, clearing a blank order-by", () => {
    expect(updateReleaseCommand(release, "30", "", "2026-11-18")).toEqual({ name: "update_release", input: { releaseId: "r1", qty: 30, ordersCloseOn: null }, reason: null });
    expect(updateReleaseCommand(release, "0", "", "2026-11-18").reason).toMatch(/whole quantity/);
  });

  it("withholds a package limit below confirmed orders without preventing removal of a pooled limit", () => {
    expect(updateReleaseCommand(release, "19", "", "2026-11-18").reason).toContain("at least 20 already confirmed");
    expect(updateReleaseCommand(release, "20", "", "2026-11-18").reason).toBeNull();
    const pooled = { ...release, pool_bbl: 12.75, planned_bbl: 17 };
    expect(updateReleaseCommand(pooled, "19", "", "2026-11-18").reason).toContain("at least 20 already confirmed");
    expect(updateReleaseCommand(pooled, "", "", "2026-11-18").reason).toBeNull();
  });

  it("reads and edits a release with a pool: barrels left in the batch, an optional package limit", () => {
    const pooled: ReleaseRow = { ...release, qty: null, confirmed: 4, preordered: 0, remaining: 20, pool_bbl: 12.75, pool_left_bbl: 3.4, planned_bbl: 17 };
    expect(releaseDetail(pooled)).toBe("3.4 of 12.75 bbl left in the batch · 20 more of this package · 4 confirmed · ships Dec 4, 2026 · order by Nov 27, 2026");
    expect(releaseDetail({ ...pooled, qty: 30 })).toMatch(/20 more of this package \(limit 30\)/);
    // A blank limit is none; an unchanged pool is not sent.
    expect(updateReleaseCommand(pooled, "", "2026-11-27", "2026-11-18", "12.75")).toEqual({ name: "update_release", input: { releaseId: "r1", qty: null, ordersCloseOn: "2026-11-27" }, reason: null });
    expect(updateReleaseCommand(pooled, "30", "", "2026-11-18", "10").input).toEqual({ releaseId: "r1", qty: 30, ordersCloseOn: null, wholesaleBbl: 10 });
    expect(updateReleaseCommand(pooled, "", "", "2026-11-18", "20").reason).toMatch(/no more than the 17 bbl planned/);
  });
});

describe("release forms skip what is already released", () => {
  it("keeps an expired package taken, leaves other packages available, and frees withdrawn packages", () => {
    const closed = { ...release, open: false };
    const today = "2026-11-28";
    const [partial] = batchReleaseForms(rows, today, [closed]);
    expect(partial.lines.map((line) => line.skuId)).toEqual(["s-case"]);
    expect(skuReleaseForms({ id: "s-keg", name: "Stout" }, rows, today, [closed]).map((form) => form.key)).toEqual(["stock"]);
    const withdrawn = { ...closed, withdrawn_at: "2026-11-28T12:00:00Z" };
    expect(batchReleaseForms(rows, today, [withdrawn])[0].lines.map((line) => line.skuId)).toEqual(["s-keg", "s-case"]);
    expect(skuReleaseForms({ id: "s-keg", name: "Stout" }, rows, today, [withdrawn]).map((form) => form.key)).toEqual(["stock", "b1"]);
  });

  it("leaves a batch's released packages out of its form, and marks it released once all are", () => {
    const [partly] = batchReleaseForms(rows, "2026-11-18", [release]);
    expect(partly.released).toBe(false);
    expect(partly.lines.map((l) => l.skuId)).toEqual(["s-case"]);
    expect(partly.detail).toBe("ready Dec 4, 2026 · 17 bbl · 2 packages · 1 released");
    // A batch form with one package left still names it, and asks for barrels, not units.
    const view = createElement(ReleaseView, { form: partly });
    expect(helpTexts(view)["Open to wholesale (bbl)"]).toBe("Every package below draws from these barrels. The rest covers the taprooms and a short yield.");
    const html = renderToStaticMarkup(view);
    expect(html).toMatch(/Stout · case/);
    expect(html).toMatch(/Open to wholesale \(bbl\)/);
    expect(html).not.toMatch(/quantity/i);
    const [all] = batchReleaseForms(rows, "2026-11-18", [release, { ...release, id: "r2", sku_id: "s-case" }]);
    expect(all.released).toBe(true);
  });

  it("does not offer a SKU a batch it already has an open release from", () => {
    const forms = skuReleaseForms({ id: "s-keg", name: "Stout · ⅙ bbl keg" }, rows, "2026-11-18", [release]);
    expect(forms.map((f) => f.key)).toEqual(["stock"]);
  });
});

// tests/doc-no.test.ts — document labels (lib/mgr/doc-no.ts).
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { batchLabel } from "@/lib/mgr/doc-no";
import { toSchedulePackagingRunView } from "@/lib/mgr/schedule-packaging-run-view";
import { PackagingSourcePicker } from "@/components/mgr/views/plan-actions";

describe("batchLabel", () => {
  it("names the batch number and its brand, as the vessel and batch pages print it (#1508)", () => {
    expect(batchLabel(3, "Hazy IPA")).toBe("B-0003 · Hazy IPA");
    expect(batchLabel(3, null)).toBe("B-0003 · No brand yet");
    expect(batchLabel(null, "Hazy IPA")).toBe("Batch · Hazy IPA");
  });

  it("a brand-less tank reads No brand yet in Schedule run and the source picker, as the batch label does", () => {
    const occupancy = { occupancy_id: "o", vessel_name: "FV1", brand_name: null, batch_no: 3, bbl: 10 };
    const view = toSchedulePackagingRunView({ brands: [], occupancies: [occupancy], skus: [] }, { brandId: "", occupancyId: "o", plannedOn: "", qty: {} });
    expect(view.source).toBe("FV1 · No brand yet");
    const picker = renderToStaticMarkup(createElement(PackagingSourcePicker, { occupancies: [occupancy] }));
    expect(picker).toContain("FV1 · No brand yet · 10 bbl");
  });
});

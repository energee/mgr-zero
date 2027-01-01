// tests/run-closed-heel.test.ts — the closed run's small-heel prompt (production-L81): shown when
// the run's batch still holds at most HEEL_BBL across its open tanks, never when it holds more, has ended, or still feeds an open run.
import { describe, expect, it } from "vitest";
import { HEEL_BBL, emptyTankPrompt, heelPrompt } from "@/lib/mgr/run-closed-view";

const fv3 = { occupancy_id: "occ-fv3", vessel_name: "FV3", batch_id: "batch-416", batch_no: 416, brand_name: "Hazy IPA", bbl: 0.3 };
const fv4 = { occupancy_id: "occ-fv4", vessel_name: "FV4", batch_id: "batch-417", batch_no: 417, brand_name: "Pils", bbl: 12 };

describe("emptyTankPrompt", () => {
  it("offers only the empty run tank while its batch has beer elsewhere", () => {
    const empty = { ...fv3, bbl: 0 };
    const other = { ...fv3, occupancy_id: "other", vessel_name: "FV4", bbl: 5 };
    expect(emptyTankPrompt(empty.occupancy_id, [empty, other], [])).toEqual(empty);
    const smallHeel = [empty, { ...other, bbl: 0.3 }];
    expect(emptyTankPrompt(empty.occupancy_id, smallHeel, [])).toEqual(empty);
    expect(heelPrompt(empty.occupancy_id, smallHeel, [])).toMatchObject({
      batch: { id: empty.batch_id },
      text: "FV4 still holds 0.3 bbl of B-0416 · Hazy IPA. If that is only the heel, complete the batch to free the tanks. Completing writes what is left off as loss.",
    });
    expect(heelPrompt(empty.occupancy_id, smallHeel, [{ occupancy_id: empty.occupancy_id }])).toBeNull();
    expect(emptyTankPrompt(empty.occupancy_id, [empty, other], [{ occupancy_id: other.occupancy_id }])).toEqual(empty);
    expect(emptyTankPrompt(empty.occupancy_id, [empty, other], [{ occupancy_id: empty.occupancy_id }])).toBeNull();
    expect(emptyTankPrompt(empty.occupancy_id, [empty, fv4], [])).toBeNull();
    expect(emptyTankPrompt(empty.occupancy_id, [fv3, other], [])).toBeNull();
    expect(emptyTankPrompt(empty.occupancy_id, [other], [])).toBeNull();
    expect(emptyTankPrompt(null, [empty, other], [])).toBeNull();
  });
});

describe("heelPrompt", () => {
  it("prompts Complete batch when the tank holds a heel at or below the threshold", () => {
    expect(heelPrompt("occ-fv3", [fv3, fv4], [])).toEqual({
      batch: { id: "batch-416", label: "B-0416 · Hazy IPA" },
      text: "FV3 still holds 0.3 bbl of B-0416 · Hazy IPA. If that is only the heel, complete the batch to free the tank. Completing writes what is left off as loss.",
    });
    expect(heelPrompt("occ-fv3", [{ ...fv3, bbl: HEEL_BBL }], [])?.batch.id).toBe("batch-416");
  });

  it.each([0, -0.0004])("names the tank even when no beer remains (%s bbl)", bbl => {
    expect(heelPrompt("occ-fv3", [{ ...fv3, bbl }], [])?.text).toMatch(/^FV3 still holds 0 bbl of B-0416/);
  });

  it("stays quiet above the threshold", () => {
    expect(heelPrompt("occ-fv3", [{ ...fv3, bbl: HEEL_BBL + 0.001 }], [])).toBeNull();
  });

  it("weighs every open tank of the batch, since Complete batch writes off all of it", () => {
    const fv5 = { ...fv3, occupancy_id: "occ-fv5", vessel_name: "FV5", bbl: 8 };
    expect(heelPrompt("occ-fv3", [fv3, fv5], [])).toBeNull();
    expect(heelPrompt("occ-fv3", [fv3, { ...fv5, bbl: 0.3 }], [])).toBeNull();
    expect(heelPrompt("occ-fv3", [{ ...fv3, bbl: 0.2 }, { ...fv5, bbl: 0.1 }, fv4], [])?.text)
      .toBe("FV3 and FV5 still hold 0.3 bbl of B-0416 · Hazy IPA. If that is only the heel, complete the batch to free the tanks. Completing writes what is left off as loss.");
  });

  it("stays quiet once the occupancy ended: the batch was completed, or it never had a tank", () => {
    // complete_batch ends every occupancy and cancel_batch refuses a brewed batch,
    // so a completed or cancelled batch never has its occupancy in list_occupancies.
    expect(heelPrompt("occ-fv3", [fv4], [])).toBeNull();
    expect(heelPrompt(null, [fv3], [])).toBeNull();
  });

  it("stays quiet while another unfinished run draws on the batch, which complete_batch refuses", () => {
    expect(heelPrompt("occ-fv3", [fv3], [{ occupancy_id: "occ-fv3" }])).toBeNull();
    const fv5 = { ...fv3, occupancy_id: "occ-fv5", vessel_name: "FV5", bbl: 8 };
    expect(heelPrompt("occ-fv3", [fv3, fv5], [{ occupancy_id: "occ-fv5" }])).toBeNull();
    expect(heelPrompt("occ-fv3", [fv3, fv4], [{ occupancy_id: "occ-fv4" }, { occupancy_id: null }])?.batch.id).toBe("batch-416");
  });
});

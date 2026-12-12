// Issue #716: the reading sheet names the tank (and the batch when known) so
// an operator arriving from Today can confirm where the measurement lands.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FermentationReadingView, readingIdentity } from "@/components/mgr/views/fermentation-reading";
import { SCREENS } from "@/components/mgr/screens";
import { readingValidation } from "@/lib/mgr/fermentation-reading-view";

const values = { observedAt: "", tempF: "", gravity: "", ph: "", note: "" };
const render = (identity: { vessel: string; batch?: string }) =>
  renderToStaticMarkup(createElement(FermentationReadingView, { formId: "f", unit: "sg", timeZone: "America/New_York", values, identity }));

describe("fermentation reading identity (#716)", () => {
  it("shows the vessel and the batch", () => {
    const html = render(readingIdentity({ vessel_name: "FV3", batch_no: 416, brand_name: "Hazy IPA" }));
    expect(html).toContain("FV3");
    expect(html).toContain("B-0416 · Hazy IPA");
  });

  it("uses the same canonical batch identity in the screen inventory (#1382)", () => {
    const frame = SCREENS.find(screen => screen.name === "Fermentation reading")!;
    const html = renderToStaticMarkup(createElement("div", null, frame.body));
    expect(html).toContain("B-0416 · Hazy IPA");
    expect(html).not.toContain("Batch 416");
  });

  it("shows the vessel alone when no batch is known", () => {
    const html = render({ vessel: "FV3" });
    expect(html).toContain("FV3");
    expect(html).not.toContain("Batch");
  });

  it("builds identity from an occupancy without inventing missing facts", () => {
    expect(readingIdentity({ vessel_name: "FV3", batch_no: 416, brand_name: "Hazy IPA" })).toEqual({ vessel: "FV3", batch: "B-0416 · Hazy IPA" });
    expect(readingIdentity({ vessel_name: "FV3", batch_no: 416, brand_name: null })).toEqual({ vessel: "FV3", batch: "B-0416" });
    expect(readingIdentity({ vessel_name: "FV3", batch_no: null, brand_name: "Hazy IPA" })).toEqual({ vessel: "FV3", batch: "Hazy IPA" });
    expect(readingIdentity({ vessel_name: null, batch_no: null, brand_name: null })).toEqual({ vessel: "unknown vessel" });
  });

  it("says the negative °P hint once, and names the gravity unit in what Save still needs", () => {
    const typed = { ...values, observedAt: "2026-10-25T10:00:00", tempF: "66", gravity: "abc" };
    expect(readingValidation(typed, "plato").reason).toBe("Still needed: a valid gravity in °P or a blank gravity.");
    expect(readingValidation(typed, "sg").reason).toBe("Still needed: a valid gravity in SG or a blank gravity.");
    const html = renderToStaticMarkup(createElement(FermentationReadingView, { formId: "f", unit: "plato", timeZone: "UTC", values: typed, identity: { vessel: "FV3" } }));
    expect(html.match(/Negative °P is valid/g)).toHaveLength(1);
  });
});

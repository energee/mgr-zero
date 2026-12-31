// Issue #716: the reading sheet names the tank (and the batch when known) so
// an operator arriving from Today can confirm where the measurement lands.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FermentationReadingView, readingIdentity } from "@/components/mgr/views/fermentation-reading";
import { readingValidation } from "@/lib/mgr/fermentation-reading-view";
import { helpTexts } from "./help-texts";

const values = { observedAt: "", tempF: "", gravity: "", ph: "", note: "" };
const render = (identity: { vessel: string; batch?: string }) =>
  renderToStaticMarkup(createElement(FermentationReadingView, { formId: "f", unit: "sg", timeZone: "America/New_York", values, identity }));

describe("fermentation reading identity (#716)", () => {
  it("keeps the overdue handoff and prior time visible without turning previous measurements into new values", () => {
    const html = renderToStaticMarkup(createElement(FermentationReadingView, {
      formId: "f", unit: "sg", timeZone: "America/New_York", values, identity: { vessel: "FV1" },
      prior: { tempF: "68", gravity: "1.013", ph: "4.3" }, priorAt: "Dec 2, 2026, 7:00 AM",
      overdueSince: "Dec 3, 2026, 7:00 AM",
    }));
    expect(html).toContain("Reading overdue since Dec 3, 2026, 7:00 AM");
    expect(html).toContain("Last reading");
    expect(html).toContain("Dec 2, 2026, 7:00 AM");
    expect(html).toContain('placeholder="Prior 68"');
    expect(html).toContain('placeholder="Prior 1.013"');
    expect(html).toContain('placeholder="Prior 4.3"');
    for (const prior of ["68", "1.013", "4.3"]) expect(html).not.toContain(`value="${prior}"`);
  });

  it("shows the vessel and the batch", () => {
    const html = render(readingIdentity({ vessel_name: "FV3", batch_no: 416, brand_name: "Hazy IPA" }));
    expect(html).toContain("FV3");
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

  it("keeps the negative °P hint behind the Gravity ⓘ, and names the gravity unit in what Save still needs", () => {
    const typed = { ...values, observedAt: "2026-10-25T10:00:00", tempF: "66", gravity: "abc" };
    expect(readingValidation(typed, "plato").reason).toBe("Still needed: a valid gravity in °P or a blank gravity.");
    expect(readingValidation(typed, "sg").reason).toBe("Still needed: a valid gravity in SG or a blank gravity.");
    const view = createElement(FermentationReadingView, { formId: "f", unit: "plato", timeZone: "UTC", values: typed, identity: { vessel: "FV3" } });
    expect(helpTexts(view)["Gravity (°P) · optional"]).toBe("Fermented beer can read below 0 °P.");
  });
});

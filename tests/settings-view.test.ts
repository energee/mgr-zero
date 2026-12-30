// tests/settings-view.test.ts — the Brewery details and Production defaults
// forms: what withholds Save, what each sends, and that the books-opened date
// (docs/plans/lolev-history.md task 4) saves through its own command, only when
// it changed. tests/settings-hub.test.ts covers the Settings list itself.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { booksOpenedChange, breweryDetailsReason, breweryOperatingDefaultsCommand, labelVendorOptions, productionDefaultsReason, refreshSettingsValues, toBreweryDetailsValues, toProductionDefaultsValues } from "@/lib/mgr/settings-view";
import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { E } from "@/components/mgr/e";
import { ProductionDefaultsFormView } from "@/components/mgr/views/production-defaults-form";
import { PortalFulfillmentView } from "@/components/mgr/views/portal-fulfillment";
import { settingsDemo } from "./fixtures/settings";
import { ProductionDefaultsForm } from "@/app/(app)/settings/production-defaults-form";
import { SettingsForm } from "@/app/(app)/settings/settings-form";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/settings";

const action = vi.hoisted(() => ({ busy: false, error: null, fieldErrors: {}, run: vi.fn() }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));

const brewery = {
  name: settingsDemo.name, timezone: settingsDemo.timezone, ttb_registry_no: settingsDemo.ttb,
  customer_phone: settingsDemo.phone, invoice_address: null,
  fermentation_reading_due_hours: 24, days_to_package: 14, books_opened_on: null,
  label_vendor: null, label_price_per_1000_cents: null, label_break_qty: null, label_break_price_per_1000_cents: null,
};

const labelVendors = labelVendorOptions([], null);

describe("Settings save readiness (#1316)", () => {
  const initial = toBreweryDetailsValues(brewery);
  const production = toProductionDefaultsValues(brewery);

  it("requires an actual change and returns to pristine after reverting", () => {
    expect(breweryDetailsReason(initial, initial)).toBe("Still needed: a change to brewery details.");
    expect(breweryDetailsReason({ ...initial, name: "New brewery" }, initial)).toBeNull();
    expect(breweryDetailsReason({ ...initial, name: ` ${initial.name} ` }, initial)).toContain("a change");
    expect(productionDefaultsReason(production, production)).toBe("Still needed: a change to production defaults.");
    expect(productionDefaultsReason({ ...production, hours: "48" }, production)).toBeNull();
    expect(productionDefaultsReason({ ...production, hours: "024" }, production)).toContain("a change");
  });

  it("names missing details and the actual numeric ranges", () => {
    expect(breweryDetailsReason({ ...initial, name: "   " }, initial)).toContain("a brewery name");
    expect(breweryDetailsReason({ ...initial, timezone: "" }, initial)).toContain("a timezone");
    for (const hours of ["", "0", "169", "1.5", "2e1"]) {
      expect(productionDefaultsReason({ ...production, hours }, production)).toContain("reading overdue hours from 1 to 168 (whole numbers)");
    }
    for (const daysToPackage of ["", "0", "121", "500", "1.5", "2e1", "invalid"]) {
      expect(productionDefaultsReason({ ...production, daysToPackage }, production)).toContain("days to package from 1 to 120 (whole numbers)");
    }
    for (const daysToPackage of ["1", "120"]) {
      expect(productionDefaultsReason({ ...production, daysToPackage }, production)).toBeNull();
    }
  });

  it("withholds the save for a break quantity in exponent notation", () => {
    const labels = { ...production, labelPrice: "82.50", breakPrice: "75.00" };
    expect(productionDefaultsReason({ ...labels, breakQty: "1000" }, production)).toBeNull();
    expect(productionDefaultsReason({ ...labels, breakQty: "1e3" }, production)).toBe("Still needed: a break quantity of 1 or more (whole numbers).");
  });

  // update_brewery refuses a new timezone once a report is filed, so the form does not offer one.
  it("locks the timezone once a report is filed, and says why", () => {
    const timezone = (basisLocked: boolean) => {
      const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial, basisLocked }));
      return { html, input: /<input[^>]*id="[^"]*-timezone"[^>]*>/.exec(html)![0] };
    };
    expect(timezone(true).input).toContain("disabled");
    expect(timezone(true).html).toContain("Locked since your first filed report.");
    expect(timezone(false).input).not.toContain('disabled=""');
    expect(timezone(false).html).not.toContain("Locked since");
  });

  it("withholds Save brewery for a phone the server refuses (#1500)", () => {
    for (const phone of ["abc", "12", "5".repeat(300)]) {
      expect(breweryDetailsReason({ ...initial, phone }, initial), phone).toContain("a phone number, such as (503) 555-0142");
    }
    for (const phone of ["", "(503) 555-0142"]) {
      expect(breweryDetailsReason({ ...initial, name: "Changed", phone }, initial), phone).toBeNull();
    }
  });

  it("shows the phone correction under the field before saving (#1500)", () => {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: { ...initial, phone: "abc" } }));
    expect(html).toContain("Use a phone number, such as (503) 555-0142.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save brewery/);
  });

  it("offers a multi-line Invoice address whose ⓘ says where it prints, and withholds one over 300 characters", () => {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: { ...initial, invoiceAddress: "12 Harbor Street\nPittsburgh, PA 15201" } }));
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>Invoice address<\/label><button[^>]*aria-label="About Invoice address"[\s\S]*?<textarea[^>]*id="\1"[^>]*>12 Harbor Street\nPittsburgh, PA 15201<\/textarea>/);
    expect(breweryDetailsReason({ ...initial, invoiceAddress: "a".repeat(300) }, initial)).toBeNull();
    expect(breweryDetailsReason({ ...initial, invoiceAddress: "a".repeat(301) }, initial)).toBe("Still needed: an invoice address of 300 characters or fewer.");
  });

  it("sends the invoice address with every save, so an emptied one is cleared", () => {
    action.run.mockReset();
    const live = SettingsForm({ brewery: { ...brewery, invoice_address: "12 Harbor Street" } });
    live.props.onSave({ ...live.props.initial, invoiceAddress: "" });
    expect(action.run).toHaveBeenCalledExactlyOnceWith("update_brewery", expect.objectContaining({ invoiceAddress: "" }), expect.any(Function));
  });

  // #1500 owner decision: a blank TTB registry number warns but never blocks
  // Save brewery; no number format until the owner names one.
  it("warns under a blank TTB registry number without blocking Save brewery (#1500)", () => {
    const warning = "COLA search and label retrieval need this number.";
    const blank = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: { ...initial, ttb: "" } }));
    expect(blank).toContain(warning);
    expect(blank).not.toMatch(/aria-invalid="true"[^>]*id="[^"]*-ttb"/);
    expect(breweryDetailsReason({ ...initial, ttb: "", name: "Changed" }, initial)).toBeNull();
    expect(breweryDetailsReason({ ...initial, ttb: "bad value!!", name: "Changed" }, initial)).toBeNull();
    expect(renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial }))).not.toContain(warning);
  });

  it("refreshes untouched fields without dropping unsaved or uncertain edits", () => {
    const values = { ...initial, name: "Unsaved brewery" };
    const refreshed = { ...initial, ttb: "BR-PA-2" };
    expect(refreshSettingsValues(initial, values, refreshed)).toEqual({ ...refreshed, name: values.name });
    const saved = { ...refreshed, name: values.name };
    expect(breweryDetailsReason(refreshSettingsValues(refreshed, values, saved), saved)).toBeNull();
  });

  it("withholds pristine submits and names the reason", () => {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial }));
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save brewery/);
    expect(html).toContain("Still needed: a change to brewery details.");
  });

  it("blocks pristine and pending brewery saves at the live adapter", () => {
    action.run.mockReset();
    const live = SettingsForm({ brewery });
    live.props.onSave(live.props.initial);
    expect(action.run).not.toHaveBeenCalled();
    action.busy = true;
    const pending = SettingsForm({ brewery });
    pending.props.onSave({ ...pending.props.initial, name: "Changed" });
    expect(action.run).not.toHaveBeenCalled();
    action.busy = false;
  });
});


describe("one license home (#1517)", () => {
  it("Settings has no PA license field: state licenses live on /compliance/licenses", () => {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: toBreweryDetailsValues(brewery) }));
    expect(html).toContain("TTB registry number");
    expect(html).not.toContain("PA license");
    expect(Object.keys(toBreweryDetailsValues(brewery))).not.toContain("pa");
    expect(getCommandDefinition("update_brewery")?.description).not.toMatch(/PA license/);
  });
});

describe("packaging operating defaults", () => {

  it("saves days alongside reading hours in one command", () => {
    action.run.mockReset();
    const live = ProductionDefaultsForm({ brewery, vendors: [] });
    live.props.onSave({ ...live.props.initial, hours: "48", daysToPackage: "28" });
    expect(action.run).toHaveBeenCalledExactlyOnceWith("set_brewery_operating_defaults", { readingDueHours: 48, daysToPackage: 28 }, expect.any(Function));
    expect(getCommandDefinition("set_brewery_operating_defaults")?.input.safeParse(action.run.mock.calls[0][1]).success).toBe(true);
  });

  it("saves brewery details without sending the reading hours, which Production defaults owns", () => {
    action.run.mockReset();
    const live = SettingsForm({ brewery: { ...brewery, fermentation_reading_due_hours: 36 } });
    live.props.onSave({ ...live.props.initial, name: "Renamed" });
    expect(action.run).toHaveBeenCalledExactlyOnceWith("update_brewery", expect.objectContaining({ name: "Renamed" }), expect.any(Function));
    expect(action.run.mock.calls[0][1]).not.toHaveProperty("readingDueHours");
  });

  it("sends the typed hours and days as numbers", () => {
    expect(breweryOperatingDefaultsCommand({ ...toProductionDefaultsValues(brewery), daysToPackage: "120" })).toEqual({
      name: "set_brewery_operating_defaults", input: { readingDueHours: 24, daysToPackage: 120 },
    });
  });

  it("prevents the shared form's invalid defaults from reaching onSave", () => {
    const onSave = vi.fn();
    let form: ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }> | undefined;
    function Capture() {
      const node = ProductionDefaultsFormView({ initial: { ...toProductionDefaultsValues(brewery), daysToPackage: "0" }, labelVendors, onSave });
      form = node;
      return node;
    }
    const html = renderToStaticMarkup(createElement(Capture));
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save production defaults/);
    const preventDefault = vi.fn();
    form!.props.onSubmit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("booksOpenedChange", () => {
  it("is nothing when the date did not change", () => {
    expect(booksOpenedChange("2026-10-01", "2026-10-01")).toBeUndefined();
    expect(booksOpenedChange("", "")).toBeUndefined();
  });

  it("sends the new date", () => {
    expect(booksOpenedChange("", "2026-10-01")).toEqual({ booksOpenedOn: "2026-10-01" });
    expect(booksOpenedChange("2026-09-01", "2026-10-01")).toEqual({ booksOpenedOn: "2026-10-01" });
  });

  it("sends null when the field is cleared", () => {
    expect(booksOpenedChange("2026-10-01", "")).toEqual({ booksOpenedOn: null });
  });
});

describe("Production defaults help (#1025)", () => {
  it("explains missing versus zero on the reading hours", () => {
    const form = renderToStaticMarkup(createElement(ProductionDefaultsFormView, { initial: toProductionDefaultsValues(brewery), labelVendors }));
    const helpId = /id="[^"]*-hours"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*id="[^"]*-hours"/.exec(form)?.slice(1).find(Boolean);
    expect(helpId).toBeDefined();
    expect(new RegExp(`id="${helpId}"[^>]*>([^<]*)<`).exec(form)?.[1]).toMatch(/required.*1 to 168/i);
  });
});

describe("Wholesale fulfillment with no warehouse (#1147)", () => {
  const view = (props: { locations?: { id: string; name: string }[]; currentId?: string | null; locationsHref?: string; busy?: boolean; onSave?: (id: string) => Promise<boolean> } = {}) =>
    renderToStaticMarkup(createElement(PortalFulfillmentView, { locations: [], currentId: null, ...props }));
  const text = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&#x27;", "'");

  it("names the Uses field and links Edit locations under the disabled picker", () => {
    const html = view({ locationsHref: "/locations" });
    expect(text(html)).toContain("No location has Warehouse in its Uses. Add Warehouse to a location's Uses, then choose it here.");
    const link = /<a([^>]*)>Edit locations<\/a>/.exec(html)?.[1];
    expect(link).toContain('href="/locations"');
    expect(/<button[^>]*id="portal-warehouse"[^>]*>/.exec(html)?.[0]).toMatch(/aria-describedby="portal-warehouse-empty"/);
  });

  it("sends nothing while a save is pending or when the saved warehouse is picked again (#1509)", () => {
    const pick = vi.spyOn(E, "pick");
    try {
      for (const busy of [false, true]) {
        const onSave = vi.fn(async () => true);
        view({ locations: settingsDemo.warehouseOptions, currentId: settingsDemo.warehouseId, busy, onSave });
        pick.mock.calls.at(-1)![3]!.onChange!(settingsDemo.warehouseId!);
        expect(onSave).not.toHaveBeenCalled();
      }
    } finally { pick.mockRestore(); }
  });

  it("starts unchosen when the saved location no longer has the Warehouse use", () => {
    const html = view({ currentId: settingsDemo.warehouseId });
    expect(html).toContain("Choose warehouse");
    expect(html).not.toContain("Save warehouse");
  });

});

// The label vendor, its price per 1,000 and an optional quantity break, saved with the operating defaults.
describe("label settings", () => {
  const northside = { id: "00000000-0000-4000-8000-0000000000a1", name: "Northside Labels" };
  const saved = { ...brewery, label_vendor: northside, label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 };
  const initial = toProductionDefaultsValues(brewery);

  it("shows the stored price and break as dollars per 1,000", () => {
    expect(toProductionDefaultsValues(saved)).toMatchObject({ labelVendorId: northside.id, labelPrice: "82.50", breakQty: "10000", breakPrice: "75.00" });
    expect(initial).toMatchObject({ labelVendorId: "", labelPrice: "", breakQty: "", breakPrice: "" });
  });

  it("offers None, the active vendors, and a stored vendor that is no longer active as its own option", () => {
    const harbor = { id: "00000000-0000-4000-8000-0000000000a2", name: "Harbor Print" };
    expect(labelVendorOptions([harbor], null)).toEqual([{ value: "", label: "None" }, { value: harbor.id, label: "Harbor Print" }]);
    expect(labelVendorOptions([harbor], northside)).toEqual([{ value: "", label: "None" }, { value: harbor.id, label: "Harbor Print" }, { value: northside.id, label: "Northside Labels" }]);
    expect(labelVendorOptions([harbor, northside], northside)).toHaveLength(3);
  });

  it("sends 8250 for 82.50 and a break of 10,000 at 75.00 with the operating defaults", () => {
    action.run.mockReset();
    action.run.mockImplementation((name, input, done) => {
      expect(getCommandDefinition(name)?.input.safeParse(input).success).toBe(true);
      done?.();
    });
    const live = ProductionDefaultsForm({ brewery, vendors: [northside] });
    live.props.onSave({ ...live.props.initial, labelVendorId: northside.id, labelPrice: "82.50", breakQty: "10000", breakPrice: "75.00" });
    expect(action.run).toHaveBeenNthCalledWith(1, "set_brewery_operating_defaults", {
      readingDueHours: 24, daysToPackage: 14,
      labelVendorId: northside.id, labelPricePer1000Cents: 8250, labelBreakQty: 10000, labelBreakPricePer1000Cents: 7500,
    }, expect.any(Function));
  });

  it("sends None and a cleared break as nulls", () => {
    action.run.mockReset();
    action.run.mockImplementation((_name, _input, done) => done?.());
    const live = ProductionDefaultsForm({ brewery: saved, vendors: [northside] });
    live.props.onSave({ ...live.props.initial, labelVendorId: "", labelPrice: "", breakQty: "", breakPrice: "" });
    expect(action.run).toHaveBeenNthCalledWith(1, "set_brewery_operating_defaults", {
      readingDueHours: 24, daysToPackage: 14,
      labelVendorId: null, labelPricePer1000Cents: null, labelBreakQty: null, labelBreakPricePer1000Cents: null,
    }, expect.any(Function));
  });

  it("names what Save still needs", () => {
    const picked = { ...initial, labelVendorId: northside.id };
    expect(productionDefaultsReason(picked, initial)).toContain("a label price per 1,000");
    expect(productionDefaultsReason({ ...picked, labelPrice: "82.50" }, initial)).toBeNull();
    for (const half of [{ breakQty: "10000" }, { breakPrice: "75.00" }]) {
      expect(productionDefaultsReason({ ...picked, labelPrice: "82.50", ...half }, initial)).toContain("both the break quantity and its price, or neither");
    }
    for (const breakPrice of ["82.50", "90.00"]) {
      expect(productionDefaultsReason({ ...picked, labelPrice: "82.50", breakQty: "10000", breakPrice }, initial)).toContain("a break price below the label price");
    }
    for (const breakQty of ["0", "1.5"]) {
      expect(productionDefaultsReason({ ...picked, labelPrice: "82.50", breakQty, breakPrice: "75.00" }, initial)).toContain("a break quantity of 1 or more (whole numbers)");
    }
    expect(productionDefaultsReason({ ...initial, breakQty: "10000", breakPrice: "75.00" }, initial)).toContain("a break price below the label price");
    expect(productionDefaultsReason({ ...picked, labelPrice: "82.50", breakQty: "10000", breakPrice: "75.00" }, initial)).toBeNull();
  });

  it("counts 82.5 and 82.50 as the same price", () => {
    const stored = toProductionDefaultsValues(saved);
    expect(productionDefaultsReason({ ...stored, labelPrice: "82.5", breakPrice: "75" }, stored)).toContain("a change");
  });

  it("draws the four fields as two rows with one help line for the break", () => {
    const html = renderToStaticMarkup(createElement(ProductionDefaultsFormView, { initial: toProductionDefaultsValues(saved), labelVendors: labelVendorOptions([northside], northside) }));
    const order = ["Label vendor", "Label price per 1,000 ($)", "Break quantity (labels)", "Break price per 1,000 ($)"].map((label) => html.indexOf(label));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Northside Labels");
    const help = /<[^>]*id="([^"]+)"[^>]*>An order of this many labels or more uses the break price\.</.exec(html)?.[1];
    expect(help).toBeDefined();
    expect(html.match(new RegExp(`aria-describedby="[^"]*${help}`, "g"))).toHaveLength(2);
  });
});

// tests/settings-view.test.ts — the Settings brewery form's books-opened field
// (docs/plans/lolev-history.md task 4): the form saves it through its own
// command, and only when it changed, so a refused date never blocks the rest.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { booksOpenedChange, toBrewerySettingsValues, breweryOperatingDefaultsCommand, brewerySettingsReason, refreshBrewerySettingsValues, labelVendorOptions } from "@/lib/mgr/settings-view";
import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { E } from "@/components/mgr/e";
import { SettingsView } from "@/components/mgr/views/settings";
import { PortalFulfillmentView } from "@/components/mgr/views/portal-fulfillment";
import { settingsDemo } from "./fixtures/settings";
import { SettingsForm } from "@/app/(app)/settings/settings-form";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/settings";

const action = vi.hoisted(() => ({ busy: false, error: null, fieldErrors: {}, run: vi.fn() }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));

const brewery = {
  name: settingsDemo.name, timezone: settingsDemo.timezone, ttb_registry_no: settingsDemo.ttb,
  customer_phone: settingsDemo.phone,
  fermentation_reading_due_hours: 24, days_to_package: 14, books_opened_on: null,
  label_vendor: null, label_price_per_1000_cents: null, label_break_qty: null, label_break_price_per_1000_cents: null,
};

const labelVendors = labelVendorOptions([], null);

describe("Settings save readiness (#1316)", () => {
  const initial = toBrewerySettingsValues(brewery);

  it("requires an actual change and returns to pristine after reverting", () => {
    expect(brewerySettingsReason(initial, initial)).toBe("Still needed: a change to brewery details.");
    expect(brewerySettingsReason({ ...initial, name: "New brewery" }, initial)).toBeNull();
    expect(brewerySettingsReason({ ...initial, name: ` ${initial.name} `, hours: "024" }, initial)).toContain("a change");
    expect(brewerySettingsReason({ ...initial }, initial)).toContain("a change");
  });

  it("names missing details and the actual numeric ranges", () => {
    expect(brewerySettingsReason({ ...initial, name: "   " }, initial)).toContain("a brewery name");
    expect(brewerySettingsReason({ ...initial, timezone: "" }, initial)).toContain("a timezone");
    for (const hours of ["", "0", "169", "1.5", "2e1"]) {
      expect(brewerySettingsReason({ ...initial, hours }, initial)).toContain("reading overdue hours from 1 to 168 (whole numbers)");
    }
    for (const daysToPackage of ["", "0", "121", "500", "1.5", "2e1", "invalid"]) {
      expect(brewerySettingsReason({ ...initial, daysToPackage }, initial)).toContain("days to package from 1 to 120 (whole numbers)");
    }
    for (const daysToPackage of ["1", "120"]) {
      expect(brewerySettingsReason({ ...initial, daysToPackage }, initial)).toBeNull();
    }
  });

  it("withholds Save brewery for a break quantity in exponent notation", () => {
    const labels = { ...initial, labelPrice: "82.50", breakPrice: "75.00" };
    expect(brewerySettingsReason({ ...labels, breakQty: "1000" }, initial)).toBeNull();
    expect(brewerySettingsReason({ ...labels, breakQty: "1e3" }, initial)).toBe("Still needed: a break quantity of 1 or more (whole numbers).");
  });

  it("withholds Save brewery for a phone the server refuses (#1500)", () => {
    for (const phone of ["abc", "12", "5".repeat(300)]) {
      expect(brewerySettingsReason({ ...initial, phone }, initial), phone).toContain("a phone number, such as (503) 555-0142");
    }
    for (const phone of ["", "(503) 555-0142"]) {
      expect(brewerySettingsReason({ ...initial, name: "Changed", phone }, initial), phone).toBeNull();
    }
  });

  it("shows the phone correction under the field before saving (#1500)", () => {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: { ...initial, phone: "abc" }, labelVendors }));
    expect(html).toContain("Use a phone number, such as (503) 555-0142.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save brewery/);
  });

  // #1500 owner decision: a blank TTB registry number warns but never blocks
  // Save brewery; no number format until the owner names one.
  it("warns under a blank TTB registry number without blocking Save brewery (#1500)", () => {
    const warning = "COLA search and label retrieval need this number.";
    const blank = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: { ...initial, ttb: "" }, labelVendors }));
    expect(blank).toContain(warning);
    expect(blank).not.toMatch(/aria-invalid="true"[^>]*id="[^"]*-ttb"/);
    expect(brewerySettingsReason({ ...initial, ttb: "", name: "Changed" }, initial)).toBeNull();
    expect(brewerySettingsReason({ ...initial, ttb: "bad value!!", name: "Changed" }, initial)).toBeNull();
    expect(renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial, labelVendors }))).not.toContain(warning);
  });

  it("refreshes untouched fields without dropping unsaved or uncertain edits", () => {
    const values = { ...initial, name: "Unsaved brewery" };
    const refreshed = { ...initial, hours: "48" };
    expect(refreshBrewerySettingsValues(initial, values, refreshed)).toEqual({ ...refreshed, name: values.name });
    const saved = { ...refreshed, name: values.name };
    expect(brewerySettingsReason(refreshBrewerySettingsValues(refreshed, values, saved), saved)).toBeNull();
  });

  it("withholds pristine submits in the shared inventory and names the reason", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save brewery/);
    expect(html).toContain("Still needed: a change to brewery details.");
  });

  // #1509 owner decision: on a phone the integration links sat ~2,280 px down.
  it("puts the Connections links above Brewery details (#1509)", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
    expect(html.indexOf(">Connections<")).toBeGreaterThan(-1);
    expect(html.indexOf(">Connections<")).toBeLessThan(html.indexOf(">Brewery details<"));
    expect(html.indexOf(">Accounting<")).toBeLessThan(html.indexOf(">Brewery details<"));
  });

  it("starts with Team, Locations and Import before any setup form", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, {
      model: settingsDemo,
      hrefs: { team: "/settings/team", locations: "/locations", import: "/settings/import" },
    }));
    const directory = html.match(/<nav aria-label="Settings directory"[\s\S]*?<\/nav>/)![0];
    for (const href of ["/settings/team", "/locations", "/settings/import"]) {
      expect(directory).toContain(`href="${href}"`);
    }
    expect(html.indexOf("</nav>")).toBeLessThan(html.indexOf("<form"));
    expect(directory).toContain("Personal preferences are under Me.");
  });

  it("nests each form's heading under its Settings section", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: { ...settingsDemo, hasFiledReports: true } }));
    const headings = [...html.matchAll(/<h([1-6])[^>]*>([^<]+)</g)].map(([, level, text]) => `${level} ${text}`);
    expect(headings).toEqual([
      "1 Settings", "2 People and setup", "2 Brewery", "2 Connections",
      "2 Details and production", "3 Brewery details", "3 Gravity unit", "3 Correct reporting basis", "4 Reporting basis history",
      "2 Sales and fulfillment", "3 Releases", "4 Customer limits", "3 Pallets", "4 Keg layers", "3 Wholesale fulfillment",
      "2 AI and agents", "3 Ask MGR", "3 Agents", "3 Material suggestions", "2 Tenancy",
    ]);
  });

  it("uses native section anchors and returns focus to each directory entry", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
    for (const section of ["details", "sales", "connections", "ai", "tenancy"]) {
      expect(html).toMatch(new RegExp(`<a id="settings-directory-${section}"[^>]*href="#settings-${section}"`));
      expect(html).toMatch(new RegExp(`<h2 id="settings-${section}" tabindex="-1"`));
      expect(html).toMatch(new RegExp(`<a[^>]*href="#settings-directory-${section}">Back to settings directory</a>`));
    }
  });

  it("links Sale channels from Sales and fulfillment", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, {
      model: settingsDemo, hrefs: { channels: "/settings/channels" },
    }));
    const sales = html.match(/<section aria-labelledby="settings-sales"[\s\S]*?<\/section>/)?.[0];
    expect(sales).toMatch(/<a[^>]*href="\/settings\/channels"[^>]*>[\s\S]*?Sale channels/);
  });

  it("captions Water profiles without a source or target role (#1205)", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo, hrefs: {} }));
    expect(html).toContain("Manage water profiles");
    expect(html).not.toMatch(/source and target/i);
  });

  it("blocks pristine and pending brewery saves at the live adapter", () => {
    action.run.mockReset();
    const live = SettingsForm({ brewery, vendors: [] });
    live.props.onSave(live.props.initial);
    expect(action.run).not.toHaveBeenCalled();
    action.busy = true;
    const pending = SettingsForm({ brewery, vendors: [] });
    pending.props.onSave({ ...pending.props.initial, name: "Changed" });
    expect(action.run).not.toHaveBeenCalled();
    action.busy = false;
  });
});


describe("one license home (#1517)", () => {
  it("Settings has no PA license field: state licenses live on /compliance/licenses", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
    expect(html).toContain("TTB registry number");
    expect(html).not.toContain("PA license");
    expect(Object.keys(toBrewerySettingsValues(brewery))).not.toContain("pa");
    expect(getCommandDefinition("update_brewery")?.description).not.toMatch(/PA license/);
  });
});

describe("packaging operating defaults", () => {

  it("saves days alongside reading hours through the existing operating-defaults command", () => {
    action.run.mockReset();
    action.run.mockImplementation((name, input, saved) => {
      expect(getCommandDefinition(name)?.input.safeParse(input).success).toBe(true);
      saved?.();
    });
    const live = SettingsForm({ brewery, vendors: [] });
    live.props.onSave({ ...live.props.initial, hours: "48", daysToPackage: "28" });
    expect(action.run).toHaveBeenNthCalledWith(1, "update_brewery", expect.not.objectContaining({ daysToPackage: expect.anything() }), expect.any(Function));
    expect(action.run).toHaveBeenNthCalledWith(1, "update_brewery", expect.objectContaining({ readingDueHours: 48 }), expect.any(Function));
    expect(action.run).toHaveBeenNthCalledWith(2, "set_brewery_operating_defaults", { readingDueHours: 48, daysToPackage: 28 }, expect.any(Function));
    expect(action.run).toHaveBeenCalledTimes(2);
  });


  it("sends the typed hours and days as numbers", () => {
    expect(breweryOperatingDefaultsCommand({ ...toBrewerySettingsValues(brewery), daysToPackage: "120" })).toEqual({
      name: "set_brewery_operating_defaults", input: { readingDueHours: 24, daysToPackage: 120 },
    });
  });

  it("prevents the shared form's invalid defaults from reaching onSave", () => {
    const onSave = vi.fn();
    let form: ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }> | undefined;
    function Capture() {
      const node = BrewerySettingsFormView({ initial: { ...toBrewerySettingsValues(brewery), daysToPackage: "0" }, labelVendors, onSave });
      form = node;
      return node;
    }
    const html = renderToStaticMarkup(createElement(Capture));
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save brewery/);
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

describe("Settings sections (#1025)", () => {
  const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
  const forms = html.split("<form").slice(1).map((chunk) => chunk.slice(0, chunk.indexOf("</form>")));

  it("keeps Brewery details its own form; the AI model and warehouse pickers save on select (#1509)", () => {
    const own = forms.filter((form) => form.includes("Brewery details"));
    expect(own).toHaveLength(1);
    expect(own[0].match(/type="submit"/g)).toHaveLength(1);
    expect(own[0]).toContain("Save brewery");
    for (const legend of ["Ask MGR", "Wholesale fulfillment"]) expect(forms.some((form) => form.includes(legend)), legend).toBe(false);
    for (const field of ["AI model", "Portal fulfillment warehouse"]) expect(html, field).toContain(field);
  });

  it("explains missing versus zero on the reading hours", () => {
    const brewery = forms.find((form) => form.includes("Brewery details"))!;
    for (const [field, help] of [["hours", /required.*1 to 168|1 to 168.*cannot be blank/i]] as const) {
      const id = new RegExp(`id="([^"]*-${field})"`).exec(brewery)?.[1];
      expect(id, field).toBeDefined();
      const described = new RegExp(`id="${id}"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*id="${id}"`).exec(brewery);
      const helpId = described?.[1] ?? described?.[2];
      expect(helpId, field).toBeDefined();
      expect(new RegExp(`id="${helpId}"[^>]*>([^<]*)<`).exec(brewery)?.[1], field).toMatch(help);
    }
  });
});

describe("Settings follow-up polish (#1147)", () => {
  it("names the read-only tenancy footer: shared or dedicated, not where the app runs", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: settingsDemo }));
    expect(html).toContain("Tenancy");
    expect(html).not.toContain("Deployment");
    expect(html).toContain(settingsDemo.deployment);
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

  it("leaves Settings one Locations row: People and places", () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { model: { ...settingsDemo, warehouseId: null, warehouseOptions: [] } }));
    expect(html.match(/>Locations</g)).toHaveLength(1);
    expect(html).toContain("Edit locations");
  });
});

// The label vendor, its price per 1,000 and an optional quantity break, saved with the operating defaults.
describe("label settings", () => {
  const northside = { id: "00000000-0000-4000-8000-0000000000a1", name: "Northside Labels" };
  const saved = { ...brewery, label_vendor: northside, label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 };
  const initial = toBrewerySettingsValues(brewery);

  it("shows the stored price and break as dollars per 1,000", () => {
    expect(toBrewerySettingsValues(saved)).toMatchObject({ labelVendorId: northside.id, labelPrice: "82.50", breakQty: "10000", breakPrice: "75.00" });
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
    const live = SettingsForm({ brewery, vendors: [northside] });
    live.props.onSave({ ...live.props.initial, labelVendorId: northside.id, labelPrice: "82.50", breakQty: "10000", breakPrice: "75.00" });
    expect(action.run).toHaveBeenNthCalledWith(2, "set_brewery_operating_defaults", {
      readingDueHours: 24, daysToPackage: 14,
      labelVendorId: northside.id, labelPricePer1000Cents: 8250, labelBreakQty: 10000, labelBreakPricePer1000Cents: 7500,
    }, expect.any(Function));
  });

  it("sends None and a cleared break as nulls", () => {
    action.run.mockReset();
    action.run.mockImplementation((_name, _input, done) => done?.());
    const live = SettingsForm({ brewery: saved, vendors: [northside] });
    live.props.onSave({ ...live.props.initial, labelVendorId: "", labelPrice: "", breakQty: "", breakPrice: "" });
    expect(action.run).toHaveBeenNthCalledWith(2, "set_brewery_operating_defaults", {
      readingDueHours: 24, daysToPackage: 14,
      labelVendorId: null, labelPricePer1000Cents: null, labelBreakQty: null, labelBreakPricePer1000Cents: null,
    }, expect.any(Function));
  });

  it("names what Save still needs", () => {
    const picked = { ...initial, labelVendorId: northside.id };
    expect(brewerySettingsReason(picked, initial)).toContain("a label price per 1,000");
    expect(brewerySettingsReason({ ...picked, labelPrice: "82.50" }, initial)).toBeNull();
    for (const half of [{ breakQty: "10000" }, { breakPrice: "75.00" }]) {
      expect(brewerySettingsReason({ ...picked, labelPrice: "82.50", ...half }, initial)).toContain("both the break quantity and its price, or neither");
    }
    for (const breakPrice of ["82.50", "90.00"]) {
      expect(brewerySettingsReason({ ...picked, labelPrice: "82.50", breakQty: "10000", breakPrice }, initial)).toContain("a break price below the label price");
    }
    for (const breakQty of ["0", "1.5"]) {
      expect(brewerySettingsReason({ ...picked, labelPrice: "82.50", breakQty, breakPrice: "75.00" }, initial)).toContain("a break quantity of 1 or more (whole numbers)");
    }
    expect(brewerySettingsReason({ ...initial, breakQty: "10000", breakPrice: "75.00" }, initial)).toContain("a break price below the label price");
    expect(brewerySettingsReason({ ...picked, labelPrice: "82.50", breakQty: "10000", breakPrice: "75.00" }, initial)).toBeNull();
  });

  it("counts 82.5 and 82.50 as the same price", () => {
    const stored = toBrewerySettingsValues(saved);
    expect(brewerySettingsReason({ ...stored, labelPrice: "82.5", breakPrice: "75" }, stored)).toContain("a change");
  });

  it("draws the four fields as two rows with one help line for the break", () => {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial: toBrewerySettingsValues(saved), labelVendors: labelVendorOptions([northside], northside) }));
    const order = ["Label vendor", "Label price per 1,000 ($)", "Break quantity (labels)", "Break price per 1,000 ($)"].map((label) => html.indexOf(label));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Northside Labels");
    const help = /<[^>]*id="([^"]+)"[^>]*>An order of this many labels or more uses the break price\.</.exec(html)?.[1];
    expect(help).toBeDefined();
    expect(html.match(new RegExp(`aria-describedby="[^"]*${help}`, "g"))).toHaveLength(2);
  });
});

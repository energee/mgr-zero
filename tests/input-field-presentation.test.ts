import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { E } from "@/components/mgr/e";
import { VendorView } from "@/components/mgr/views/vendor";
import { ShipToView } from "@/components/mgr/views/ship-to";
import { InviteView } from "@/components/mgr/views/team-controls";
import { BrewerySettingsFormView } from "@/components/mgr/views/brewery-settings-form";
import { toBreweryDetailsValues } from "@/lib/mgr/settings-view";
import { toShipToViewProps } from "@/lib/mgr/ship-to-view";

function expectFieldError(html: string, message: string) {
  expect(html).toContain('aria-invalid="true"');
  const errorId = [...html.matchAll(/aria-describedby="([^"]*)"/g)].flatMap(match => match[1].split(/\s+/)).find(id => id.endsWith("-error"));
  expect(errorId).toBeDefined();
  expect(html).toContain(`id="${errorId}"`);
  expect(html).toContain(message);
  expect(html).not.toContain("validation failed");
}

it("renders vendor server phone corrections at an accessible highlighted field", () => {
  const html = renderToStaticMarkup(createElement(VendorView, {
    model: { name: "Supplier", email: "", phone: "abc", terms: "Net 30", termsOptions: ["Net 30"], leadDays: "", active: null },
    errors: { phone: "Use a phone number, such as (503) 555-0142." },
  }));
  expectFieldError(html, "Use a phone number, such as (503) 555-0142.");
});

it("shows controlled vendor server errors without losing local attempted-state diagnostics", () => {
  const model = { name: "Supplier", email: "not-an-email", phone: "", terms: "Net 30", termsOptions: ["Net 30"], leadDays: "-1", active: null };
  const controls = { email: vi.fn(), leadDays: vi.fn() };
  const serverError = "Check this supplier email.";
  const html = renderToStaticMarkup(createElement(VendorView, { model, controls, errors: { email: serverError } }));
  expectFieldError(html, serverError);
  expect(html.match(/aria-invalid="true"/g)).toHaveLength(1);
  const attempted = renderToStaticMarkup(createElement(VendorView, { model, controls, errors: { email: serverError }, validationAttempted: true }));
  expect(attempted.match(/aria-invalid="true"/g)).toHaveLength(2);
  expect(attempted).toContain('value="-1"');
});

it("renders both state and ZIP corrections without losing ship-to values", () => {
  const html = renderToStaticMarkup(createElement(ShipToView, {
    model: toShipToViewProps({ label: "Dock", country: "US", address1: "", address2: "", city: "", state: "ZZ", zip: "abc", isDefault: false }),
    errors: { state: "Choose a US state, such as PA.", zip: "Use a 5-digit ZIP code or ZIP+4." },
  }));
  expectFieldError(html, "Choose a US state, such as PA.");
  expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
  expect(html).toContain("Use a 5-digit ZIP code or ZIP+4.");
  expect(html).toContain('value="abc"');
});

it("renders invite email corrections instead of native validation tooltips", () => {
  const html = renderToStaticMarkup(createElement(InviteView, { buyer: false, email: "a@b", emailError: "Use a complete email address." }));
  expectFieldError(html, "Use a complete email address.");
  expect(html).toContain('noValidate=""');
});

it("associates brewery phone help and errors with the field", () => {
  const initial = toBreweryDetailsValues({ name: "Brewery", timezone: "America/New_York", ttb_registry_no: null, customer_phone: "", invoice_address: null, fermentation_reading_due_hours: 24, books_opened_on: null, days_to_package: 14, label_vendor: null, label_price_per_1000_cents: null, label_break_qty: null, label_break_price_per_1000_cents: null });
  for (const fieldErrors of [{}, { phone: "Use a phone number." }]) {
    const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial, fieldErrors }));
    const phone = /<input\b[^>]*type="tel"[^>]*>/.exec(html)?.[0];
    expect(phone).toBeDefined();
    const phoneId = /\bid="([^"]*)"/.exec(phone!)?.[1];
    expect(phoneId).toBeDefined();
    const descriptions = /aria-describedby="([^"]*)"/.exec(phone!)?.[1].split(/\s+/);
    expect(descriptions).toContain(`${phoneId}-help`);
    expect(html).toContain(`id="${phoneId}-help"`);
    if (fieldErrors.phone) {
      expect(descriptions).toContain(`${phoneId}-error`);
      expectFieldError(html, fieldErrors.phone);
    }
  }
});

it("maps brewery customerPhone failures to the visible phone field", () => {
  const initial = toBreweryDetailsValues({ name: "Brewery", timezone: "America/New_York", ttb_registry_no: null, customer_phone: "abc", invoice_address: null, fermentation_reading_due_hours: 24, books_opened_on: null, days_to_package: 14, label_vendor: null, label_price_per_1000_cents: null, label_break_qty: null, label_break_price_per_1000_cents: null });
  const html = renderToStaticMarkup(createElement(BrewerySettingsFormView, { initial, fieldErrors: { phone: "Use a phone number." } }));
  expectFieldError(html, "Use a phone number.");
  expect(html).toContain("Customer-facing phone");
  expect(html).not.toContain("customerPhone");
});

it("keeps what a field or section means behind an ⓘ beside its name, not on the page", () => {
  const help = "Shown to buyers in the portal.";
  for (const field of [
    E.edit("Phone", "", "text", undefined, { help }),
    E.edit("Count", "", "number", undefined, { help }),
    E.edit("Shipped on", "", "date", undefined, { help }),
    E.pick("Kind", "", ["Hop"], { help }),
    E.picks("Uses", [], ["Taproom"], { help }),
    E.searchPick("Material", "", [], { help }),
  ]) {
    const html = renderToStaticMarkup(field);
    expect(html).toMatch(/data-slot="field-label"[^>]*>([^<]+)<\/label><button[^>]*aria-label="About \1"/);
    expect(html).not.toContain(help);
  }
  for (const heading of [
    E.hd("Uses", undefined, E.help(help, "About Uses")),
    E.hd("Uses", E.btn("Add"), E.help(help, "About Uses")),
    E.ttl("Uses", "uses", E.help(help, "About Uses")),
    E.group("Uses", E.help(help, "About Uses")),
  ]) {
    const html = renderToStaticMarkup(heading);
    expect(html).toMatch(/>Uses<\/h[12]><button[^>]*aria-label="About Uses"/);
    expect(html).not.toContain(help);
  }
});

import { KegEventFields } from "@/components/mgr/views/keg-event-form";
// tests/keg-move-gates.test.ts — #761: Keg fleet and Move stock share E
// controls through the shared view, and an unavailable action says why.
import { readFileSync } from "node:fs";
import { createElement, type FormEvent } from "react";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { helpTexts } from "./help-texts";
import { KegFleetView, KegPoolFields } from "@/components/mgr/views/keg-fleet";
import { kegEventOptions, kegEventValue, kegPoolValue, kegPoolVendors } from "./fixtures/kegs";
import { kegEventReason, kegEventUnavailable, kegPoolFieldErrors, needsKegCustomer, toKegFleetViewProps, type KegEventValue, type KegPoolValue } from "@/lib/mgr/keg-fleet-view";
import { toLocationBinsViewProps } from "@/lib/mgr/location-bins-view";
import { LocationBinsView } from "@/components/mgr/views/location-bins";
import { canRun, type Ctx } from "@/lib/commands/registry";
import { STAFF_ROLES } from "@/lib/mgr/enums";
import "@/lib/commands/taproom";
import { KegEventForm } from "@/app/(app)/kegs/event-form";

const live = vi.hoisted(() => ({ active: false, value: undefined as KegEventValue | undefined, command: vi.fn() }));
vi.mock("react", async original => {
  const react = await original<typeof React>();
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!live.active) return react.useState(initial);
      live.value ??= (typeof initial === "function" ? initial() : initial) as KegEventValue;
      return [live.value, (next: KegEventValue) => { live.value = next; }];
    },
  };
});
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandForm: (name: string, options: { build: () => unknown; reset: () => void; defaultOpen?: boolean }) => ({
    open: options.defaultOpen ?? false,
    setOpen: options.reset,
    submit: (event: FormEvent) => { event.preventDefault(); event.stopPropagation(); live.command(name, options.build()); },
    error: null,
    submitting: false,
  }),
}));

const eventInput: Parameters<typeof KegEventForm>[0] = {
  pools: [{ id: "pool", name: "Owned" }],
  locations: [{ id: "wh", name: "Warehouse" }, { id: "storage", name: "Storage" }],
  bins: [{ id: "cold", location_id: "wh", name: "Cold" }, { id: "dry", location_id: "storage", name: "Dry" }],
  customers: [{ id: "ridge", name: "Ridgeline" }],
  stock: [{ pool_id: "pool", keg_size: "half_bbl", bin_id: "cold", qty: 8 }],
  balances: [{ customer_id: "ridge", pool_id: "pool", keg_size: "half_bbl", qty: 4 }],
  prefill: { locationId: "wh", binId: "cold", customerId: "ridge", reason: "returned", qty: "5" },
};
function eventForm(props = eventInput) {
  live.active = true;
  try { return KegEventForm(props); }
  finally { live.active = false; }
}
beforeEach(() => { live.value = undefined; live.command.mockReset(); });

describe("live keg event entry", () => {
  it("limits a return to the customer's shells and a shipment to the selected bin's shells", () => {
    let form = eventForm();
    expect(kegEventReason(form.props.value, form.props.options)).toBe("Still needed: at most 4 kegs at Ridgeline.");
    form.props.onChange({ ...form.props.value, reason: "shipped", qty: "9" });
    form = eventForm();
    expect(kegEventReason(form.props.value, form.props.options)).toBe("Still needed: at most 8 kegs in Cold.");
    form.props.onChange({ ...form.props.value, qty: "8" });
    form = eventForm();
    expect(kegEventReason(form.props.value, form.props.options)).toBeNull();
  });

  it("selects the new location's first bin and does not retain another location's bin", () => {
    let form = eventForm();
    form.props.onChange({ ...form.props.value, locationId: "storage" });
    form = eventForm();
    expect(form.props.value.binId).toBe("dry");
    expect(form.props.options.bins).toEqual([{ value: "dry", label: "Dry" }]);
    form.props.onChange({ ...form.props.value, locationId: "" });
    form = eventForm();
    expect(form.props.value.binId).toBe("");
    expect(form.props.options.bins).toEqual([]);
  });

  it("records the return's whole count and customer, but omits a stale customer for found kegs", () => {
    let form = eventForm();
    form.props.onChange({ ...form.props.value, qty: "2", note: "Returned empty" });
    form = eventForm();
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent<HTMLFormElement>;
    form.props.onSubmit(event);
    expect(live.command).toHaveBeenLastCalledWith("record_keg_event", {
      poolId: "pool", kegSize: "half_bbl", reason: "returned", locationId: "wh", binId: "cold", customerId: "ridge", qty: 2, note: "Returned empty",
    });
    form.props.onChange({ ...form.props.value, reason: "found", note: "" });
    form = eventForm();
    form.props.onSubmit(event);
    expect(live.command).toHaveBeenLastCalledWith("record_keg_event", {
      poolId: "pool", kegSize: "half_bbl", reason: "found", locationId: "wh", binId: "cold", customerId: undefined, qty: 2, note: undefined,
    });
  });

  it.each([...STAFF_ROLES, "customer"] as const)("uses the registered fleet and event permissions for %s", role => {
    const ctx = { breweryId: "brewery", roles: [role] } as Ctx;
    const allowed = role === "admin" || role === "warehouse";
    expect(canRun(ctx, "get_keg_fleet")).toBe(allowed);
    expect(canRun(ctx, "record_keg_event")).toBe(allowed);
    expect(canRun(ctx, "create_keg_pool")).toBe(allowed);
    expect(canRun(ctx, "update_keg_pool")).toBe(allowed);
  });

  it("keeps warehouse access for a staff member who also holds sales", () => {
    const ctx = { breweryId: "brewery", roles: ["sales", "warehouse"] } as Ctx;
    expect(canRun(ctx, "get_keg_fleet")).toBe(true);
    expect(canRun(ctx, "record_keg_event")).toBe(true);
  });
});

const src = (file: string) => readFileSync(file, "utf8");
const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

describe("unavailable reasons", () => {
  it("names what keg event entry is missing", () => {
    expect(kegEventUnavailable({ activePools: 0, locations: 1 })).toMatch(/pool in service/);
    expect(kegEventUnavailable({ activePools: 1, locations: 0 })).toMatch(/location/);
    expect(kegEventUnavailable({ activePools: 0, locations: 0 })).toMatch(/pool in service.*location|location.*pool in service/);
    expect(kegEventUnavailable({ activePools: 1, locations: 1 })).toBeNull();
  });

  it("names what a bin move is missing; an empty location is an empty state instead (#1154)", () => {
    const bins = [{ id: "a", name: "Cold" }, { id: "b", name: "Dry" }];
    expect(toLocationBinsViewProps({ bins: bins.slice(0, 1), stock: [{ bin_id: "a", kind: "sku" as const, name: "Lantern Pils · Case", keg_size: null, lot_code: null, qty: 1, unit: "case" }] }).moveUnavailable).toMatch(/two bins/);
    expect(toLocationBinsViewProps({ bins, stock: [] }).moveUnavailable).toBeNull();
    expect(toLocationBinsViewProps({ bins, stock: [] }).empty?.title).toBe("Nothing is stored in these bins yet");
    expect(toLocationBinsViewProps({ bins, stock: [{ bin_id: "a", kind: "sku" as const, name: "Lantern Pils · Case", keg_size: null, lot_code: null, qty: 1, unit: "case" }] }).moveUnavailable).toBeNull();
  });

  it("requires a customer only for shipped and returned", () => {
    expect(needsKegCustomer("shipped")).toBe(true);
    expect(needsKegCustomer("returned")).toBe(true);
    expect(needsKegCustomer("lost")).toBe(false);
  });
});

describe("Keg fleet shared fields", () => {
  const blankPool: KegPoolValue = { name: "A", kind: "owned", vendorId: "", perFill: "", deposit: "0.00", active: true };
  const poolFields = (kind: KegPoolValue["kind"], perFillSaved = false) => createElement(KegPoolFields, { value: { ...blankPool, kind }, vendors: [], editing: perFillSaved, perFillSaved, onChange: () => {} });

  it("shows the reason in place of a hidden Record keg event", () => {
    const out = html(createElement(KegFleetView, {
      model: toKegFleetViewProps({ pools: [], navRows: [], eventUnavailable: "Add a keg pool in service first." }),
      eventForm: createElement(KegEventForm, { ...eventInput, label: "Open event form" }),
    }));
    expect(out).toContain("Record keg event");
    expect(out).toContain("Add a keg pool in service first.");
    expect(out).not.toContain("Open event form");
  });

  it("labels the pool and event controls", () => {
    const pool = html(createElement(KegPoolFields, { value: kegPoolValue, vendors: kegPoolVendors, editing: true, onChange: () => {} }));
    const event = html(createElement(KegEventFields, { value: kegEventValue, options: kegEventOptions, onChange: () => {} }));
    for (const label of ["Pool name", "Kind", "Vendor", "Per-fill cost ($)", "Deposit per keg ($)"]) expect(pool).toContain(label);
    for (const label of ["Keg pool", "Size", "Bin", "Customer", "Kegs", "Note"]) expect(event).toContain(label);
  });

  it("Location bins shows why Move stock is unavailable instead of the form", () => {
    const out = html(createElement(LocationBinsView, { model: { rows: [], moveUnavailable: "Moving stock needs at least two bins at this location. Add a bin first." }, footer: createElement("button", null, "live form") }));
    expect(out).toContain("Move stock");
    expect(out).toContain("Add a bin first.");
    expect(out).not.toContain("live form");
  });

  it("says which pools each money field applies to, and why an owned pool has no vendor (#1119)", () => {
    const fields = (kind: KegPoolValue["kind"]) => html(poolFields(kind));
    const owned = fields("owned");
    expect(owned).toContain("None · the brewery owns these kegs");
    expect(owned).not.toContain("owned pools have no vendor");
    for (const kind of ["owned", "leased"] as const) {
      const optional = fields(kind);
      expect(optional).toContain("Per-fill cost ($) · optional");
      expect(optional).toContain('placeholder="Not set"');
      expect(optional).toMatch(/id="pool-per-fill"[^>]*value=""/);
      expect(optional.match(/<input\b[^>]*id="pool-per-fill"[^>]*>/)?.[0]).not.toMatch(/\brequired(?:=|\s|>)/);
    }
    // The required field's own marker says "(required)", so the label does not.
    expect(fields("pay_per_fill")).toMatch(/>Per-fill cost \(\$\)<\/label>/);
    expect(fields("pay_per_fill").match(/<input\b[^>]*id="pool-per-fill"[^>]*>/)?.[0]).toMatch(/\brequired(?:=|\s|>)/);
    expect(helpTexts(poolFields("owned"))).toMatchObject({
      "Per-fill cost ($) · optional": "Blank means not set, not $0.00.",
      "Deposit per keg ($)": "Charged on wholesale orders for each keg from this pool. $0.00 is no deposit.",
    });
  });

  it("asks for a per-fill cost that was saved before, since update_keg_pool keeps the old one when it gets none", () => {
    const saved = poolFields("owned", true);
    expect(html(saved)).toMatch(/<input(?=[^>]*id="pool-per-fill")[^>]* required=""/);
    expect(helpTexts(saved)["Per-fill cost ($)"]).toBe("What each fill costs. Enter 0.00 only if the cost is known to be zero.");
    // Until then the page warns that saving one is for good.
    expect(html(poolFields("owned"))).toContain("Once saved, it can be changed but not cleared.");
    expect(html(saved)).not.toContain("Once saved");
    expect(kegPoolFieldErrors(blankPool, true).perFill).toBe("Enter the per-fill cost.");
    expect(kegPoolFieldErrors(blankPool).perFill).toBeUndefined();
    expect(kegPoolFieldErrors({ ...blankPool, perFill: "0.00" }, true)).toEqual({});
  });

  it("shows a known-zero per-fill cost as a value, not missing cost", () => {
    const out = html(createElement(KegPoolFields, { value: { name: "A", kind: "pay_per_fill", vendorId: "v", perFill: "0.00", deposit: "0.00", active: true }, vendors: [{ value: "v", label: "Vendor" }], onChange: () => {} }));
    expect(out).toMatch(/id="pool-per-fill"[^>]*value="0\.00"/);
    expect(out).toMatch(/id="pool-deposit"[^>]*value="0\.00"/);
  });

  it("pool and event fields are E controls, with an In service switch", () => {
    const pool = html(createElement(KegPoolFields, { value: { name: "A", kind: "owned", vendorId: "", perFill: "", deposit: "30.00", active: true }, vendors: [], editing: true, onChange: () => {} }));
    expect(pool).toContain('role="switch"');
    // Radix's Switch carries its own aria-hidden checkbox; a raw one would not be hidden.
    expect(pool).not.toMatch(/<input type="checkbox"(?![^>]*aria-hidden)/);
    const event = html(createElement(KegEventFields, { value: { poolId: "p", kegSize: "half_bbl", reason: "acquired", locationId: "", binId: "", customerId: "", qty: "", note: "" }, options: { pools: [{ value: "p", label: "Owned" }], locations: [], bins: [], customers: [] }, onChange: () => {} }));
    expect(event).toContain('id="keg-reason"');
    expect(event).not.toContain("Customer");
  });

  it("live forms delegate to shared controls rather than drawing raw controls", () => {
    const pool = src("app/(app)/kegs/pool-form.tsx");
    expect(pool).toMatch(/<KegPoolFields\b/);
    expect(pool).not.toMatch(/components\/ui\/(select|input|label)"/);
    expect(pool).not.toMatch(/<input\b/);
    const event = src("app/(app)/kegs/event-form.tsx");
    expect(event).toMatch(/<KegEventPresentation\b/);
    expect(event).not.toMatch(/components\/ui\/(select|input|label)"/);
    expect(event).not.toMatch(/<input\b/);
    expect(src("app/(app)/locations/move-stock-form.tsx")).not.toMatch(/components\/ui\/(select|input|label)"/);
    expect(src("app/(app)/locations/move-stock-form.tsx")).toMatch(/<MoveStockFields\b/);
    expect(src("app/(app)/kegs/page.tsx")).toMatch(/kegEventUnavailable/);
  });
});

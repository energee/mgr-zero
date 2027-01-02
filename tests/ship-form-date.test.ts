// Ship order's form. Shipped on: only a day someone picked is sent, and the calendar follows the brewery's current day.
// Enter in a box never ships (#2459).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ComponentProps, ReactElement } from "react";

const harness = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, run: vi.fn() }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between the two renders of one form.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => { harness.slots[slot] = value; }];
  },
  useEffect: () => {},
}));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, error: null, run: harness.run, setError: vi.fn() }) }));

import { ShipForm, type ShippingSnapshot } from "@/app/(app)/orders/[id]/ship-form";

const snapshot = {
  order: { id: "order", order_no: 7, kind: "wholesale", from_location_id: "w", to_location_id: null },
  lines: [{ id: "a", sku_id: "sku", qty_ordered: 3, qty_picked: 3, qty_shipped: null, skus: { name: "Hazy IPA case" } }],
  locations: [{ id: "w", name: "Warehouse" }],
} as ShippingSnapshot;
const available = { bins: [{ id: "bin", name: "Cold", location_id: "w" }], destinationBins: [],
  stock: [{ stock_id: "sku", bin_id: "bin", lot_id: null, kind: "sku" as const, keg_size: null, name: "Hazy IPA case", unit: "case", lot_code: null, qty: 9 }] };

type View = { shippedOn: string; today: string; onShippedOn: (value: string) => void; reason?: string };
/** The form ShipForm draws for the order's current lines. */
function innerForm(props: ComponentProps<typeof ShipForm>) {
  const inner = ShipForm(props);
  return (inner.type as (props: unknown) => ReactElement)(inner.props);
}
function render() {
  harness.next = 0;
  const form = innerForm({ snapshot, available, timeZone: "America/New_York", canCancel: false }) as ReactElement<{ onSubmit: (event: unknown) => void; children: ReactElement<View> }>;
  return { view: form.props.children.props, submit: () => form.props.onSubmit({ preventDefault: () => {} }) };
}
const sentDay = () => (harness.run.mock.calls[0][1] as { shippedOn?: string }).shippedOn;

beforeEach(() => { harness.slots = []; harness.run.mockReset(); vi.useFakeTimers(); vi.setSystemTime("2027-01-01T04:30:00Z"); });
afterEach(() => { vi.useRealTimers(); });

it("leaves the date out when nobody picked one, so a page left open past midnight ships on the new day", () => {
  expect(render().view).toMatchObject({ shippedOn: "2026-12-31", today: "2026-12-31" });
  vi.setSystemTime("2027-01-01T05:30:00Z");
  const { view, submit } = render();
  expect(view).toMatchObject({ shippedOn: "2027-01-01", today: "2027-01-01" });
  submit();
  expect(sentDay()).toBeUndefined();
});

it("keeps and sends a picked day across midnight", () => {
  render().view.onShippedOn("2026-12-31");
  vi.setSystemTime("2027-01-01T05:30:00Z");
  const { view, submit } = render();
  expect(view).toMatchObject({ shippedOn: "2026-12-31", today: "2027-01-01" });
  submit();
  expect(sentDay()).toBe("2026-12-31");
});

it("withholds Ship order when the picked day is cleared", () => {
  render().view.onShippedOn("");
  const { view, submit } = render();
  expect(view.reason).toContain("a shipped date");
  submit();
  expect(harness.run).not.toHaveBeenCalled();
});

it.each(["wholesale", "taproom_transfer"])("does not submit a %s order when Enter is pressed in a box (#2459)", kind => {
  harness.next = 0;
  const form = innerForm({ snapshot: { ...snapshot, order: { ...snapshot.order, kind } }, available, timeZone: "America/New_York", canCancel: false }) as ReactElement<{ onKeyDown?: (event: unknown) => void }>;
  /** Whether the form stops the browser's own response to a key, which for Enter in a box is to submit. */
  const stops = (key: string, tagName: string) => {
    const preventDefault = vi.fn();
    form.props.onKeyDown?.({ key, target: { tagName }, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  expect(stops("Enter", "INPUT")).toBe(true);
  expect(stops("Enter", "BUTTON")).toBe(false);
  expect(stops("Tab", "INPUT")).toBe(false);
});

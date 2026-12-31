// A Schedule run sheet opened from a tank's link drops `?schedule=` once it is
// saved or closed, so a reload does not reopen it empty for the same tank.
import { beforeEach, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const { router, form, sheet, command } = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  form: { open: true, submitting: false, busy: false, error: null, setError: vi.fn(), setOpen: vi.fn(), submit: vi.fn(), onSuccess: () => {} },
  sheet: { onOpenChange: (open: boolean) => { void open; } },
  command: { name: "", build: (): unknown => undefined },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: (name: string, options: { onSuccess: () => void; build: () => unknown }) => {
  Object.assign(command, { name, build: options.build });
  return Object.assign(form, { onSuccess: options.onSuccess });
} }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: undefined, error: null }) }));
vi.mock("@/components/mgr/command-form", () => ({ CommandForm: (props: typeof sheet & { children: ReactNode }) => { Object.assign(sheet, props); return props.children; }, CommandFormFooter: () => null, CommandFormMessage: () => null }));
import { ScheduleRunForm } from "@/app/(app)/packaging/schedule-run-form";

const render = (sourceOccupancyId?: string) => renderToStaticMarkup(createElement(ScheduleRunForm, { brands: [], occupancies: [], skus: [], catalogHref: null, today: "2026-12-24", sourceOccupancyId }));
beforeEach(() => { vi.clearAllMocks(); form.submitting = false; });

it("replaces an existing plan rather than creating a run or revalidating its unchanged unavailable tank", () => {
  const html = renderToStaticMarkup(createElement(ScheduleRunForm, {
    brands: [{ id: "brand", name: "Proof beer" }], occupancies: [],
    skus: [{ id: "case", name: "Proof cases", brand_id: "brand", format_volume: { bbl_per_unit: 0.1 } }],
    catalogHref: null, today: "2026-12-29",
    edit: { runId: "saved-run", draft: { brandId: "brand", occupancyId: "ended-source", plannedOn: "2026-12-24", qty: { case: "10" } } },
  }));
  expect(command.name).toBe("update_packaging_run");
  expect(command.build()).toEqual({ runId: "saved-run", requireUnstarted: true, outputs: [{ skuId: "case", qtyPlanned: 10 }] });
  expect(html).toContain('value="10"');
  expect(html).toContain("planned tank is no longer available");
  expect(html).not.toContain("No source yet");
  expect(html).not.toContain('id="schedule-run-brand"');
});

it("drops the link after a save and after a close", () => {
  render("tank");
  form.onSuccess();
  sheet.onOpenChange(false);
  expect(router.replace.mock.calls).toEqual([["/packaging", { scroll: false }], ["/packaging", { scroll: false }]]);
});

it("keeps the link while a save is in flight, and leaves the address alone without one", () => {
  form.submitting = true;
  render("tank");
  sheet.onOpenChange(false);
  form.submitting = false;
  render();
  form.onSuccess();
  sheet.onOpenChange(false);
  expect(router.replace).not.toHaveBeenCalled();
});

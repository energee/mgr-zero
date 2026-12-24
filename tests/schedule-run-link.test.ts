// A Schedule run sheet opened from a tank's link drops `?schedule=` once it is
// saved or closed, so a reload does not reopen it empty for the same tank.
import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const { router, form, sheet } = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  form: { open: true, submitting: false, error: null, setOpen: vi.fn(), submit: vi.fn(), onSuccess: () => {} },
  sheet: { onOpenChange: (_open: boolean) => {} },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: (_name: string, options: { onSuccess: () => void }) => Object.assign(form, { onSuccess: options.onSuccess }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: undefined, error: null }) }));
vi.mock("@/components/mgr/command-form", () => ({ CommandForm: (props: typeof sheet) => { Object.assign(sheet, props); return null; }, CommandFormFooter: () => null, CommandFormMessage: () => null }));
import { ScheduleRunForm } from "@/app/(app)/packaging/schedule-run-form";

const render = (sourceOccupancyId?: string) => renderToStaticMarkup(createElement(ScheduleRunForm, { brands: [], occupancies: [], skus: [], catalogHref: null, today: "2026-12-24", sourceOccupancyId }));
beforeEach(() => { vi.clearAllMocks(); form.submitting = false; });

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

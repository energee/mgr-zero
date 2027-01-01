// tests/new-batch-dialog.test.ts — #1127: the live New batch dialog
// (app/(app)/batches/new-batch-form.tsx) is titled "New batch" once and
// commits with "Schedule batch". CommandForm is stubbed to draw its title and
// body inline, because the real one portals and paints closed on the server.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const replace = vi.fn();
let closeForm: () => void;
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh() {} }) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "b", useCommandContext: () => ({ actorId: "a", breweryId: "b" }) }));
vi.mock("@/components/mgr/command-form", async (original) => {
  const real = await original<typeof import("@/components/mgr/command-form")>();
  return { ...real, CommandForm: ({ open, onOpenChange, title, children }: { open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; children: ReactNode }) => {
    closeForm = () => onOpenChange(false);
    return open ? createElement("div", { role: "dialog" }, createElement("h2", null, title), children) : null;
  } };
});
import { NewBatchForm } from "@/app/(app)/batches/new-batch-form";
beforeEach(() => { replace.mockClear(); });

it("opens a blank form from Today and removes its trigger when closed", () => {
  const props = { brands: [], recipeVersions: [], brandsHref: null };
  const linked = renderToStaticMarkup(createElement(NewBatchForm, { ...props, openFromLink: true }));
  expect(linked).toContain('role="dialog"');
  expect(linked).toContain("Not decided");
  closeForm();
  expect(replace).toHaveBeenCalledExactlyOnceWith("/batches", { scroll: false });
  const plain = renderToStaticMarkup(createElement(NewBatchForm, props));
  expect(plain).not.toContain('role="dialog"');
});

it("names the dialog New batch once and labels its submit Schedule batch", () => {
  const html = renderToStaticMarkup(createElement(NewBatchForm, { brands: [], recipeVersions: [], brandsHref: null, openFromLink: true }));
  expect(html).toContain("<h2>New batch</h2>");
  expect(html.split("New batch")).toHaveLength(2);
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Schedule batch<\/button>/);
});

it("starts on the linked recipe version and its brand (the Recipe page's Schedule batch, #1581)", () => {
  const brands = [{ id: "b-terra", name: "Terra" }, { id: "b-rein", name: "Rein" }];
  const recipeVersions = [{ id: "v-terra", label: "Terra v1", brandId: "b-terra" }, { id: "v-rein", label: "Rein v2", brandId: "b-rein" }];
  const linked = renderToStaticMarkup(createElement(NewBatchForm, { brands, recipeVersions, brandsHref: null, recipeVersionId: "v-terra" }));
  expect(linked).toContain("Terra v1");
  expect(linked).toMatch(/>Terra</);
  expect(linked).not.toContain("Not decided");
  const plain = renderToStaticMarkup(createElement(NewBatchForm, { brands, recipeVersions, brandsHref: null }));
  expect(plain).not.toContain("Terra v1");
});

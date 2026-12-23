// tests/command-form-message.test.ts — the shared submit-feedback element
// every command form renders (docs/audits 2026-09-05, accessibility #1/#2):
// an error is a live `role="alert"`, a soft warning a polite `role="status"`,
// so screen readers announce what a sighted user sees after Save.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";

it("marks the shared action row, so the form's body can hold it on screen as it does E.pin", () => {
  for (const row of [createElement(CommandFormFooter, null, "Save"), E.pin("Save")]) expect(renderToStaticMarkup(row)).toMatch(/data-pin="true"[^>]*>Save</);
});

describe("CommandFormMessage", () => {
  it("routes the shared pointer Close control through the controlled form boundary", () => {
    const source = readFileSync("components/mgr/command-form.tsx", "utf8");
    expect(source).toContain('type="button"');
    expect(source).toContain("onClick={() => onClose?.(false)}");
    for (const boundary of ["SheetContent", "DialogPrimitive.Content"]) {
      const body = source.split(`<${boundary}`)[1].split(`</${boundary}>`)[0];
      expect(body).toMatch(/<FormClose\b[^>]*onClose=\{onOpenChange\}/);
    }
    expect(source).toContain('variant="ghost" size="icon-sm"');
    expect(source).not.toContain('variant="destructive"');
  });

  it("renders an error as role=alert", () => {
    const html = renderToStaticMarkup(createElement(CommandFormMessage, { error: "Save failed" }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Save failed");
    expect(html).toContain("text-destructive");
  });

  it("renders a warning as a polite status", () => {
    const html = renderToStaticMarkup(createElement(CommandFormMessage, { tone: "warning" }, "ATP negative for Pale Ale"));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("ATP negative for Pale Ale");
    expect(html).not.toContain('role="alert"');
  });

  it("scrolls a new error into view in its dialog, never on a page, and leaves a warning where it is", () => {
    const ref = (props: Parameters<typeof CommandFormMessage>[0]) => (CommandFormMessage(props) as ReactElement<{ ref?: (node: unknown) => void }>).props.ref;
    const message = (inDialog: boolean) => ({ closest: (selector: string) => (inDialog && selector === '[role="dialog"]' ? {} : null), scrollIntoView: vi.fn() });
    const [inDialog, onPage] = [message(true), message(false)];
    for (const node of [inDialog, onPage]) ref({ error: "Save failed" })!(node);
    expect(inDialog.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(onPage.scrollIntoView).not.toHaveBeenCalled();
    // React calls a ref with null when the message leaves; that must not throw.
    expect(() => ref({ error: "Save failed" })!(null)).not.toThrow();
    expect(ref({ tone: "warning", children: "Low stock" })).toBeUndefined();
  });

  it("renders nothing when there is no message", () => {
    expect(renderToStaticMarkup(createElement(CommandFormMessage, { error: null }))).toBe("");
  });
});

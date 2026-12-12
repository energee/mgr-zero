// tests/command-form-drag.test.ts — the desk form dialog can be dragged by its
// title bar and does not blur the page behind it, so a sheet that changes the
// page as it is typed (Recipe numbers) can be moved off the figures it changes.
// The pointer handling is DOM behavior checked by eye (AGENTS.md step 4); this
// pins how far a drag may go, where a dragged dialog is held, and that the
// dialog draws no blur.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dragWithin, pinnedAt } from "@/components/mgr/command-form";

const viewport = { width: 1000, height: 800 };
/** The dialog where it was grabbed. */
const grabbed = { left: 300, top: 200, right: 700, bottom: 600 };

describe("dragging the form dialog", () => {
  it("follows the pointer while the dialog stays on screen", () => {
    expect(dragWithin(grabbed, { x: 120, y: -50 }, viewport)).toEqual({ x: 120, y: -50 });
  });

  it("stops at each edge of the window, so the title bar can always be reached", () => {
    expect(dragWithin(grabbed, { x: 900, y: 900 }, viewport)).toEqual({ x: 300, y: 200 });
    expect(dragWithin(grabbed, { x: -900, y: -900 }, viewport)).toEqual({ x: -300, y: -200 });
  });

  it("holds a dragged dialog by its top left corner, so a form that grows goes down and not off the top", () => {
    const held = pinnedAt(120, 0);
    expect(held.translate).toBe("none");
    expect(held.left).toMatch(/^min\(120px, /);
    expect(held.top).toMatch(/^min\(0px, /);
  });

  it("caps a held dialog's height at the room under its top edge, so its footer stays in the window", () => {
    const { top, maxHeight } = pinnedAt(120, 300);
    expect(maxHeight).toBe(`min(90svh, calc(100dvh - ${top}))`);
  });

  // shadcn's DialogContent and DialogOverlay carry the blur; the desk dialog is composed from the primitive instead.
  it("draws no blur over the page behind it", () => {
    expect(readFileSync("components/mgr/command-form.tsx", "utf8")).not.toMatch(/backdrop-blur|<Dialog(Content|Overlay)\b/);
  });
});

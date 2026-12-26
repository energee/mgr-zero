// tests/help-tip.test.ts — the ⓘ behind E.help: which presses open it, and what it says.
// React's state is a plain slot here, so a press can be followed without a browser.
import { beforeEach, describe, expect, it, vi } from "vitest";

const tooltip = vi.hoisted(() => ({ open: false, refs: [] as { current: unknown }[], next: 0 }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useState: () => [tooltip.open, (next: boolean) => { tooltip.open = next; }],
  useRef: (initial: unknown) => tooltip.refs[tooltip.next++] ??= { current: initial },
}));
import { HelpTip } from "@/components/mgr/help-tip";

function draw() {
  tooltip.next = 0;
  const { onOpenChange, children: [trigger, content] } = HelpTip({ label: "About Terms", children: "Days until an invoice is due." }).props.children.props;
  return { onOpenChange, button: trigger.props.children.props, content: content.props };
}
/** Pointer down, whatever the browser does in between, then the click. */
function press(pointerType: "touch" | "mouse", between = () => {}) {
  draw().button.onPointerDown({ pointerType, preventDefault() {} });
  between();
  draw().button.onClick({ preventDefault() {} });
}
beforeEach(() => { tooltip.open = false; tooltip.refs = []; });

describe("the ⓘ", () => {
  it("names itself and holds its text", () => {
    expect(draw().button["aria-label"]).toBe("About Terms");
    expect(draw().content.children).toBe("Days until an invoice is due.");
  });

  it("opens on a tap and closes on the next", () => {
    press("touch");
    expect(tooltip.open).toBe(true);
    press("touch");
    expect(tooltip.open).toBe(false);
  });

  it("stays open on a tap that also focused it, which opens a tooltip by itself", () => {
    press("touch", () => draw().onOpenChange(true));
    expect(tooltip.open).toBe(true);
  });

  it("stays open when a mouse clicks what its hover opened, also on a tablet", () => {
    draw().onOpenChange(true);
    press("mouse");
    expect(tooltip.open).toBe(true);
  });

  it("opens from the keyboard, also after a tap closed it", () => {
    press("touch"); press("touch");
    draw().button.onClick({ preventDefault() {} });
    expect(tooltip.open).toBe(true);
  });
});

// tests/step-quantity.test.ts — which keys step a number field (StepQuantity), and by how much.
// The server render has no input element, so the refs hold a plain one.
import { expect, it, vi } from "vitest";

const input = vi.hoisted(() => ({ value: "2.5", readOnly: false, matches: () => false, setCustomValidity() {} }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useRef: () => ({ current: input }), useId: () => "id", useEffect() {}, useState: (initial: unknown) => [initial, () => {}],
}));
import { StepQuantity } from "@/components/mgr/qty";

function press(key: string, compact = false) {
  const onChange = vi.fn(), preventDefault = vi.fn();
  const [drawn] = StepQuantity({ label: "Price", value: "2.5", step: 0.01, compact, onChange }).props.children;
  const field = compact ? drawn : drawn.props.children[1];
  field.props.onKeyDown?.({ key, preventDefault });
  return { value: onChange.mock.calls[0]?.[0], leftToBrowser: preventDefault.mock.calls.length === 0 };
}

it("steps by one on the up and down arrows, as the −/+ buttons do, and leaves every other key alone", () => {
  expect(press("ArrowUp")).toEqual({ value: "3.5", leftToBrowser: false });
  expect(press("ArrowDown")).toEqual({ value: "1.5", leftToBrowser: false });
  expect(press("ArrowLeft")).toEqual({ value: undefined, leftToBrowser: true });
});

it("leaves a compact number, such as a recipe's, to the browser's own small step", () => {
  expect(press("ArrowUp", true)).toEqual({ value: undefined, leftToBrowser: true });
});

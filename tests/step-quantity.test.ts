// tests/step-quantity.test.ts — which keys step a number field (StepQuantity), and by how much.
// The server render has no input element, so the refs hold a plain one.
import { expect, it, vi } from "vitest";

const input = vi.hoisted(() => ({ value: "2.5", readOnly: false, matches: () => false, setCustomValidity() {} }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useRef: () => ({ current: input }), useId: () => "id", useEffect() {}, useState: (initial: unknown) => [initial, () => {}],
}));
import { StepQuantity } from "@/components/mgr/qty";

function press(key: string, props: Partial<Parameters<typeof StepQuantity>[0]> = {}) {
  const onChange = vi.fn(), preventDefault = vi.fn();
  input.value = props.value ?? "2.5";
  const [drawn] = StepQuantity({ label: "Price", value: input.value, step: 0.01, onChange, ...props }).props.children;
  const [minus, field, plus] = props.compact ? [undefined, drawn] : drawn.props.children;
  if (key === "−") { if (!minus.props.disabled) minus.props.onClick(); }
  else if (key === "+") { if (!plus.props.disabled) plus.props.onClick(); }
  else field.props.onKeyDown?.({ key, preventDefault });
  return { value: onChange.mock.calls[0]?.[0], leftToBrowser: preventDefault.mock.calls.length === 0 };
}

it("steps by one on the up and down arrows, as the −/+ buttons do, and leaves every other key alone", () => {
  expect(press("ArrowUp")).toEqual({ value: "3.5", leftToBrowser: false });
  expect(press("ArrowDown")).toEqual({ value: "1.5", leftToBrowser: false });
  expect(press("ArrowLeft")).toEqual({ value: undefined, leftToBrowser: true });
});

it("starts a blank temperature from its prior reading, but never invents one", () => {
  const temperature = { value: "", min: 25, max: 212, startingValue: 68 };
  expect(press("+", temperature).value).toBe("69");
  expect(press("−", temperature).value).toBe("67");
  expect(press("ArrowUp", temperature).value).toBe("69");
  expect(press("+", { ...temperature, startingValue: null }).value).toBe("");
  expect(press("+", { ...temperature, value: "70" }).value).toBe("71");
});

it("leaves a compact number, such as a recipe's, to the browser's own small step", () => {
  expect(press("ArrowUp", { compact: true })).toEqual({ value: undefined, leftToBrowser: true });
});

it("moves a fine-step field by its own step, on the arrows and on −/+, where one would jump to a limit", () => {
  const extract = { value: "1.04", min: 1, max: 1.05, step: 0.001, fineStep: true };
  for (const key of ["ArrowUp", "+"]) expect(press(key, extract).value, key).toBe("1.041");
  for (const key of ["ArrowDown", "−"]) expect(press(key, extract).value, key).toBe("1.039");
});

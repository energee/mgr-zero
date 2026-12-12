import { E, type FieldControls } from "@/components/mgr/e";
import { US_STATE_CODES } from "@/lib/mgr/enums";

const stateOptions = US_STATE_CODES.map(value => ({ value, label: value }));

/** The allowed state list used by customer addresses and compliance records.
 *  Pass `required` in controls: the shared field label marks it (required). */
export function UsStateField({ value, controls }: { value: string; controls?: FieldControls }) {
  const invalid = value !== "" && !US_STATE_CODES.some(state => state === value);
  return E.pick("State", value, stateOptions, {
    ...controls,
    placeholder: "Choose a state",
    error: controls?.error ?? (invalid ? "Choose a US state from the list." : undefined),
  });
}

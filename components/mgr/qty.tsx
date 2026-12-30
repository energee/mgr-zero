// components/mgr/qty.tsx — shared quantity controls and segmented tabs.
// Views import Qty directly for a labeled quantity with a unit addon.
// VolumeField composes Qty with radios for its unit choice; E.edit and E.stq
// use StepQuantity. Price groups import TabBar directly for channel tabs.
"use client";
import type { FieldControls } from "@/components/mgr/e";
import { numberNotationError, stepQuantity } from "@/lib/mgr/quantity-input";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

/** Keep the lexical error on the input as well as on screen, including uncontrolled fixtures. */
function useNumberNotation(input: RefObject<HTMLInputElement | null>, value: string | undefined, initialValue = "") {
  const [typed, setTyped] = useState(initialValue);
  const error = numberNotationError(value ?? typed);
  const errorId = useId();
  useEffect(() => { input.current?.setCustomValidity(error ?? ""); }, [error, input]);
  function changed(next: string) {
    input.current?.setCustomValidity(numberNotationError(next) ?? "");
    if (value === undefined) setTyped(next);
  }
  return { error, errorId, changed };
}

/** The same stepper for controlled forms and uncontrolled inventory fields. `compact` draws the input without its
 *  −/+ buttons, for a dense sheet of short numbers (Recipe numbers); the same input, bounds and notation error.
 *  The −/+ buttons say which field they step ("Decrease Line 1 quantity"), named from the input's own name. They are
 *  not Tab stops: the arrow keys step the input as the buttons do, by one, or by the field's own `step` with `fineStep`.
 *  A compact input has no buttons to match, so its arrow keys keep the field's own `step`. */
export function StepQuantity({ label, value, defaultValue, onChange, compact, fineStep, startingValue, ...attributes }: Omit<FieldControls, "hideLabel" | "error"> & { label: string; value?: string; defaultValue?: string }) {
  const input = useRef<HTMLInputElement>(null);
  // The input's accessible name: an explicit aria-label replaces the label on the input below.
  const name = attributes["aria-label"] ?? label;
  const notation = useNumberNotation(input, onChange ? value : undefined, value ?? defaultValue);
  const notationError = attributes["aria-invalid"] ? undefined : notation.error;
  const current = !value?.trim() && startingValue !== undefined ? startingValue : Number(value);
  const step = (direction: -1 | 1) => {
    const field = input.current;
    if (!field || field.matches(":disabled") || field.readOnly || notation.error) return;
    const change = direction * (fineStep ? Number(attributes.step) : 1);
    const next = stepQuantity(field.value, change, attributes.min === undefined ? undefined : Number(attributes.min), attributes.max === undefined ? undefined : Number(attributes.max), startingValue);
    if (onChange) onChange(next);
    else field.value = next;
  };
  const stepOnArrow = (event: KeyboardEvent) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    step(event.key === "ArrowUp" ? 1 : -1);
  };
  // Grows with its digits (field-sizing) so a long quantity is not cut off (#493).
  // eslint-disable-next-line no-restricted-syntax -- Shared E numeric primitive; native spinners are hidden.
  const control = <Input ref={input} type="number" inputMode="decimal" step="any" aria-label={label} {...attributes}
    aria-invalid={Boolean(notation.error) || attributes["aria-invalid"]}
    aria-describedby={[attributes["aria-describedby"], notationError ? notation.errorId : undefined].filter(Boolean).join(" ") || undefined}
    value={onChange ? value : undefined} defaultValue={onChange ? undefined : value ?? defaultValue}
    onChange={event => { notation.changed(event.target.value); onChange?.(event.target.value); }}
    onKeyDown={compact ? undefined : stepOnArrow}
    className={cn("field-sizing-content [appearance:textfield] text-center [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none", compact ? "w-full min-w-16 tabular-nums" : "w-auto min-w-14")} />;
  return <div className="flex flex-col gap-2">{compact ? control : <ButtonGroup className="rounded-lg bg-muted [&>*]:h-7 [&>*]:border-0 [&>button]:w-9 [&>input]:bg-foreground/10! [&>input]:tabular-nums [&>button:disabled]:text-muted-foreground [&>button:disabled]:opacity-100">
    <Button type="button" variant="ghost" size="icon" tabIndex={-1} aria-label={`Decrease ${name}`} disabled={Boolean(notation.error) || attributes.disabled || attributes.readOnly || Boolean(onChange && current != null && attributes.min !== undefined && current <= Number(attributes.min))} onClick={() => step(-1)}>−</Button>
    {control}
    <Button type="button" variant="ghost" size="icon" tabIndex={-1} aria-label={`Increase ${name}`} disabled={Boolean(notation.error) || attributes.disabled || attributes.readOnly || Boolean(onChange && current != null && attributes.max !== undefined && current >= Number(attributes.max))} onClick={() => step(1)}>+</Button>
  </ButtonGroup>}{notationError && <FieldError id={notation.errorId}>{notationError}</FieldError>}</div>;
}

/** A typed quantity under its visible label: the OS keyboard is the keypad, so
 *  nothing here draws one. The label's generated id ties it to the input, so
 *  the visible text is the input's accessible name (#1115). The label is
 *  always shown. The field draws its own number-notation error under the input. */
export function Qty({
  value,
  onChange,
  unit,
  label,
}: {
  value: string;
  onChange?: (value: string) => void;
  unit?: ReactNode;
  label: string;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const notation = useNumberNotation(input, onChange ? value : undefined, value);
  return (
    <Field>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      {/* overflow-hidden: a unit addon (chips, or a TabBar) is a flex item with a
          content-based min-width, so on a narrow field it won't shrink — clip to
          the field's own border instead of letting it spill past. A clip, not a
          scroll: a unit set that outgrows the field puts an option out of reach. */}
      <InputGroup className="overflow-hidden">
        {/* eslint-disable-next-line no-restricted-syntax -- Shared quantity primitive; native spinners are hidden. */}
        <InputGroupInput
          id={inputId}
          ref={input}
          type="number"
          inputMode="decimal"
          step="any"
          value={onChange ? value : undefined}
          defaultValue={onChange ? undefined : value}
          onChange={(event) => { notation.changed(event.target.value); onChange?.(event.target.value); }}
          aria-invalid={Boolean(notation.error) || undefined}
          aria-describedby={notation.error ? notation.errorId : undefined}
          className="text-2xl font-semibold [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        {/* pr-0 for a unit switcher: a TabsList insets itself (p-[3px]), so the
            addon's default inline-end pr-2 would only double up as dead space past
            the last unit. A plain-text unit ("bbl", "SG · prior 1.021") has no
            inset of its own and keeps the padding. */}
        {unit ? <InputGroupAddon align="inline-end" className="has-[>[data-slot=tabs]]:pr-0" onClick={event => {
          // Radix radios bubble a click from their hidden form input; keep focus on the chosen radio.
          if (!(event.target as HTMLElement).closest("button, input")) input.current?.focus();
        }}>{unit}</InputGroupAddon> : null}
      </InputGroup>
      {notation.error && <FieldError id={notation.errorId}>{notation.error}</FieldError>}
    </Field>
  );
}

/** A segmented bar: a view switcher, a row filter, or the unit a quantity is
 *  entered in. Labels can differ from the keys used by hrefs and onChange.
 *
 *  Each tab's Radix value is its index, not its name: Radix builds the tab and
 *  panel ids from the value, and a name with a space ("Packaging runs") would
 *  split aria-controls into two ids that resolve to nothing. onChange still
 *  receives the name.
 *
 *  A11y: a filter that changes rows in place (Work) passes `panel`, the
 *  selected tab's content, with `label`, the tablist's name, and `onChange`,
 *  because the caller re-renders `panel` for the newly chosen tab. Every filter
 *  (a name without an href) gets a TabsContent: Radix mounts each tabpanel
 *  (empty and `hidden` unless selected), so its aria-controls resolves (#727).
 *  The panel is a gap-3 column like the page body it replaces (the bar grows to fill it,
 *  so an empty state can centre), and it is not a Tab stop
 *  (tabIndex -1) because its rows hold their own focusable actions.
 *  Without `panel` the body below is drawn outside the bar and aria-controls
 *  points at nothing: tolerable for a drawing or a bar of links. A bar of
 *  links still passes `label` alone, so its tablist has a name of its own
 *  rather than its tabs' text run together ("PrepBrew day"). A link tab is not
 *  prefetched: no route has a loading boundary, so a prefetch brings back
 *  nothing a click can use (docs/plans/hosted-latency.md, D1). VolumeField
 *  uses a named radiogroup for its unit choice instead. */
export function TabBar({
  names,
  on,
  cls,
  onChange,
  hrefs,
  labels,
  label,
  panel,
}: {
  names: string[];
  on: number;
  cls: string;
  onChange?: (value: string) => void;
  hrefs?: Record<string, string>;
  labels?: Record<string, string>;
} & ({ label?: string; panel?: never } | { label: string; panel: ReactNode; onChange: (value: string) => void })) {
  const value = String(on);
  return (
    <Tabs value={hrefs || onChange ? value : undefined} defaultValue={hrefs || onChange ? undefined : value} onValueChange={onChange && ((v) => onChange(names[Number(v)]))} className={panel === undefined ? "min-w-0" : "min-w-0 flex-1 gap-3"}>
      {/* The stock segmented control, with no borders: a muted track, and the
          selected tab lifted on it. The dark theme's stock selected tab draws
          a border, so that one is cleared. */}
      <TabsList className={cls} aria-label={label}>
        {names.map((n, i) => {
          const text = labels?.[n] ?? n;
          return <TabsTrigger key={n} value={String(i)} className="px-3 dark:data-active:border-transparent" asChild={Boolean(hrefs?.[n])}>{hrefs?.[n] ? <Link prefetch={false} href={hrefs[n]}>{text}</Link> : text}</TabsTrigger>;
        })}
      </TabsList>
      {panel === undefined ? null : names.map((n, i) => hrefs?.[n] ? null : <TabsContent key={n} value={String(i)} tabIndex={-1} className="flex flex-col gap-3">{panel}</TabsContent>)}
    </Tabs>
  );
}

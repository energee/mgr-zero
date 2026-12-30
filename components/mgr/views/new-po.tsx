// Full-page New PO and Edit PO draft form.
"use client";
import { useId, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/mgr/date-picker";
import { FieldDescription, FieldGroup } from "@/components/ui/field";
import { money, per1000Hint, PRICE_DECIMALS } from "@/lib/mgr/money";
import { pastExpectedWarning, poLineCents, poLineErrors, poTotalCents, type NewPoViewModel } from "@/lib/mgr/new-po-view";
import { noMaterialsPick } from "@/lib/mgr/materials-view";
import { useTouchedLines } from "@/lib/mgr/touched-lines";

export type NewPoControls = {
  vendor: (value: string) => void; expected: (value: string) => void;
  material: (index: number, value: string) => void; quantity: (index: number, value: string) => void;
  cost: (index: number, value: string) => void; lot: (index: number, value: string) => void;
  add: () => void; remove: (index: number) => void;
  /** Save and mark sent: save the draft, then mark it sent, in one tap. */
  saveAndSend: () => void;
};

export function NewPoView({ model, controls, messages, submitting = false, locked = false, reason }: {
  model: NewPoViewModel; controls: NewPoControls; messages?: ReactNode;
  submitting?: boolean; locked?: boolean; reason?: string | null;
}) {
  const id = useId();
  const touched = useTouchedLines(false);
  const dateWarning = pastExpectedWarning(model.expected, model.today);
  const vendorOptions = [{ value: "", label: "Select vendor", disabled: true }, ...model.vendors.map(vendor => ({ value: vendor.id, label: vendor.name }))];
  const lines = model.lines;
  const total = poTotalCents(lines);
  const materialOptions = [{ value: "", label: "Select material", disabled: true }, ...model.materials.map(material => ({
    value: material.id,
    label: material.name + (material.purchase_uom ? ` · ${material.purchase_uom}` : ""),
  }))];
  return <>
    {E.back("Purchase orders", model.title ?? "New PO", undefined, "/purchase-orders")}
    <fieldset disabled={submitting || locked} className="flex min-w-0 flex-col gap-6">
      {/* Every column may be narrower than its content, so a long vendor name shortens in its field instead of widening the page (#2819). */}
      <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {E.pick("Vendor", model.vendor, vendorOptions, {
          onChange: controls.vendor, required: true, id: `${id}-vendor`,
          empty: { text: "No vendors yet.", label: "Add a vendor", href: "/vendors" },
        })}
        <div className="flex flex-col gap-2">
          <DatePicker label="Expected · optional" value={model.expected} onChange={controls.expected} aria-describedby={model.expectedNote ? `${id}-expected-note` : undefined} />
          {model.expectedNote && <FieldDescription id={`${id}-expected-note`}>{model.expectedNote}</FieldDescription>}
        </div>
      </FieldGroup>
      {dateWarning && E.note(dateWarning)}
      <div className="flex min-w-0 flex-col gap-6">
        {lines.map((line, index) => {
          const { cost } = line;
          const amount = poLineCents(line);
          const errors = touched.shown(index) ? poLineErrors({ qty: line.qty, cost }, PRICE_DECIMALS) : {};
          const material = model.materials.find(item => item.id === line.materialId);
          const hint = material?.label ? per1000Hint(cost, material.purchase_uom_factor) : undefined;
          const hintId = `${id}-cost-${index}-per1000`;
          return <section key={line.key} aria-label={`Line ${index + 1}`} className="min-w-0">
            <FieldGroup className="grid min-w-0 grid-cols-1 gap-4 min-[390px]:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <div className="min-w-0 min-[390px]:col-span-2 lg:col-span-1">
                {E.pick("Material", line.materialId, materialOptions, {
                  onChange: value => controls.material(index, value),
                  required: true, "aria-label": `Line ${index + 1} material`, id: `${id}-material-${index}`,
                  empty: noMaterialsPick("/materials"),
                })}
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                {E.edit("Quantity", String(line.qty), "number", undefined, {
                  required: true, min: 0, step: "any", id: `${id}-qty-${index}`, "aria-label": `Line ${index + 1} quantity`,
                  onBlur: () => touched.touch(index),
                  onChange: value => controls.quantity(index, value),
                  error: errors.qty,
                  "aria-describedby": line.contractNote ? `${id}-contract-${index}` : undefined,
                })}
                {line.contractNote && <FieldDescription id={`${id}-contract-${index}`}>{line.contractNote}</FieldDescription>}
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                {E.edit("Unit cost ($)", cost, "number", undefined, {
                  onChange: value => controls.cost(index, value),
                  onBlur: () => touched.touch(index),
                  min: "0", step: "any", placeholder: "Optional", id: `${id}-cost-${index}`, "aria-label": `Line ${index + 1} unit cost`,
                  error: errors.cost, "aria-describedby": hint ? hintId : undefined,
                })}
                {hint && <FieldDescription id={hintId}>{hint}</FieldDescription>}
              </div>
            </FieldGroup>
            {amount !== undefined && <div className="mt-2">{E.polite(`Line total ${money(amount)}`)}</div>}
            {line.contractWarning && <div className="mt-2">{E.note(line.contractWarning)}</div>}
            {line.lot !== undefined && <div className="mt-4">
              {E.edit("Expected lot · optional", line.lot, "text", undefined, {
                onChange: value => controls.lot(index, value),
                id: `${id}-lot-${index}`, "aria-label": `Line ${index + 1} expected lot`,
                placeholder: "Lot named by the vendor",
              })}
            </div>}
            {model.lines.length > 1 && <Button type="button" variant="ghost" size="sm" className="mt-2" aria-label={`Remove line ${index + 1}`} onClick={() => {
              controls.remove(index);
              touched.remove(index);
            }}>Remove</Button>}
          </section>;
        })}
        <Button type="button" variant="ghost" className="w-fit" onClick={controls.add}>Add line</Button>
        {total !== undefined && E.polite(`PO total ${money(total)}`)}
        {model.breakNote && E.note(model.breakNote)}
      </div>
    </fieldset>
    {messages}
    {/* One reason line serves both verbs: they wait on the same fields. */}
    {E.pin(<>
      {E.submit("Save draft", { submitting, reason, variant: "outline" })}
      {E.submit("Save and mark sent", { type: "button", onClick: controls.saveAndSend, submitting, disabled: Boolean(reason) })}
    </>)}
  </>;
}

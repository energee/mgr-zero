"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { SubmitButton } from "@/components/mgr/submit-button";
import { PackagingMaterialActuals } from "@/components/mgr/views/packaging-materials";
import { useBrewery, useCommandContext } from "@/lib/brewery-provider";
import { command } from "@/lib/commands/client";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { formatDate } from "@/lib/date-format";
import { batchLabel, runNo } from "@/lib/mgr/doc-no";
import { finishedGoodsStart, onlyBinIn, packagingCloseReason } from "@/lib/mgr/close-packaging-run-view";
import { latePackagingConfirmationReason, latePackagingDraft } from "@/lib/mgr/late-packaging-form";
import type { LatePackagingPlan, LatePackagingSource } from "@/lib/mgr/late-packaging";
import { emptyPackagingActual, packagingActualPayload, patchActual, removeActual, suggestedPackagingActuals, type PackagingActualDraft } from "@/lib/mgr/packaging-actuals";
import { packageQtyError, type ScheduleRunData } from "@/lib/mgr/schedule-packaging-run-view";
import { bblExact } from "@/lib/volume";

type Props = {
  source: LatePackagingSource; brands: ScheduleRunData["brands"]; skus: ScheduleRunData["skus"];
  locations: { id: string; name: string }[]; bins: { id: string; location_id: string; name: string }[];
};

export function LatePackagingForm({ source, brands, skus, locations, bins }: Props) {
  const breweryId = useBrewery();
  const context = useCommandContext();
  const action = useCommandAction(source.occupancyId);
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState({ brandId: source.brandId ?? "", packagedOn: source.endedOn, lotCode: "", bestBy: "", reason: "", ...finishedGoodsStart(locations, bins) });
  const [qty, setQty] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ inputKey: string; plan: LatePackagingPlan } | null>(null);
  const [actuals, setActuals] = useState<PackagingActualDraft[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [confirmLoss, setConfirmLoss] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const inFlight = useRef(false);
  const selectedSkus = skus.filter(sku => sku.brand_id === fields.brandId);
  const draft = latePackagingDraft(source, { ...fields, qty }, skus);
  const inputKey = JSON.stringify(draft.input);
  const plan = preview?.inputKey === inputKey ? preview.plan : null;
  const retry = action.pending?.name === "record_late_packaging";
  const frozen = action.busy || action.blocked || reviewing;
  const title = source.kind === "pending" ? "Reconcile packaging" : "Record additional packaging";
  const lossLabel = source.kind === "transfer" ? "Remaining tank loss" : "Batch completion loss";
  let saveReason: string | null = draft.reason;
  if (!saveReason && !plan) saveReason = "Review packaging before recording it.";
  if (!saveReason && plan) saveReason = actualsReason(plan);
  if (!saveReason && plan) saveReason = latePackagingConfirmationReason(plan.source, fields.reason, reviewed, confirmLoss);

  function actualsReason(current: LatePackagingPlan) {
    return packagingCloseReason({
      ...fields, bblDrawn: String(current.addedBbl), locations, bins, plan: current, actuals,
      outputs: draft.input.outputs.map(output => ({ id: output.skuId, name: output.skuId, qty: String(output.qtyActual), planned: 0, recorded: null })),
    });
  }

  function invalidateReview() {
    setReviewed(false);
    setConfirmLoss(false);
    action.setError(null);
  }

  /** Fetch only on a human review or save; a changed server review always needs another explicit acknowledgement. */
  async function reviewOrSave(save: boolean) {
    if (inFlight.current || action.busy || action.blocked || draft.reason || (save && saveReason)) return;
    inFlight.current = true;
    setReviewing(true);
    action.setError(null);
    try {
      const current = await command(breweryId, "get_late_packaging_plan", draft.input, undefined, context) as LatePackagingPlan;
      setPreview({ inputKey, plan: current });
      if (!preview) setActuals(suggestedPackagingActuals(current));
      if (!save || !plan || current.reviewKey !== plan.reviewKey) {
        setReviewed(false);
        setConfirmLoss(false);
        if (save) action.setError("The packaging preview changed. Review the updated loss, yield and material sources before recording.");
        return;
      }
      const currentReason = actualsReason(current);
      if (currentReason) { action.setError(currentReason); setReviewed(false); return; }
      await action.run("record_late_packaging", {
        ...draft.input, locationId: fields.locationId, binId: fields.binId, lotCode: fields.lotCode,
        bestBy: fields.bestBy || undefined, reason: fields.reason, reviewKey: current.reviewKey,
        actuals: packagingActualPayload(actuals),
        ...(current.source.lossId && confirmLoss ? { confirmLossBbl: current.source.lossBbl } : {}),
      }, saved);
    } catch (cause) {
      action.setError(cause instanceof Error ? cause.message : "Could not review packaging.");
      setReviewed(false);
    } finally {
      inFlight.current = false;
      setReviewing(false);
    }
  }

  function saved() {
    setOpen(false);
    setQty({}); setPreview(null); setActuals([]); setReviewed(false); setConfirmLoss(false);
    setFields(previous => ({ ...previous, lotCode: "", bestBy: "", reason: "" }));
    toast.success("Packaging recorded");
  }

  function submit() {
    if (inFlight.current || action.busy) return;
    if (retry && action.pending) { void action.run(action.pending.name, action.pending.input, saved, { requestId: action.pending.requestId }); return; }
    void reviewOrSave(true);
  }

  return <div className="flex min-w-0 flex-col gap-2">
    {E.row(`${source.vesselName} · ${batchLabel(source.batchNo, source.brandName)}`, `${formatDate(source.startedOn)} – ${formatDate(source.endedOn)} · ${bblExact(source.availableBbl, 8)} available`,
      <CommandForm open={open} onOpenChange={next => { if (!next && (inFlight.current || action.busy || action.pending)) return; setOpen(next); }} title={title} wide
        trigger={<Button variant="outline" size="sm" aria-label={`${title} · ${source.vesselName} · ${formatDate(source.endedOn)}${source.lossId ? ` · loss ${bblExact(source.lossBbl, 8)}` : ""}`}>{title}</Button>}>
        <div className="flex min-w-0 flex-col gap-3">
          {E.fld("Original stay", `${source.vesselName} · ${formatDate(source.startedOn)} – ${formatDate(source.endedOn)}`)}
          {E.fld("Batch", batchLabel(source.batchNo, source.brandName))}
          {E.fld("Available for packaging", `${bblExact(source.availableBbl, 8)}`)}
          {source.lossId ? E.fld(lossLabel, bblExact(source.lossBbl, 8)) : null}
          {source.runId && source.runNo !== null ? E.info(`Reconciliation will close ${runNo(source.runNo)} using these actual package counts.`) : null}
          {E.info("Only these new packages enter finished stock. Earlier package counts, materials and unrelated losses are not reversed. Use a new, distinct lot code.")}
          {E.pick("Brand", fields.brandId, brands.map(brand => ({ value: brand.id, label: brand.name })), { disabled: frozen || !!source.brandId, required: true, onChange: brandId => { setFields(previous => ({ ...previous, brandId })); invalidateReview(); } })}
          {E.ttl("Actual packages")}
          {!selectedSkus.length ? E.info("No packages for this brand. An admin or sales member can add packages in Catalog.") : selectedSkus.map(sku => <div key={sku.id}>{E.row(sku.name, sku.formats?.package_type === "keg" ? "Whole kegs" : "Package units",
            E.edit(`Actual units · ${sku.name}`, qty[sku.id] ?? "", "number", undefined, {
              hideLabel: true, min: 0, step: sku.formats?.package_type === "keg" ? 1 : 0.01, disabled: frozen,
              error: packageQtyError(qty[sku.id] ?? "", sku.formats?.package_type === "keg"),
              onChange: value => { setQty(previous => ({ ...previous, [sku.id]: value })); invalidateReview(); },
            }))}</div>)}
          {draft.addedBbl !== undefined && Number.isFinite(draft.addedBbl) ? E.fld("New packaged volume", `${bblExact(draft.addedBbl, 8)}`) : null}
          {E.edit("Packaged on", fields.packagedOn, "date", undefined, { disabled: frozen || source.kind === "pending", required: true, onChange: packagedOn => { setFields(previous => ({ ...previous, packagedOn })); invalidateReview(); } })}
          {source.kind === "pending" ? E.info("Pending packaging is dated on the day the vessel was emptied.") : E.info("Use the actual packaging day within the original stay, not the correction entry day.")}
          {E.edit("Lot code", fields.lotCode, "text", undefined, { disabled: frozen, required: true, onChange: lotCode => setFields(previous => ({ ...previous, lotCode })) })}
          {E.edit("Best by · optional", fields.bestBy, "date", undefined, { disabled: frozen, onChange: bestBy => setFields(previous => ({ ...previous, bestBy })) })}
          {E.pick("Finished goods location", fields.locationId, locations.map(location => ({ value: location.id, label: location.name })), { disabled: frozen, required: true, onChange: locationId => setFields(previous => ({ ...previous, locationId, binId: onlyBinIn(bins, locationId) })) })}
          {E.pick("Finished goods bin", fields.binId, bins.filter(bin => bin.location_id === fields.locationId).map(bin => ({ value: bin.id, label: bin.name })), { disabled: frozen, required: true, onChange: binId => setFields(previous => ({ ...previous, binId })) })}
          {E.edit("Reason", fields.reason, "text", undefined, { disabled: frozen, required: true, onChange: reason => setFields(previous => ({ ...previous, reason })) })}
          <SubmitButton label={reviewing ? "Reviewing…" : "Review packaging"} type="button" reason={draft.reason} disabled={frozen} onClick={() => { void reviewOrSave(false); }} />
          {plan ? <>
            {E.ttl("Updated loss and yield")}
            {E.fld("Batch baseline", `${bblExact(plan.baselineBbl, 8)}`)}
            {E.fld("Previously packaged", `${bblExact(plan.packagedBbl, 8)}`)}
            {E.fld("New packages", `${bblExact(plan.addedBbl, 8)}`)}
            {E.fld(plan.source.lossId ? "Remaining recorded loss on this source" : "Unaccounted volume after packaging", bblExact(plan.revisedLossBbl, 8))}
            {E.fld("Revised packaged yield", `${plan.revisedYieldPct.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`)}
            {source.kind === "pending" ? E.info("Remaining volume is not posted as loss here. Complete the batch after reconciliation to review and account for its residual.") : null}
            <PackagingMaterialActuals plan={plan} rows={actuals} locations={locations} bins={bins} disabled={frozen}
              onChange={(key, patch) => { setActuals(previous => patchActual(previous, key, patch)); setReviewed(false); }}
              onAdd={materialId => { setActuals(previous => [...previous, emptyPackagingActual(materialId)]); setReviewed(false); }}
              onRemove={key => { setActuals(previous => removeActual(previous, key)); setReviewed(false); }} />
            <fieldset disabled={frozen} className="flex flex-col gap-3">
              <label className="flex items-center gap-3">{E.sw(reviewed, "I reviewed the updated loss, yield and material actuals", setReviewed, frozen)}I reviewed the updated loss, yield and material actuals</label>
              {plan.source.lossId ? <>
                {E.note(`${lossLabel}: ${bblExact(plan.source.lossBbl, 8)} → ${bblExact(plan.revisedLossBbl, 8)}. Confirm the new packages came from this loss.`)}
                <label className="flex items-center gap-3">{E.sw(confirmLoss, "I confirm reclassifying this previously recorded loss", setConfirmLoss, frozen)}I confirm reclassifying this previously recorded loss</label>
              </> : null}
            </fieldset>
          </> : null}
          {action.pending ? <CommandFormMessage tone="warning">An earlier request is unresolved. Inputs are preserved and frozen; retry unchanged to recover its result.</CommandFormMessage> : null}
          <CommandFormMessage error={action.error} />
          <IrreversibleSubmit type="button" label={retry ? "Retry unchanged packaging" : title} reason={retry ? null : saveReason} disabled={action.busy || reviewing || (action.blocked && !retry)} onClick={submit} />
        </div>
      </CommandForm>)}
  </div>;
}

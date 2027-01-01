// app/(app)/materials/count-form.tsx — a material count at one bin. A row's
// Count opens Cycle count for its one material; Count sheet (`sheet`) lists
// every material on the page held in the chosen bin (#1583). The count starts
// on the bin holding the most stock (countDefaultBin) of the materials listed
// when it opens, previews every counted line by itself once the counts are
// valid, then Record count sends the previewed revision with those same lines
// (#1507). Closing the sheet over typed counts asks Discard changes? first (#2770).
"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useBrewery, useCommandContext } from "@/lib/brewery-provider";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { DiscardChanges } from "@/components/mgr/discard-changes";
import { stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { CycleCountView, CycleCountFooter } from "@/components/mgr/views/cycle-count";
import { canRetireMaterialCountFailure, countDefaultBin, countLines, countLineView, countRecordedMessage, materialsHeldAt, type MaterialCountPreview } from "@/lib/mgr/cycle-count-view";
import { E } from "@/components/mgr/e";
import { command } from "@/lib/commands/client";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { finishRecovery } from "@/lib/commands/recovery";
import { submitReason } from "@/lib/mgr/submit-reason";
import type { PackName } from "@/lib/mgr/enums";

type Material = { id: string; name: string; uom: string; packSize?: number; packName?: PackName | null };
type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };
type OnHand = { material_id: string; location_id: string; bin_id: string; qty: number };
type CountInput = { locationId: string; binId: string; revision: string; lines: { materialId: string; qty: number }[] };

/** Without `sheet`, `materials` is the one material a row's Count counts, at
 *  any bin. With it, the form lists only those of `materials` held in the
 *  chosen bin. `onHand` is get_material_on_hand's rows for `materials`. */
export function CountForm({ materials, sheet = false, locations, bins, onHand }: {
  materials: Material[]; sheet?: boolean; locations: Location[]; bins: Bin[]; onHand: OnHand[];
}) {
  const formId = useId();
  const breweryId = useBrewery();
  const expectedContext = useRef(useCommandContext());
  const router = useRouter();
  const [open, setOpen] = useState(false);
  /** Discard changes? is open. */
  const [asking, setAsking] = useState(false);
  const [{ locationId, binId }, setPlace] = useState(() => countDefaultBin(onHand, locations, bins));
  const binsHere = bins.filter(bin => bin.location_id === locationId);
  // A sheet keeps each bin's draft apart; a row's Count moves its number with the bin.
  const place = sheet ? binId : "";
  const [typed, setTyped] = useState<Record<string, Record<string, string>>>({});
  const counts = typed[place] ?? {};
  // The materials whose count is typed in packs (bottles, boxes) and not in base units.
  const [packUnits, setPackUnits] = useState<Record<string, Record<string, boolean>>>({});
  const inPacks = packUnits[place] ?? {};
  const [plan, setPlan] = useState<MaterialCountPreview | null>(null);
  const [phase, setPhase] = useState<"idle" | "previewing" | "ready">("idle");
  const [error, setError] = useState<string | null>(null);
  const action = useCommandAction(sheet ? "material-count:sheet" : `material-count:${materials[0]?.id ?? "empty"}`);
  const pendingInput = action.pending?.input as CountInput | undefined;
  const { pending, failure, busy, setError: setActionError } = action;
  // This RPC replays a committed request before checking stock. Its exact stale-plan
  // refusal therefore proves rollback even when the original response was lost.
  useEffect(() => {
    if (!pending || !failure || busy || !canRetireMaterialCountFailure(failure.status ?? 0, true, failure.code, failure.message)) return;
    try { finishRecovery(sessionStorage, pending); }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : "The saved count request could not be cleared."); }
  }, [pending, failure, busy, setActionError]);
  const locked = phase === "previewing" || action.busy || action.blocked;
  const held = sheet ? new Set(materialsHeldAt(materials, onHand, locationId, binId)) : null;
  // A refresh can bring stock to zero; a typed count must still be shown and sent.
  const listed = held ? materials.filter(material => held.has(material) || (counts[material.id] ?? "") !== "") : materials;
  const lines = countLines(listed, counts, inPacks);
  // The effect below keys on this value, not on the array rebuilt each render.
  const linesKey = JSON.stringify(lines);
  const previewReason = submitReason([
    ...(locationId ? [] : ["a location"]),
    ...(binId ? [] : ["a bin"]),
    ...(lines ? [] : ["a counted quantity of zero or more"]),
  ]);

  function clearPreview() { setPlan(null); setPhase("idle"); setError(null); action.setError(null); }
  // `current` says whether the fields are still the ones previewed; a stale
  // answer is dropped, since the quantities stay editable while it loads.
  async function preview(current: () => boolean = () => true) {
    if (previewReason || locked || !lines) return;
    setPhase("previewing"); setError(null); setPlan(null);
    try {
      const next = await command(breweryId, "get_material_count_preview", { locationId, binId, lines }, undefined, expectedContext.current) as MaterialCountPreview;
      if (current()) { setPlan(next); setPhase("ready"); }
    } catch (cause) {
      if (current()) { setError(cause instanceof Error ? cause.message : "Could not preview count"); setPhase("idle"); }
    }
  }
  // Preview by itself a moment after the last change to a valid count. Every
  // field change also clears the previous preview (clearPreview).
  const previewable = open && action.pending === null && !previewReason;
  useEffect(() => {
    if (!previewable) return;
    let live = true;
    const timer = setTimeout(() => { void preview(() => live); }, 400);
    return () => { live = false; clearTimeout(timer); };
    // preview reads these same fields; re-run only when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewable, locationId, binId, linesKey]);
  const reviewed = plan !== null;
  // While a field is missing, the line beside Preview count says so for both buttons.
  const recordReason = action.pending === undefined ? "Checking saved count requests." : action.pending || previewReason ? null
    : phase === "previewing" ? "Wait for the count preview." : !reviewed ? "Preview the current quantities before recording." : null;

  async function submit(event: FormEvent) {
    event.preventDefault(); event.stopPropagation();
    if (action.busy || action.pending === undefined) return;
    const success = (sent: number, recordedBinId: string) => () => {
      const recordedPlace = sheet ? recordedBinId : "";
      const remaining = { ...typed };
      delete remaining[recordedPlace];
      const remainingPacks = { ...packUnits };
      delete remainingPacks[recordedPlace];
      const nextBin = sheet ? bins.find(bin => Object.values(remaining[bin.id] ?? {}).some(value => value !== "")) : undefined;
      setTyped(remaining); setPackUnits(remainingPacks);
      if (nextBin) setPlace({ locationId: nextBin.location_id, binId: nextBin.id });
      else setOpen(false);
      const recordedBin = sheet ? bins.find(bin => bin.id === recordedBinId) : undefined;
      const recordedLocation = locations.length > 1 ? locations.find(location => location.id === recordedBin?.location_id)?.name : undefined;
      toast.success(countRecordedMessage(sent, recordedBin?.name, recordedLocation));
      clearPreview(); router.refresh();
    };
    if (action.pending) {
      await action.run(action.pending.name, action.pending.input, success(pendingInput!.lines.length, pendingInput!.binId), { requestId: action.pending.requestId, refresh: false });
      return;
    }
    if (phase !== "ready" || !plan || !reviewed || previewReason || !lines) return;
    const recorded = await action.run("record_material_count", { locationId, binId, revision: plan.revision, lines }, success(lines.length, binId), { refresh: false });
    if (!recorded) { setPlan(null); setPhase("idle"); }
  }
  const shownLocation = pendingInput?.locationId ?? locationId;
  const shownBin = pendingInput?.binId ?? binId;
  const binQty = (materialId: string) => Number(onHand.find(row => row.material_id === materialId && row.location_id === shownLocation && row.bin_id === shownBin)?.qty ?? 0);
  const shownLines = pendingInput ? pendingInput.lines.map(line => ({
    ...countLineView(materials.find(material => material.id === line.materialId) ?? { id: line.materialId, name: `Material ${line.materialId}`, uom: "base units" }, String(line.qty), binQty(line.materialId), null),
    preview: "Saved request · quantity in base units",
  })) : listed.map(material => countLineView(material, counts[material.id] ?? "", binQty(material.id), plan, inPacks[material.id]));
  function changeOpen(next: boolean) {
    setOpen(next);
    if (action.pending) return;
    // Search and filters change the list around this mounted form, so each opening picks its bin again.
    if (next) setPlace(countDefaultBin(onHand, locations, bins));
    setTyped({}); setPackUnits({}); clearPreview();
  }
  // Only a sheet asks: a row's Count has one number to type again. A saved request keeps its own counts.
  const losesCounts = sheet && !action.pending && Object.values(typed).some(bin => Object.values(bin).some(count => count !== ""));
  return <CommandForm open={open} onOpenChange={next => {
    if (action.busy || phase === "previewing") return;
    if (!next && losesCounts) setAsking(true);
    else changeOpen(next);
  }} title={sheet ? "Count sheet" : "Cycle count"}
    trigger={sheet ? <Button variant="outline" size="sm">Count sheet</Button> : <Button variant="ghost" size="sm">{E.verb("Count", materials[0].name)}</Button>}
    footer={<>
      {E.pin(<CycleCountFooter formId={formId} submitting={action.busy} retry={Boolean(action.pending)} disabled={action.pending === undefined || (!action.pending && (phase !== "ready" || !reviewed))} reason={recordReason} />)}
      <DiscardChanges open={asking} onKeep={() => setAsking(false)} onDiscard={() => { setAsking(false); changeOpen(false); }} />
    </>}>
    <form id={formId} onKeyDown={stopEnterSubmit} onSubmit={submit} className="flex flex-col gap-3">
      <CycleCountView footer={null} model={{
        locationId: shownLocation, binId: shownBin, locations, bins: pendingInput ? bins.filter(bin => bin.location_id === shownLocation) : binsHere,
        lines: shownLines,
        empty: shownLines.length ? undefined : "No material on this list has stock in this bin.",
      }} onQuantity={(key, value) => { setTyped(current => ({ ...current, [place]: { ...current[place], [key]: value } })); clearPreview(); }}
        onUnit={(key, unitIndex) => { setPackUnits(current => ({ ...current, [place]: { ...current[place], [key]: unitIndex === 1 } })); clearPreview(); }} onBin={value => { setPlace({ locationId, binId: value }); clearPreview(); }}
        onLocation={value => { setPlace({ locationId: value, binId: bins.find(bin => bin.location_id === value)?.id ?? "" }); clearPreview(); }}
        onPreview={() => { void preview(); }} previewing={phase === "previewing"} frozen={action.blocked} submitting={action.busy} previewReason={previewReason}
        messages={<>{action.pending && <CommandFormMessage tone="warning">An earlier count request is unresolved. Retry its saved quantities and preview revision before entering another count.</CommandFormMessage>}<CommandFormMessage error={error ?? action.error} /></>} />
    </form>
  </CommandForm>;
}

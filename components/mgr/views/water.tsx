// components/mgr/views/water.tsx — Water (what a version starts from, aims
// at, and what goes in it) and Water addition (one salt or acid). The source
// is a Water profile the version picks; with none picked it reads "No source".
// The mash and sparge volumes are typed in gallons or liters; the recipe keeps gallons.
"use client";
import { Fragment, useState, type ReactNode } from "react";
import Link from "next/link";
import { E } from "@/components/mgr/e";
import { MASH_PH_BOUNDS } from "@/lib/composer/offline-policy";
import { WATER_ADDITION_STAGES, WATER_ADDITION_UNITS } from "@/lib/mgr/enums";
import { sentenceCase } from "@/lib/mgr/labels";
import { TabBar } from "@/components/mgr/qty";
import { useRememberedChoice } from "@/lib/mgr/remembered-choice";
import { ionReadout, suggestAdditions, WATER_VOLUME_UNITS, waterAdditionDetail, waterGallons, waterLiters, type SaltMaterial, type WaterAdditionFields, type WaterDraft, type WaterProfileIons } from "@/lib/mgr/recipe-process-view";
import { noMaterialsPick } from "@/lib/mgr/materials-view";
import { listRow, type ListRowProps } from "./mash-schedule";

export type NamedOption = { id: string; name: string };

type VolumeKey = "mashGal" | "spargeGal";

/** Mash and sparge water with the gal / L switch. The browser remembers the unit, so it survives the sheet closing and
 *  an addition being opened. In liters each field keeps the text as typed and patches the draft in gallons. */
function WaterVolumes({ water, onChange }: { water: Pick<WaterDraft, VolumeKey>; onChange?: (patch: Partial<WaterDraft>) => void }) {
  const [unit, setUnit] = useRememberedChoice("mgr-water-volume-unit", WATER_VOLUME_UNITS, "gal");
  const [typedLiters, setTypedLiters] = useState<Record<VolumeKey, string>>({ mashGal: "", spargeGal: "" });
  const field = (key: VolumeKey, label: string) => {
    // The typed liters stand only while they still mean the draft's gallons; after Discard or a reopen the draft wins.
    const liters = waterGallons(typedLiters[key]) === water[key] ? typedLiters[key] : waterLiters(water[key]);
    const value = unit === "gal" ? water[key] : liters;
    const changed = (next: string) => {
      if (unit === "L") setTypedLiters((typed) => ({ ...typed, [key]: next }));
      onChange?.({ [key]: unit === "gal" ? next : waterGallons(next) });
    };
    return E.edit(`${label} ${unit}`, value, "number", undefined, { onChange: onChange ? changed : undefined, min: "0", step: "any" });
  };
  return <>
    {/* The group names the switch: a TabBar with no panel has no label of its own. */}
    <div role="group" aria-label="Water volume unit">
      <TabBar names={[...WATER_VOLUME_UNITS]} on={WATER_VOLUME_UNITS.indexOf(unit)} cls="w-fit" onChange={(name) => setUnit(name as typeof unit)} />
    </div>
    {/* Keyed by unit: the inventory's fields are uncontrolled, so a new unit needs new fields to show its numbers. */}
    <Fragment key={unit}>{E.cols(field("mashGal", "Mash water"), field("spargeGal", "Sparge water"))}</Fragment>
  </>;
}

export function WaterView({ title = "Water", water, profiles, materials, header, chemistryKnown = false, profilesHref, onChange, onAdd, ...verbs }: {
  title?: string; water: WaterDraft; profiles: WaterProfileIons[]; materials: SaltMaterial[];
  /** Replaces the whole header row: undefined keeps the default E.back, null draws none
   *  (the live sheet passes null because the sheet already says Water). */
  header?: ReactNode;
  /** Live: the Water profiles page, opened in a new tab so the unsaved version draft survives. Brewer has no Catalog, so this row and the one on Recipes are Brewer's way in; inventory leaves it unlinked. */
  profilesHref?: string;
  /** The adapter's call: materials carry a salt identity (the fixture always; live once the schema has the field). Never inferred from a name. */
  chemistryKnown?: boolean;
  onChange?: (patch: Partial<WaterDraft>) => void; onAdd?: () => void;
} & ListRowProps) {
  const name = (list: NamedOption[], id: string) => list.find((x) => x.id === id)?.name ?? id;
  const target = profiles.find((p) => p.id === water.targetProfileId)?.ions;
  const source = profiles.find((p) => p.id === water.sourceProfileId)?.ions;
  const mashGal = Number(water.mashGal) || 0, spargeGal = Number(water.spargeGal) || 0;
  // A typed negative volume must never reach the formula (it throws by contract); the verb waits until the entry is corrected.
  const volumesOk = mashGal >= 0 && spargeGal >= 0 && mashGal + spargeGal > 0;
  // hidden: no salt identity yet, so neither the verb nor the read-out is drawn (#1481) · waiting: nothing valid to
  // compute against · ready: suggest and read out.
  const chemistry = !chemistryKnown ? "hidden" : target && source && volumesOk ? "ready" : "waiting";
  const readout = chemistry === "ready" ? ionReadout(water, source!, target!, materials) : [];
  return <>
    {header !== undefined ? header : E.back("Recipe", title)}
    {E.pick("Source profile", water.sourceProfileId, [{ value: "", label: "No source" }, ...(profiles.map((p) => ({ value: p.id, label: p.name })))], { onChange: onChange ? (nextValue: string) => onChange?.({ sourceProfileId: nextValue }) : undefined })}
    {E.pick("Target profile", water.targetProfileId, [{ value: "", label: "No target" }, ...(profiles.map((p) => ({ value: p.id, label: p.name })))], { onChange: onChange ? (nextValue: string) => onChange?.({ targetProfileId: nextValue }) : undefined })}
    {/* A new tab: this sheet edits an unsaved version draft, and leaving the page would drop it. */}
    {profilesHref
      ? <Link href={profilesHref} target="_blank" rel="noopener" className="block">{E.nav("Water profiles", "Add or edit a source or target")}</Link>
      : E.nav("Water profiles", "Add or edit a source or target")}
    <WaterVolumes water={water} onChange={onChange} />
    {E.edit("Target mash pH", water.targetMashPh, "number", undefined, { onChange: onChange ? (nextValue: string) => onChange?.({ targetMashPh: nextValue }) : undefined, min: MASH_PH_BOUNDS.min, max: MASH_PH_BOUNDS.max, step: "0.01" })}
    {E.ttl("Salts and acids")}
    {water.additions.map((a, i) => <Fragment key={`${i}-${a.materialId}`}>{listRow(name(materials, a.materialId), waterAdditionDetail(a), i, water.additions.length, verbs)}</Fragment>)}
    {E.row("Add addition", "Material, amount and stage", E.act("Add", "primary", undefined, onAdd))}
    {chemistry !== "hidden" && E.btn("Suggest additions", chemistry === "ready" ? "g" : "g disabled", undefined, () => onChange?.({ additions: suggestAdditions(water, source!, target!, materials) }))}
    {chemistry === "ready" && <>
      {E.ttl("Against target")}
      {readout.map((r) => <div key={r.ion}>{E.row(r.ion, r.detail, "", r.warning ? "w" : "")}</div>)}
    </>}
  </>;
}


export function WaterAdditionView({ fields, materials, materialsHref, onChange, footer }: { fields: WaterAdditionFields; materials: NamedOption[]; materialsHref?: string; onChange?: (patch: Partial<WaterAdditionFields>) => void; footer?: ReactNode }) {
  return <>
    {E.pick("Material", fields.materialId, [{ value: "", label: "Salt or acid" }, ...(materials.map((m) => ({ value: m.id, label: m.name })))], { onChange: onChange ? (nextValue: string) => onChange?.({ materialId: nextValue }) : undefined, required: true, empty: { ...noMaterialsPick(materialsHref), target: materialsHref ? "_blank" : undefined } })}
    {E.inline(
      E.edit("Amount", fields.qty, "number", undefined, { onChange: onChange ? (nextValue: string) => onChange?.({ qty: nextValue }) : undefined, required: true, min: "0", step: "any" }),
      E.pick("Unit", fields.unit, (WATER_ADDITION_UNITS.map(u => ({ value: u, label: u }))), { onChange: onChange ? (nextValue: string) => onChange?.({ unit: nextValue }) : undefined }),
    )}
    {E.pick("Stage", fields.stage, WATER_ADDITION_STAGES.map(s => ({ value: s, label: sentenceCase(s) })), { onChange: onChange ? (nextValue: string) => onChange?.({ stage: nextValue }) : undefined })}
    {footer !== undefined ? footer : E.btns([["Delete addition", "g"], "Save addition"])}
  </>;
}

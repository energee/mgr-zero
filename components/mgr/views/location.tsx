// LocationForm and first-run setup share location fields. Location detail shows bins below the facts (#1507).
import { useId, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { LocationUse } from "@/lib/mgr/enums";
import { LOCATION_USE_OPTIONS } from "@/lib/mgr/labels";
import type { LocationViewModel } from "@/lib/mgr/location-view";

// create_location seeds these three bins; the location's Bins section (admin, warehouse) edits them.
const BINS_NOTE = "Bins are the rooms and racks inside a location where stock sits. Every new location starts with Cold, Dry and Walk-in. Admin and Warehouse add, rename or remove bins on the location page.";

/** Location name and Uses, plus what a bin is. Uses takes several answers:
 *  every taproom or warehouse guard asks whether that use is among them.
 *  Fixtures pass no controls and draw the values unwired. */
export function LocationFields({ name, uses, controls = {} }: {
  name: string;
  uses: LocationUse[];
  controls?: { name?: (value: string) => void; uses?: (value: LocationUse[]) => void };
}) {
  const nameId = useId();
  const setUses = controls.uses;
  return (
    <>
      {/* Required only when wired to a form; fixtures pass no controls. */}
      {E.edit("Location name", name, "text", undefined, { id: nameId, onChange: controls.name, required: Boolean(controls.name), help: `Name the place, not a room in it. ${BINS_NOTE}` })}
      {E.picks("Uses", uses, LOCATION_USE_OPTIONS, {
        // The options are LOCATION_USES, so every picked value is a LocationUse.
        onChange: setUses ? (next) => setUses(next as LocationUse[]) : undefined,
        help: "One place can be all three. A warehouse can ship portal orders. A taproom gets the tap board, weekly count, variance and Replenishment, and is where Taproom staff see stock.",
      })}
    </>
  );
}

export function LocationView({
  model,
  headerAction,
  footer,
  readOnly,
  bins,
  taproomBinControl,
}: {
  model: LocationViewModel;
  headerAction?: ReactNode;
  footer?: ReactNode;
  /** The location's Bins section, drawn last. */
  bins?: ReactNode;
  /** Admin's Taproom bin pick, drawn in place of the read-only field. */
  taproomBinControl?: ReactNode;
  /** Live detail is read-only; edits live in LocationForm. */
  readOnly?: boolean;
}) {
  return (
    <>
      {/* Read-only, the bins note is the page's ⓘ; editing, it is the name's. */}
      {E.back("Locations", model.name, headerAction, model.backHref, readOnly ? E.help(BINS_NOTE) : undefined)}
      {readOnly ? (
        <>
          {E.fld("Uses", model.usesLabel)}
          {E.fld("Timezone", model.timezone)}
          {taproomBinControl ?? (model.taproomBin && E.fld("Taproom bin", model.taproomBin))}
        </>
      ) : (
        <>
          <LocationFields name={model.name} uses={model.uses} />
          {E.fld("Timezone", model.timezone)}
        </>
      )}
      {footer !== undefined ? footer : (readOnly ? null : E.btn("Save location"))}
      {bins}
    </>
  );
}

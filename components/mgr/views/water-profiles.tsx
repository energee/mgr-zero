// components/mgr/views/water-profiles.tsx — Water profiles list. Live slots the
// Add water profile sheet and one Edit sheet per row (keyed by profile id, as
// keg-fleet keys poolActions); inventory draws the verbs unlinked.
import { type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import type { WaterProfilesViewModel } from "@/lib/mgr/water-profiles-view";

export function WaterProfilesView({ model, createAction, profileActions }: { model: WaterProfilesViewModel; createAction?: ReactNode; profileActions?: Record<string, ReactNode> }) {
  return (
    <>
      {E.back(model.backLabel ?? "Catalog", "Water profiles", createAction !== undefined ? createAction : E.btn("Add water profile"), model.backHref, undefined, E.help("Water profiles cannot be deleted or archived; edit a mistaken one instead."))}
      {/* Every ion carries its unit, so a row runs long; it wraps instead of clamping. */}
      {model.empty ? E.blank(model.empty) : model.rows.map((row) => <div key={row.key} className="[&_[data-slot=item-description]]:line-clamp-none">{E.row(row.title, row.detail, profileActions ? profileActions[row.key] : E.act("Edit"))}</div>)}
    </>
  );
}

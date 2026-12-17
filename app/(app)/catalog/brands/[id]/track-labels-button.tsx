// app/(app)/catalog/brands/[id]/track-labels-button.tsx — Track labels on a
// beer's Labels row: track_brand_labels makes the beer's label item, and the
// command's refresh redraws the row as tracked. A refusal (no label vendor)
// shows under the button. Each beer saves its request under its own recovery
// target.
"use client";

import { useState } from "react";
import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function TrackLabelsButton({ brandId }: { brandId: string }) {
  const { busy, error, run } = useCommandAction();
  // `busy` clears before the refreshed row arrives; `done` keeps the button off so a second click sends nothing.
  const [done, setDone] = useState(false);
  const track = () => run("track_brand_labels", { brandId }, () => setDone(true), { target: `track-labels:${brandId}` });
  return (
    <div className="flex flex-col items-end gap-1">
      {E.act(busy ? "Tracking…" : "Track labels", "primary", undefined, track, busy || done)}
      <CommandFormMessage error={error} />
    </div>
  );
}

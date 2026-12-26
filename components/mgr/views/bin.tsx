// components/mgr/views/bin.tsx — shared Bin sheet body, and the confirm both
// surfaces draw before delete_bin. Remove sits in its own section below Save.
import { useId, type ReactNode } from "react";
import Link from "next/link";
import { E } from "@/components/mgr/e";
import { binReason, type BinViewModel } from "@/lib/mgr/bin-view";
import { ConfirmDeleteControl, DeleteSection } from "./confirm-delete";

/** What delete_bin refuses (last changed in supabase/migrations/20261224096190_taproom_bin_and_kicks.sql):
 *  the last bin, a bin with any recorded movement, a bin a POS menu uses, and the location's taproom bin. */
const REMOVE_RULE = "A location keeps at least one bin. A bin that has ever recorded stock cannot be removed; rename it instead. A bin a POS menu uses cannot be removed until the menu uses another bin. The taproom bin cannot be removed until the location uses another.";

/** Confirm, then remove one bin (delete_bin). */
export function RemoveBinControl({ bin, ...rest }: { bin: string; busy?: boolean; error?: string | null; onDelete?: () => Promise<boolean> }) {
  return <ConfirmDeleteControl title={`Remove ${bin}`} triggerLabel="Remove" busyLabel="Removing…" {...rest}
    name={<>Remove the <strong>{bin}</strong> bin?</>}
    warning={REMOVE_RULE} />;
}

export function BinView({
  model,
  controls = {},
  messages,
  footer,
  remove,
}: {
  model: BinViewModel;
  controls?: { name?: (value: string) => void };
  messages?: ReactNode;
  footer?: ReactNode;
  /** New bins have no Remove section. */
  remove?: ReactNode;
}) {
  const id = useId();
  const removal = remove !== undefined ? remove : model.name ? <RemoveBinControl bin={model.name} /> : null;
  return (
    <>
      {E.edit("Bin name", model.name, "text", undefined, { id: `${id}-name`, onChange: controls.name, required: Boolean(controls.name), error: model.nameError })}
      {E.polite(<>Taps are not bins. They are on the <Link className="underline" href={model.tapBoardHref ?? "#"}>Tap board</Link>.</>)}
      {messages}
      {footer !== undefined ? footer : E.pin(E.submit("Save bin", { reason: binReason(model.name), disabled: Boolean(model.nameError) }))}
      {removal && <DeleteSection title="Remove bin" rule="Only an unused bin, never the last one, can be removed.">{removal}</DeleteSection>}
    </>
  );
}

// components/mgr/discard-changes.tsx — the question a form asks before closing over entries that are not saved
// (#2530, #2770). The form decides when to ask and what each answer does.
"use client";
import { CommandForm, CommandFormFooter } from "@/components/mgr/command-form";
import { Button } from "@/components/ui/button";

/** Closing the question itself, with Escape or a tap outside, keeps the entries. */
export function DiscardChanges({ open, onKeep, onDiscard }: { open: boolean; onKeep: () => void; onDiscard: () => void }) {
  return <CommandForm open={open} onOpenChange={onKeep} title="Discard changes?">
    <CommandFormFooter>
      <Button type="button" variant="ghost" onClick={onKeep}>Keep editing</Button>
      <Button type="button" variant="destructive" onClick={onDiscard}>Discard</Button>
    </CommandFormFooter>
  </CommandForm>;
}

"use client";

// Shared confirm sheet: one trigger, two lines of copy, a Cancel/confirm
// footer. Destructive and irreversible verbs open it first, so their command
// runs only from the confirm button. Wrappers (customer, format, bin, …)
// supply the copy. `tone: "irreversible"` draws a one-time commit, not a loss.
// The trigger is a SubmitButton, so a `reason` holds it closed and is printed beside it.
// DeleteSection places a record's own removal under its form.
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { IRREVERSIBLE, IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { SubmitButton } from "@/components/mgr/submit-button";
import { E } from "@/components/mgr/e";

export function ConfirmDeleteControl({ title, triggerLabel, name, warning, busy = false, reason, error, onDelete, size, tone = "destructive", dismissLabel = "Cancel", busyLabel = "Deleting…" }: {
  /** Sheet title and confirm label, e.g. "Delete customer". */
  title: string;
  /** Use the title as the accessible name only when it expands the visible verb, e.g. "Delete". */
  triggerLabel?: string;
  /** What is being acted on; the first sentence, may hold `<strong>`. */
  name: ReactNode;
  /** Muted second line: what blocks or follows the action. */
  warning: string;
  busy?: boolean;
  /** Why the trigger is held closed, e.g. the blocking report warnings from toMonthlyComplianceViewProps' fileReason; null or absent when it may open. */
  reason?: string | null;
  error?: string | null;
  /** Resolves true when the sheet may close: the action succeeded, or the page
   *  must be read again first. A caller
   *  may share `error` with its own form; the sheet shows it only after its own
   *  attempt failed, never a stale Save error from the form underneath. */
  onDelete?: () => Promise<boolean>;
  size?: "sm";
  tone?: "destructive" | "irreversible";
  /** Footer button that closes the sheet without acting. */
  dismissLabel?: string;
  /** Confirm button label while the action runs. */
  busyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = (next: boolean) => { if (!busy) { setOpen(next); setFailed(false); } };
  const irreversible = tone === "irreversible";
  let triggerVariant: "ghost" | "default" | "destructive" = irreversible ? "default" : "destructive";
  if (size === "sm" && triggerLabel) triggerVariant = "ghost";
  return <CommandForm open={open} onOpenChange={toggle} title={title}
    trigger={<SubmitButton type="button" variant={triggerVariant} size={size} disabled={busy} aria-disabled={busy || undefined} reason={reason}
      aria-label={triggerLabel && title.startsWith(triggerLabel) ? title : undefined} {...(irreversible ? { "data-variant": "irreversible", className: `w-full md:w-fit md:self-end ${IRREVERSIBLE}` } : {})} label={triggerLabel ?? title} />}>
    <form className="flex flex-col gap-4" onSubmit={async event => {
      event.preventDefault();
      event.stopPropagation();
      if (busy || !onDelete) return;
      if (await onDelete()) setOpen(false);
      else setFailed(true);
    }}>
      <p>{name}</p>
      <p className="text-sm text-muted-foreground">{warning}</p>
      <CommandFormMessage error={failed ? error : null} />
      {/* The label can hold a long name, so it wraps rather than push Cancel off the sheet. */}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => toggle(false)}>{dismissLabel}</Button>
        {irreversible
          ? <IrreversibleSubmit label={title} busy={busyLabel} submitting={busy} />
          : <Button type="submit" variant="destructive" className="h-auto min-h-8 max-w-full shrink whitespace-normal wrap-anywhere" disabled={busy}>{busy ? busyLabel : title}</Button>}
      </div>
    </form>
  </CommandForm>;
}

/** A record's removal in its own section below its form, apart from Save, so neither is hit for the other (#1481).
 *  `rule`, behind the heading's ⓘ, is one line on what may be removed or what follows. */
export function DeleteSection({ title, rule, children }: { title: string; rule: string; children: ReactNode }) {
  return <section aria-label={title} className="mt-2 flex flex-col gap-4 border-t pt-5 @min-[48rem]:flex-row @min-[48rem]:items-center @min-[48rem]:justify-between">
    <div className="flex items-center gap-1"><h2 className="text-sm font-medium">{title}</h2>{E.help(rule, `About ${title}`)}</div>
    <div className="shrink-0 self-start">{children}</div>
  </section>;
}

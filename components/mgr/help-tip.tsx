// components/mgr/help-tip.tsx — the ⓘ behind E.help: what a page, section or
// field means, a hover, focus or tap away instead of a line on the page.
"use client";

import { InformationCircleIcon } from "@hugeicons/core-free-icons";
import { useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/mgr/icon";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/** `label` names the ⓘ; the text is its tooltip, so it holds no link. Radix opens a tooltip on hover and focus only and
 *  closes it on a press, so a phone could never read one: here a press opens it, and Radix's own press handling is
 *  prevented. Only a tap on one already open closes it: a mouse opened it by hovering, so its click would hide what it
 *  asked for. A plain button, not Button, whose 48px touch height would push every label row apart; the pseudo-element
 *  widens its tap area without covering the control above it or the field under it. */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Read as the finger goes down: the tap's own focus opens the tooltip before its click arrives.
  const tapCloses = useRef(false);
  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            ref={trigger}
            type="button"
            aria-label={label}
            data-help
            onPointerDown={(event) => { event.preventDefault(); tapCloses.current = open && event.pointerType === "touch"; }}
            onClick={(event) => { event.preventDefault(); setOpen(!tapCloses.current); tapCloses.current = false; }}
            className="relative inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none after:absolute after:-inset-1 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:-inset-x-3.5 pointer-coarse:after:-inset-y-2"
          >
            <Icon icon={InformationCircleIcon} />
          </button>
        </TooltipTrigger>
        <TooltipContent
          collisionPadding={8}
          className="block max-w-72 text-pretty text-sm"
          onPointerDownOutside={(event) => { if (trigger.current?.contains(event.target as Node)) event.preventDefault(); }}
        >
          {children}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

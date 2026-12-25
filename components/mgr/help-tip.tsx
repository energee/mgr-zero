// components/mgr/help-tip.tsx — the ⓘ behind E.help: what a page, section or
// field means, a hover, focus or tap away instead of a line on the page.
"use client";

import { InformationCircleIcon } from "@hugeicons/core-free-icons";
import { useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/mgr/icon";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/** `label` names the ⓘ; the text is its tooltip, so it holds no link. Radix opens a tooltip on hover and focus only and
 *  closes it on a press, so a phone could never read one: here a press opens it, and Radix's own press handling is
 *  prevented. A second press closes it on a touch screen only: a mouse has already opened it by hovering, so its first
 *  click would hide what it asked for. A plain button, not Button, whose 48px touch height would push every label row apart; the pseudo-element
 *  gives it that tap area, reaching up, away from the field under the label. */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            ref={trigger}
            type="button"
            aria-label={label}
            data-help
            onPointerDown={(event) => event.preventDefault()}
            onClick={(event) => { event.preventDefault(); setOpen(!open || !matchMedia("(pointer: coarse)").matches); }}
            className="relative inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none after:absolute after:-inset-1 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:-inset-x-3.5 pointer-coarse:after:-top-5 pointer-coarse:after:-bottom-2"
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

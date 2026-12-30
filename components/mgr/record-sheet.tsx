// components/mgr/record-sheet.tsx — one record (an order) opened over the list
// it was picked from, so the list stays where it was: a sheet from the right
// edge, the full width of a phone and a wide column on the desk. It overlays
// the page rather than docking beside it. Presentational: the live order sheet
// (components/mgr/order-sheet-link.tsx) closes it through the address, after
// asking about unsaved changes.
"use client";

import { useRef } from "react";
import { focusOnOpen, rememberOpener, returnToOpener } from "@/components/mgr/command-form";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

export function RecordSheet({ title, onClose, children }: { title: string; onClose?: () => void; children: React.ReactNode }) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      {/* aria-describedby: the record itself is the description, so the sheet names none.
          focusOnOpen: on a phone the record's first field (a brand's Name) is not focused on open.
          onCloseAutoFocus: a row's link opened the sheet, not a Radix trigger, so Radix would focus nothing. The sheet
          has no open state; being off the page is what says it closed (Strict Mode also runs this as it opens). */}
      <SheetContent side="right" aria-describedby={undefined} data-record-sheet=""
        onOpenAutoFocus={(event) => { rememberOpener(opener); focusOnOpen(event); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnToOpener(opener, (event.target as HTMLElement).isConnected); }}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
        {/* The record draws its own visible heading; the sheet's title names the surface for a screen reader. */}
        <SheetHeader className="sr-only"><SheetTitle>{title}</SheetTitle></SheetHeader>
        {/* pt-12 keeps the record's header actions clear of the sheet's Close button.
            In print app/globals.css turns the sheet into a plain block, and this takes the page column's padding (app-shell.tsx). */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-12 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6 md:pb-6 print:overflow-visible print:p-4 md:print:px-8 md:print:py-6">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

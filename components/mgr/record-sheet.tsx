// components/mgr/record-sheet.tsx — one record (an order) opened over the list
// it was picked from, so the list stays where it was: a sheet from the right
// edge, the full width of a phone and a wide column on the desk. It overlays
// the page rather than docking beside it. Presentational: the live order sheet
// (components/mgr/order-sheet-link.tsx) closes it through the address, after
// asking about unsaved changes.
"use client";

import { useRef } from "react";
import { rememberOpener, returnToOpener } from "@/components/mgr/command-form";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

export function RecordSheet({ title, onClose, children }: { title: string; onClose?: () => void; children: React.ReactNode }) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      {/* Remember the row link, but focus the record itself instead of an edit field.
          Strict Mode also closes and reopens a still-mounted sheet. */}
      <SheetContent side="right" aria-describedby={undefined} data-record-sheet=""
        onOpenAutoFocus={(event) => {
          rememberOpener(opener);
          event.preventDefault();
          (event.target as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnToOpener(opener, (event.target as HTMLElement).isConnected); }}
        className="gap-0 pt-12 pointer-coarse:[&>[data-slot=sheet-close]]:top-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
        {/* The record draws its own visible heading; the sheet's title names the surface for a screen reader. */}
        <SheetHeader className="sr-only"><SheetTitle>{title}</SheetTitle></SheetHeader>
        {/* The solid strip also contains the 48px touch target, without moving the record heading. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6 md:pb-6 print:overflow-visible print:p-4 md:print:px-8 md:print:py-6">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

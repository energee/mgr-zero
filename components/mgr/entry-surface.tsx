// components/mgr/entry-surface.tsx — the card every signed-out and account page is drawn on.
// It names the app; the page inside supplies its own title as the one h1.
import type { ReactNode } from "react";
import { MgrIcon } from "@/components/mgr-icon";

export function EntrySurface({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh w-full items-end bg-background p-4 md:items-center md:justify-center">
      <div data-slot="entry-card" className="flex w-full flex-col gap-2 rounded-xl border bg-card p-6 [&_[data-slot=button]]:w-full md:max-w-[420px]">
        <p className="flex items-center gap-1 text-sm font-medium"><MgrIcon size={16} />MGR</p>
        {children}
      </div>
    </div>
  );
}

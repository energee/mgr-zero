// components/mgr/command-form.tsx — the one surface every command form
// opens in (plan §6): a bottom Sheet on phones, a Dialog at md and up,
// switched on hooks/use-mobile.ts exactly as shadcn's Sidebar does. Pairs
// with lib/commands/use-command-form.ts (open/setOpen/submit/error) but is
// presentational, so forms with bespoke state use it the same way. Always
// titled. Submit feedback goes through CommandFormMessage below so every form
// announces errors and warnings to assistive tech the same way. Content is
// closed on first paint, so the SSR "not mobile" snapshot never renders the
// wrong primitive. The desk dialog dims the page without blurring it and is
// dragged by its title bar, so a form that changes the page as it is typed
// (Recipe numbers) can be moved off what it changes. It stays modal.
"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { isValidElement, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Icon } from "@/components/mgr/icon";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

// Closing dismisses the surface; it is not a destructive domain action.
// Route through the controlled boundary so both Dialog and Sheet reset form state.
function FormClose({ className, onClose }: { className: string; onClose?: (open: boolean) => void }) {
  return (
    <Button type="button" variant="ghost" size="icon-sm" className={className} onClick={() => onClose?.(false)}>
      <Icon icon={Cancel01Icon} />
      <span className="sr-only">Close</span>
    </Button>
  );
}

/** Radix gives focus back only to a Trigger. A form opened from state (Tap
 *  keg's onClick) has none, and a form with one can be opened by another
 *  control (a fact in Recipe's sentence opens the sheet Edit recipe numbers
 *  triggers). So the form remembers what had focus as it first opened and
 *  focuses that again once it closes. */
export function rememberOpener(opener: { current: HTMLElement | null }) {
  opener.current ??= document.activeElement as HTMLElement | null;
}

/** Gives focus back to the remembered opener, and says whether focus is
 *  settled. `open` is still true when a resize swaps the phone sheet for the
 *  desk dialog; that swap keeps the opener and leaves focus in the form. False
 *  means there was no control to return to: a tap that focused nothing leaves
 *  the page body active, and a fact can leave the page while its sheet is open. */
export function returnToOpener(opener: { current: HTMLElement | null }, open: boolean): boolean {
  if (open) return true;
  const control = opener.current;
  opener.current = null;
  if (!control?.isConnected || control === document.body) return false;
  control.focus();
  return true;
}

/** Radix opens a form by focusing (and selecting) its first field. On a touch
 *  screen that pops the keyboard over the form before anything is read, so
 *  there it focuses the surface itself, as Radix does when nothing inside can
 *  take focus; Tab or a tap still reaches the field. A mouse or trackpad keeps
 *  the first field focused, ready to type. An ⓘ before that field would take
 *  the focus and open its tooltip over the form, so each is disabled while
 *  Radix picks, which it does synchronously right after this handler. For a
 *  Radix onOpenAutoFocus. */
export function focusOnOpen(event: Event) {
  const surface = event.target as HTMLElement;
  if (matchMedia("(pointer: coarse)").matches) {
    event.preventDefault();
    surface.focus();
    return;
  }
  const tips = surface.querySelectorAll<HTMLButtonElement>("button[data-help]");
  tips.forEach((tip) => { tip.disabled = true; });
  queueMicrotask(() => tips.forEach((tip) => { tip.disabled = false; }));
}

type Box = { left: number; top: number; right: number; bottom: number };

/** How far a drag may move the dialog: the pointer's travel, stopped where an edge of the dialog (`grabbed`, where it
 *  was when the drag began) would leave the window. So the title bar, the only handle, can always be reached again. */
export function dragWithin(grabbed: Box, moved: { x: number; y: number }, viewport: { width: number; height: number }) {
  const within = (by: number, low: number, high: number) => Math.min(Math.max(by, -low), high);
  return { x: within(moved.x, grabbed.left, viewport.width - grabbed.right), y: within(moved.y, grabbed.top, viewport.height - grabbed.bottom) };
}

/** Where a dragged dialog is held: by its top left corner, in place of the centering translate. So a form that grows
 *  (a step added, a hint shown) goes down and its title bar stays put. Each edge is capped so a window made smaller
 *  keeps the bar in reach: 3rem is the bar's height, and 6rem of its width is enough to grab. The height is capped at
 *  the room under the top edge, so the footer stays in the window. */
export function pinnedAt(left: number, top: number) {
  const heldTop = `min(${top}px, calc(100dvh - 3rem))`;
  return { translate: "none", left: `min(${left}px, calc(100vw - 6rem))`, top: heldTop, maxHeight: `min(90svh, calc(100dvh - ${heldTop}))` };
}

/** Drags the desk dialog by its title bar. Nothing is kept in React: Radix unmounts the dialog on close, so it opens
 *  centered again. A press while the dialog is still zooming open is ignored, because its box is not yet its own. */
function dragDialog(down: React.PointerEvent<HTMLElement>) {
  const bar = down.currentTarget;
  const dialog = bar.closest<HTMLElement>('[data-slot="dialog-content"]');
  if (down.button !== 0 || !dialog || dialog.getAnimations().length) return;
  const grabbed = dialog.getBoundingClientRect();
  const move = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    const by = dragWithin(grabbed, { x: e.clientX - down.clientX, y: e.clientY - down.clientY }, { width: window.innerWidth, height: window.innerHeight });
    Object.assign(dialog.style, pinnedAt(grabbed.left + by.x, grabbed.top + by.y));
  };
  bar.setPointerCapture(down.pointerId);
  bar.addEventListener("pointermove", move);
  // Losing the capture ends every drag: a release, a cancel, and a press the browser took for a menu.
  bar.addEventListener("lostpointercapture", () => bar.removeEventListener("pointermove", move), { once: true });
}

/** A body whose form draws its own action row (`data-pin`: E.pin, CommandFormFooter) holds that row at the foot of the
 *  scroll, drawn like the `footer` prop's bar, so the commit verb is on screen however long the form is. The row stops
 *  at the end of its form, so a Delete section after it scrolls into view under it. The scroll padding keeps a field
 *  reached with Tab, and a new error, clear of the row. It is larger on a phone, where touch-sized buttons and a
 *  "Still needed" line stack to about 180px. */
const PINNED_ROW = "scroll-pb-28 max-md:scroll-pb-48 **:data-pin:sticky **:data-pin:-bottom-1 **:data-pin:z-10 **:data-pin:-mx-4 **:data-pin:border-t **:data-pin:bg-popover **:data-pin:px-4 **:data-pin:pt-2 **:data-pin:pb-1";

export function CommandForm({
  open,
  onOpenChange,
  trigger,
  title,
  footer,
  children,
  wide = false,
  opener: callersOpener,
}: {
  open: boolean;
  /** A two-column body (the portal brand sheet): a wider dialog from sm up. The phone sheet is unchanged. */
  wide?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Omit when the caller controls `open` itself (Tap keg). Either way, closing refocuses the control that had focus when the form opened. */
  trigger?: React.ReactNode;
  /** Holds the control that closing refocuses. Pass a ref to change it while the form is open: a link in the phone's order sheet sends focus to the beer it leads to. */
  opener?: React.RefObject<HTMLElement | null>;
  title: React.ReactNode;
  /** Stays on screen; the body scrolls. For a verb outside the form it submits, or a body with other saves in it (Edit
   *  format), whose rows then stay in place. A form that ends in its own action row needs no footer (PINNED_ROW). */
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  // bleed: the dialog body and footer pull out to DialogContent's own padding so a focus ring and the divider reach the edge; the sheet has none to undo.
  const body = (bleed: string) => <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 py-1", !footer && PINNED_ROW, bleed)}>{children}</div>;
  const foot = (bleed: string) => footer && <div className={cn("shrink-0 border-t px-4 pt-2", bleed)}>{footer}</div>;
  const mobile = useIsMobile();
  const ownOpener = useRef<HTMLElement | null>(null);
  const opener = callersOpener ?? ownOpener;
  // Radix's own close handler focuses the trigger. It is stopped when the opener took focus back, and when there is
  // no trigger to focus; otherwise (no opener to return to) the trigger is the right place.
  const returnFocus = {
    onOpenAutoFocus: (event: Event) => { rememberOpener(opener); focusOnOpen(event); },
    onCloseAutoFocus: (event: Event) => { if (returnToOpener(opener, open) || !trigger) event.preventDefault(); },
  };
  if (mobile) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        {trigger && <SheetTrigger asChild>{trigger}</SheetTrigger>}
        <SheetContent {...returnFocus} showCloseButton={false} side="bottom" className="flex max-h-[90svh] flex-col overflow-hidden rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SheetHeader className="shrink-0 pb-0">
            <SheetTitle className="min-w-0 pr-8 [overflow-wrap:anywhere]">{title}</SheetTitle>
          </SheetHeader>
          {body("")}
          {foot("")}
          <FormClose className="absolute top-3 right-3" onClose={onOpenChange} />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      {/* Composed from the primitive: shadcn's DialogContent brings a blurring overlay. */}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 isolate z-50 bg-black/10 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <DialogPrimitive.Content
          {...returnFocus}
          data-slot="dialog-content"
          className={cn("fixed top-1/2 left-1/2 z-50 flex max-h-[90svh] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", wide ? "sm:max-w-3xl" : "sm:max-w-md")}
        >
          {/* The handle is the whole top band, out to the dialog's edges: the title line alone is 16px tall.
              Its press is kept from moving focus, so a drag leaves the cursor in the field being typed in. */}
          <DialogHeader className="-mx-4 -mt-4 -mb-2 shrink-0 cursor-grab touch-none px-4 pt-4 pb-2 select-none active:cursor-grabbing" onPointerDown={dragDialog} onMouseDown={(e) => e.preventDefault()}>
            <DialogTitle className="min-w-0 pr-8 [overflow-wrap:anywhere]">{title}</DialogTitle>
          </DialogHeader>
          {body("-mx-4")}
          {foot("-mx-4")}
          <FormClose className="absolute top-2 right-2" onClose={onOpenChange} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </Dialog>
  );
}

/** A drawn row (E.row, E.nav) as a sheet trigger: it is not focusable, so it
 *  gets a button around it; a Button (E.act, E.btn) is one already and nesting
 *  would be invalid. */
export const asTrigger = (node: React.ReactNode) =>
  isValidElement(node) && node.type === Button ? node : <button type="button" className="block w-full text-left">{node}</button>;

/** The Edit of a row whose form opens in a CommandForm. `name` is the row's
 *  label, so a list of Edit buttons reads "Edit CA license" to assistive tech. */
export const editTrigger = (name?: string) =>
  <Button variant="ghost" size="sm" aria-label={name ? `Edit ${name}` : undefined}>Edit</Button>;

/** The row-or-add trigger every registry sheet shares: editTrigger on a row, outline add beside the list. */
export function sheetTrigger(edit: boolean, add: string, name?: string) {
  return edit ? editTrigger(name) : <Button variant="outline" size="sm">{add}</Button>;
}

/** Action row at the bottom of a CommandForm body: stacked on phone, right-aligned on desk. The body pins it (PINNED_ROW). */
export function CommandFormFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-pin className={cn("flex flex-col gap-2 pt-2 md:flex-row md:justify-end", className)} {...props} />;
}

/** Brings a new error into view in its form: with the commit verb pinned, a form can be submitted from the top while its
 *  message is drawn below the fold. A page's own message never moves the page. */
const showInForm = (message: HTMLElement | null) => { if (message?.closest('[role="dialog"]')) message.scrollIntoView({ block: "nearest" }); };

/**
 * Submit feedback under a CommandForm body. Errors (`error`, or `tone="error"`
 * children) render as `role="alert"` so screen readers interrupt with the
 * failure; soft warnings (`tone="warning"`, e.g. confirm_order's ATP list)
 * render as a polite `role="status"` region. Renders nothing when empty.
 */
export function CommandFormMessage({
  error,
  tone = "error",
  className,
  children,
}: {
  error?: string | null;
  tone?: "error" | "warning";
  className?: string;
  children?: React.ReactNode;
}) {
  const content = children ?? error;
  if (!content) return null;
  const live = tone === "error" ? { role: "alert" as const } : { role: "status" as const, "aria-live": "polite" as const };
  return (
    <p {...live} ref={tone === "error" ? showInForm : undefined} className={cn("text-sm", tone === "error" ? "text-destructive" : "text-warning-foreground", className)}>
      {content}
    </p>
  );
}

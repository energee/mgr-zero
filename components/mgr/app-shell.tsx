// components/mgr/app-shell.tsx — the one navigation shell for staff and
// portal (plan §3, §6), built on shadcn's Sidebar. At md and up the sidebar
// is the left rail (every tab a menu item with its icon, the current tab's
// children indented under it as sub-items, ⌘B
// collapses it to a 48px icon rail — each tab keeps its glyph and names
// itself in a tooltip, and the sub-items fold away (#305)); below md the sidebar is hidden and a bottom tab bar with
// 48px targets and safe-area padding takes over. Breakpoints are viewport
// media queries. (pointer: coarse) sizing comes from app/globals.css.
// No link here prefetches. No route has a loading boundary, so a prefetch
// brings back nothing a click can use, and these links are on every page
// (docs/plans/hosted-latency.md, decision D1). The guide link opens a new tab.
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MgrIcon } from "@/components/mgr-icon";
import { Icon } from "@/components/mgr/icon";
import { Button } from "@/components/ui/button";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem,
  SidebarProvider, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { guideHrefFor } from "@/lib/mgr/guide-anchors";
import { activeChild, activeTab, isUnder, PORTAL_NAV, STAFF_NAV, type NavItem } from "@/lib/mgr/nav";
import { usePageScroll } from "@/lib/mgr/page-scroll";
import { HelpCircleIcon } from "@hugeicons/core-free-icons";
import { cn } from "@/lib/utils";

export type AppShellProps = {
  brand: React.ReactNode;
  items: readonly NavItem[];
  /** Header controls (Search, Me, Sign out). Owned by the layout, not the shell. */
  headerRight?: React.ReactNode;
  /** Persistent identity notice outside the page's scroll container. */
  banner?: React.ReactNode;
  /** Header workspace switch and its conversation overlay. */
  composer?: React.ReactNode;
  /** Initial rail state; layouts read it with lib/mgr/sidebar-state.ts. */
  sidebarOpen?: boolean;
  children: React.ReactNode;
};

export function AppShell({ brand, items, headerRight, banner, composer, sidebarOpen, children }: AppShellProps) {
  const pathname = usePathname();
  usePageScroll(pathname);
  // Locations is at its own address, so it lights the page that links to it: Settings, or Beer without Settings.
  const hasSettings = items.some((tab) => tab.children?.some((child) => child.href === "/settings"));
  const locationsParent = hasSettings ? "/settings" : "/beer";
  const navPath = isUnder(pathname, "/locations") ? locationsParent : pathname;
  // Matched against every staff entry, not only this role's: Sales can read a
  // transfer without a link to it, and Work should still open with Sales' links.
  const current = activeTab([...items, ...STAFF_NAV], navPath)?.label;
  const guideHref = guideHrefFor(pathname);
  const brandMark = (
    <span className="flex min-w-0 items-center gap-2">
      <MgrIcon size={16} className="shrink-0" />
      <span className="truncate">{brand}</span>
    </span>
  );
  return (
    <TooltipProvider>
    <SidebarProvider defaultOpen={sidebarOpen} className="h-dvh min-h-0 print:h-auto">
      {/* The first Tab stop, so keyboard users jump past every sidebar link. */}
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md">Skip to main content</a>
      <Sidebar collapsible="icon">
        <SidebarHeader className="h-12 justify-center px-4 text-sm font-medium">{brandMark}</SidebarHeader>
        <SidebarContent>
          {/* Every tab is drawn the same way — icon, label, one menu button —
              whether or not it has children; a parent used to be a quiet group
              label, so Today and Beer read as different kinds of thing. Only the
              current tab lists its children, so the rail fits a laptop screen;
              any other tab opens by going to its page. */}
          <SidebarGroup>
            <nav aria-label="Primary">
              <SidebarMenu>
                {items.map((tab) => {
                  const leaf = !tab.children?.length;
                  const isCurrent = tab.label === current;
                  const tabActive = isCurrent && (leaf || isUnder(navPath, tab.href));
                  const child = activeChild(tab, navPath);
                  // The collapsed rail hides sub-items, so on a child page (Settings under More) the
                  // tab itself wears the active fill there; expanded, the lit sub-item is enough.
                  const railActive = isCurrent && !tabActive;
                  return (
                    <SidebarMenuItem key={tab.label}>
                      <SidebarMenuButton asChild tooltip={tab.label} isActive={tabActive} className={cn(railActive && "group-data-[collapsible=icon]:bg-sidebar-accent group-data-[collapsible=icon]:font-medium group-data-[collapsible=icon]:text-sidebar-accent-foreground")}>
                        <Link prefetch={false} href={tab.href} aria-current={tabActive ? "page" : undefined}>{tab.icon && <Icon icon={tab.icon} />}<span>{tab.label}</span></Link>
                      </SidebarMenuButton>
                      {isCurrent && !leaf && (
                        <SidebarMenuSub>
                          {tab.children!.map((c) => (
                            <SidebarMenuSubItem key={c.href}>
                              <SidebarMenuSubButton asChild isActive={c === child}>
                                <Link prefetch={false} href={c.href} aria-current={c === child ? "page" : undefined}>{c.label}</Link>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          ))}
                        </SidebarMenuSub>
                      )}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </nav>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <SidebarInset className="h-full min-h-0 min-w-0 overflow-hidden print:h-auto print:overflow-visible">
        <header role="banner" className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b px-2 py-2 md:h-12 md:py-0">
          {/* One Ask MGR button fits beside the brand, so a phone header stays one row (#1512). */}
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
            {composer && <span className="max-w-48 truncate text-xs text-muted-foreground md:hidden">{brandMark}</span>}
            <ShellSidebarTrigger />
            {composer ?? <span className="min-w-0 md:hidden">{brandMark}</span>}
          </div>
          <span className="flex shrink-0 items-center gap-1">
            {/* Opens the guide section for this page (#1741); absent where the map has no entry. */}
            {guideHref && (
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground" asChild>
                <Link prefetch={false} href={guideHref} target="_blank" rel="noopener noreferrer" aria-label="Help for this page (opens in a new tab)"><Icon icon={HelpCircleIcon} /></Link>
              </Button>
            )}
            {headerRight}
          </span>
        </header>
        {banner}
        {/* SidebarInset is already the <main> landmark; only page content scrolls.
            --page-bleed repeats the desk gutter (md:px-8) so page tables and
            list rows can run edge to edge (app/globals.css). relative keeps a
            field's hidden native control inside the scroll: placed against
            SidebarInset it stretches that clipped frame, and a jump to the
            control then moves the header off screen (#2469). */}
        <div id="main" tabIndex={-1} data-mgr-page-scroll="" className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4 outline-none md:px-8 md:py-6 md:[--page-bleed:2rem] print:overflow-visible">{children}</div>
        <PhoneNavigation items={items} active={current} className="md:hidden" />
      </SidebarInset>
    </SidebarProvider>
    </TooltipProvider>
  );
}

function ShellSidebarTrigger() {
  const { open } = useSidebar();
  return <SidebarTrigger aria-expanded={open} className="hidden md:inline-flex" />;
}

/** Phone navigation stays below chat (45) and modal forms (50). */
function PhoneNavigation({ items, active, className }: { items: readonly NavItem[]; active?: string; className?: string }) {
  return (
    <nav
      aria-label="Tabs"
      className={cn("relative z-40 grid shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)] text-xs", className)}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map((t) => (
        <Link
          key={t.label}
          prefetch={false}
          href={t.href}
          aria-current={t.label === active ? "page" : undefined}
          className={cn("flex min-h-12 flex-col items-center justify-center gap-0.5", t.label === active ? "font-medium text-foreground" : "text-muted-foreground")}
        >
          {t.icon && <Icon icon={t.icon} size={20} />}
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** The wholesale portal is the same shell with buyer-facing items (plan §3). */
export function PortalShell(props: Omit<AppShellProps, "items">) {
  return <AppShell items={PORTAL_NAV} {...props} />;
}

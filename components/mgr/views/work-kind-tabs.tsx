"use client";
// components/mgr/views/work-kind-tabs.tsx — the Work kind strip (Queue · Orders ·
// Transfers · Batches · Packaging · Purchase orders · Deliveries, the sidebar
// names; WORK_LABELS). Every Work page draws it here, so it renders one way
// everywhere (#992). `hrefs` selects the chips the role may open. At desktop width with the
// sidebar open the strip hides, since the sidebar lists the same pages (#1513);
// phones and a collapsed sidebar keep it.
import { useEffect, useRef } from "react";
import { TabBar } from "@/components/mgr/qty";
import { WORK_LABELS } from "@/lib/mgr/work-view";

type Span = { left: number; right: number };

/** How far to scroll `strip` sideways so `item` sits fully inside it, `pad`
 *  pixels clear of each edge. Negative scrolls left; 0 means it already fits. */
export function nearestScroll(strip: Span, item: Span, pad: number) {
  if (item.left < strip.left + pad) return item.left - strip.left - pad;
  if (item.right > strip.right - pad) return item.right - strip.right + pad;
  return 0;
}

/** A ref for the element around a sideways strip of tabs. When `current` changes,
 *  the strip scrolls until its selected tab shows: at phone width a late tab such
 *  as Deliveries starts off-screen (#1129). It scrolls the strip, not
 *  scrollIntoView, which also scrolls the page. Setting scrollLeft is instant, so
 *  it adds no motion. The pad is the scroll-cue utility's scroll-padding (2rem on
 *  both edges, app/globals.css), which keeps the tab clear of its edge fade. */
export function useSelectedTabInView(current: string) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = box.current?.querySelector<HTMLElement>('[role="tablist"]');
    const tab = strip?.querySelector('[aria-selected="true"]');
    if (!strip || !tab) return; // On Work, this role cannot open the page's own chip.
    const pad = parseFloat(getComputedStyle(strip).scrollPaddingInlineStart);
    strip.scrollLeft += nearestScroll(strip.getBoundingClientRect(), tab.getBoundingClientRect(), pad);
  }, [current]);
  return box;
}

export function WorkKindTabs({ chips, current, hrefs }: {
  chips: string[];
  /** This page's chip identity, e.g. "orders". */
  current: string;
  hrefs?: Record<string, string>;
}) {
  const names = hrefs ? chips.filter(name => hrefs[name]) : chips;
  const box = useSelectedTabInView(current);
  return (
    <div ref={box} className="contents print:hidden md:group-has-[[data-slot=sidebar][data-state=expanded]]/sidebar-wrapper:hidden">
      <TabBar names={names} on={names.indexOf(current)} cls="w-full overflow-x-auto justify-start scroll-cue" hrefs={hrefs} labels={WORK_LABELS} label="Work destinations" />
    </div>
  );
}

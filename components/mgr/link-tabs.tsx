"use client";
// components/mgr/link-tabs.tsx — a tab list whose triggers are links, so a tab
// is a navigation, not client state. Price groups draws its sale channels with it.
import Link from "next/link";
import { useSelectedTabInView } from "@/components/mgr/views/work-kind-tabs";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function LinkTabs({ items, current, className }: { items: [label: string, href: string][]; current: string; className: string }) {
  const box = useSelectedTabInView(current);
  return (
    <Tabs ref={box} value={current} className="min-w-0">
      <TabsList variant="solid" className={className}>
        {items.map(([label, href]) => <TabsTrigger key={label} value={label} asChild><Link href={href}>{label}</Link></TabsTrigger>)}
      </TabsList>
    </Tabs>
  );
}

import type { MoreNavView } from "@/lib/mgr/more-view";
import { navAbout, STAFF_NAV } from "@/lib/mgr/nav";

const moreEntries = STAFF_NAV.find((t) => t.label === "More")!.children!;

const entry = (key: string, title: string, mark?: MoreNavView["mark"]): MoreNavView =>
  ({ key, title, detail: navAbout(title), group: moreEntries.find((c) => c.label === title)!.group, mark });

export const moreNavs: MoreNavView[] = [
  entry("invoices", "Invoices", "qbo"),
  entry("catalog", "Catalog"),
  entry("prices", "Price groups"),
  entry("customers", "Customers"),
  entry("recipes", "Recipes"),
  entry("compliance", "Compliance"),
  entry("vendors", "Vendors"),
  { key: "formats", title: "Formats", detail: "Define package formats and their volumes", group: "Sales" },
  entry("planning", "Planning"),
  entry("settings", "Settings"),
  entry("menu", "Menu"),
];

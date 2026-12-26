import type { MoreNavView } from "@/components/mgr/views/more";
import { navAbout } from "@/lib/mgr/nav";

const entry = (key: string, title: string, mark?: MoreNavView["mark"]): MoreNavView =>
  ({ key, title, detail: navAbout(title), mark });

export const moreNavs: MoreNavView[] = [
  entry("invoices", "Invoices", "qbo"),
  entry("catalog", "Catalog"),
  entry("prices", "Price groups"),
  entry("customers", "Customers"),
  entry("recipes", "Recipes"),
  entry("compliance", "Compliance"),
  entry("vendors", "Vendors"),
  { key: "formats", title: "Formats", detail: "Define package formats and their volumes" },
  entry("planning", "Planning"),
  entry("settings", "Settings"),
  entry("menu", "Menu"),
];

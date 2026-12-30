// lib/mgr/nav.ts — the navigation manifests both shells consume (plan §3):
// the four staff tabs with their desktop-rail children, the staff pages
// with no rail or More entry (UNLISTED_NAV), the portal's tabs,
// and the pure helpers AppShell needs — role filtering (a hidden entry
// leaves no gap), shipped filtering, and active tab/child
// resolution — plus navTitle, which names each staff page's browser tab. Planned
// subareas (Taproom, Batches, Menu, …) are listed with `planned: true` and an
// anchor on the parent route they will one day belong to, preserving the groups;
// the real app's shell passes the manifest through shippedNav() first, so the
// rail never renders a link whose target does not exist yet
// (tests/nav-ready-links.test.ts checks every rendered fragment against the
// page sources). Flip `planned` off when the area's route or section ships.
import {
  BeerIcon, Calendar03Icon, Home01Icon, Invoice01Icon, Package01Icon, Settings01Icon, ShoppingCart01Icon, UserCircleIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@/components/mgr/icon";
import type { StaffRole } from "@/lib/commands/registry";
import { hasAnyRole } from "./roles";

export type NavItem = {
  label: string;
  href: string;
  /** Omitted = every role. Admin always sees everything. */
  roles?: readonly StaffRole[];
  /** One sentence-case line of what you do there, without a trailing period,
   * accurate for every role that can open the entry.
   * The More landing prints it under the card, Search under a Pages match,
   * and a Settings row quotes it through navEntry; tests/mgr-nav.test.ts requires
   * it on every staff entry. */
  about?: string;
  searchWords?: readonly string[];
  /** Not built yet: shown in the design inventory, hidden by shippedNav(). */
  planned?: true;
  /** Desktop rail sub-entries; the tab itself is the phone target. */
  children?: readonly NavItem[];
  /** Tab glyph — phone tab bar and rail group head only, never a child
   * (docs/plans/hugeicons.md §1). */
  icon?: IconSvgElement;
};

export const STAFF_NAV: readonly NavItem[] = [
  { label: "Today", href: "/", icon: Home01Icon, about: "See the work waiting on you" },
  {
    label: "Beer",
    href: "/beer",
    icon: BeerIcon,
    about: "See beer and supplies on hand",
    children: [
      { label: "Finished goods", href: "/inventory", roles: ["sales", "warehouse"], about: "See finished goods on hand and available", searchWords: ["loss", "sample", "movement"] },
      { label: "Weekly count", href: "/taproom", roles: ["warehouse", "taproom"], about: "Record the weekly taproom count" },
      { label: "Tap board", href: "/taproom/board", roles: ["warehouse", "taproom"], about: "See what is pouring and swap kegs" },
      { label: "Variance by brand", href: "/taproom/variance", roles: ["warehouse", "taproom"], about: "Compare what sold with what was counted" },
      { label: "Cellar", href: "/cellar", roles: ["brewer"], about: "Track tanks, readings and additions" },
      { label: "Materials on hand", href: "/materials", roles: ["brewer", "warehouse"], about: "Count ingredients and packaging on hand" },
      { label: "Keg fleet", href: "/kegs", roles: ["warehouse"], about: "Track keg pools, events and customer balances" },
    ],
  },
  {
    label: "Work",
    href: "/work",
    icon: Package01Icon,
    about: "See everything in motion, by next due date",
    children: [
      { label: "Orders", href: "/orders", roles: ["sales", "warehouse"], about: "Find orders and take the next step" },
      { label: "Pick", href: "/pick", roles: ["warehouse"], about: "Pick confirmed orders by ship date" },
      { label: "Replenishment", href: "/replenishment", roles: ["sales", "warehouse"], about: "Keep taprooms stocked to their pars" },
      { label: "Transfers", href: "/transfers", roles: ["warehouse"], about: "Move stock between locations" },
      { label: "Batches", href: "/batches", roles: ["brewer"], about: "Schedule and brew batches" },
      { label: "Packaging", href: "/packaging", roles: ["brewer", "warehouse"], about: "Schedule and close packaging runs" },
      { label: "Purchase orders", href: "/purchase-orders", roles: ["warehouse"], about: "Order from vendors and receive what arrives" },
      { label: "Deliveries", href: "/routes", roles: ["warehouse"], about: "Build and run delivery routes" },
    ],
  },
  {
    label: "More",
    href: "/more",
    icon: Settings01Icon,
    about: "Open setup and office pages",
    children: [
      { label: "Invoices", href: "/invoices", roles: ["sales"], about: "See what customers owe and open an invoice" },
      { label: "Changes after confirm", href: "/orders/changes", roles: ["sales"], about: "See what changed on confirmed orders, and why" },
      { label: "Catalog", href: "/catalog", roles: ["sales"], about: "Define brands, formats and SKUs" },
      { label: "Menu", href: "/menu", roles: ["warehouse", "pricing_manager"], about: "View the Square menu, prices and availability" },
      { label: "Customers", href: "/customers", roles: ["sales", "pricing_manager"], about: "View customer accounts and their sale channels" },
      { label: "Price groups", href: "/pricing", roles: ["sales", "pricing_manager"], about: "View prices by group for each sale channel" },
      { label: "Compliance", href: "/compliance", roles: ["sales"], about: "Review and file compliance reports" },
      { label: "Recipes", href: "/recipes", roles: ["brewer"], about: "Write and change recipes" },
      { label: "Vendors", href: "/vendors", roles: ["brewer", "warehouse"], about: "Manage vendors, their terms and contracts" },
      { label: "Planning", href: "/planning", roles: ["brewer", "warehouse"], about: "See what planned work is short of" },
      { label: "Settings", href: "/settings", roles: ["admin"], about: "Edit brewery details and connect integrations" },
    ],
  },
];

/**
 * Staff pages with no rail or More entry (#1513). Most are reached from
 * Settings or the Me sheet; Water profiles is also linked from Catalog and
 * Recipes, for a Brewer who cannot open Settings, and Locations from Beer, for
 * Warehouse (#2464). They are listed here so each
 * keeps its role gate (canOpen), browser-tab title (navTitle), about line
 * (navAbout) and Search match.
 */
export const UNLISTED_NAV: readonly NavItem[] = [
  { label: "Team", href: "/settings/team", roles: ["admin"], about: "Invite staff and set their roles" },
  { label: "Import", href: "/settings/import", roles: ["admin"], about: "Bring in customers, ship-tos, SKUs, prices and opening stock from CSV" },
  { label: "Brewery details", href: "/settings/brewery", roles: ["admin"], about: "Set the name, timezone, TTB number, phone, invoice address and reporting basis" },
  { label: "Production defaults", href: "/settings/production", roles: ["admin"], about: "Set reading and packaging times, the gravity unit and label pricing" },
  { label: "Releases", href: "/settings/releases", roles: ["admin"], about: "Set the defaults for pre-orders, customer limits and the weekly digest" },
  { label: "Fulfillment and pallets", href: "/settings/fulfillment", roles: ["admin"], about: "Set order quantities, the portal's warehouse and how you stack a pallet" },
  { label: "Accounting", href: "/settings/accounting", roles: ["admin"], about: "Connect QuickBooks, map records and set payment defaults" },
  { label: "Point of sale", href: "/settings/pos", roles: ["admin"], about: "Connect Square, map its locations and sync sales" },
  { label: "AI and agents", href: "/settings/ai", roles: ["admin"], about: "Set the Ask MGR model, outside agents and material suggestions" },
  { label: "Sale channels", href: "/settings/channels", roles: ["admin"], about: "Name how you sell and how each is taxed" },
  { label: "Locations", href: "/locations", roles: ["admin", "warehouse"], about: "Manage each location's bins and move stock between them" },
  { label: "Water profiles", href: "/catalog/water-profiles", roles: ["admin", "brewer"], about: "Keep the water profiles that recipes choose from" },
  { label: "Chat", href: "/settings/chat", about: "Link Slack and set your notifications" },
  { label: "Agents", href: "/settings/agents", about: "See and remove the AI agents connected to your account" },
  { label: "Changes to approve", href: "/proposals", about: "Approve or decline what your agents proposed" },
  { label: "Agent activity", href: "/settings/agents/activity", roles: ["admin"], about: "See what agents and Ask MGR did here" },
];

export const PORTAL_NAV: readonly NavItem[] = [
  { label: "Order now", href: "/portal", icon: ShoppingCart01Icon },
  { label: "Pre-order", href: "/portal/pre-order", icon: Calendar03Icon },
  { label: "Order history", href: "/portal/orders", icon: Package01Icon },
  { label: "Invoices", href: "/portal/invoices", icon: Invoice01Icon },
  { label: "Account", href: "/portal/account", icon: UserCircleIcon },
];

const allowed = (item: NavItem, roles: readonly StaffRole[]) => hasAnyRole(roles, ["admin"]) || !item.roles || hasAnyRole(roles, item.roles);

/**
 * Drop entries the role may not see. Children thin out, and a group whose
 * children all fall away is dropped with them. A group that keeps at least one
 * child keeps its own href too, so a phone tab can still land on the group
 * route (warehouse More opens Invoices, which warehouse may read).
 */
export function navFor(items: readonly NavItem[], roles: readonly StaffRole[]): NavItem[] {
  return items
    .filter((i) => allowed(i, roles))
    .map((i) => (i.children ? { ...i, children: i.children.filter((c) => allowed(c, roles)) } : i))
    .filter((i) => !i.children || i.children.length > 0);
}

/**
 * Drop entries flagged `planned`, and any group left with no children. The app
 * shell (app/(app)/layout.tsx) applies this before navFor.
 */
export function shippedNav(items: readonly NavItem[]): NavItem[] {
  return items
    .filter((i) => !i.planned)
    .map((i) => (i.children ? { ...i, children: i.children.filter((c) => !c.planned) } : i))
    .filter((i) => !i.children || i.children.length > 0);
}

/** Every STAFF_NAV entry, groups and their children alike, and UNLISTED_NAV. */
const STAFF_ENTRIES = [...STAFF_NAV.flatMap((i) => [i, ...(i.children ?? [])]), ...UNLISTED_NAV];

/**
 * The staff entry labelled `label`, so a surface that links or describes the
 * same page (a Settings row) quotes its href and about line instead of keeping
 * its own copy. Throws for an unknown label, so a renamed entry fails loudly.
 */
export function navEntry(label: string): NavItem {
  const entry = STAFF_ENTRIES.find((i) => i.label === label);
  if (!entry) throw new Error(`No staff nav entry is labelled ${label}`);
  return entry;
}

/** The entry's `about` line. Throws when it has none, rather than drawing a blank description. */
export function navAbout(label: string): string {
  const { about } = navEntry(label);
  if (!about) throw new Error(`STAFF_NAV has no about line for ${label}`);
  return about;
}

/** True when `pathname` is `href` or a route beneath it. A shell's home ("/" for staff, "/portal" for the portal)
 *  only matches itself: every page beneath it has its own tab, so an unknown address lights none. */
export const isUnder = (pathname: string, href: string) =>
  pathname === href || (href !== "/" && href !== "/portal" && pathname.startsWith(href + "/"));

/** The candidate whose href is the longest prefix of `pathname`. */
function longestMatch<T>(pathname: string, candidates: readonly (readonly [T, string])[]): T | undefined {
  let best: { item: T; len: number } | undefined;
  for (const [item, href] of candidates) {
    if (isUnder(pathname, href) && (!best || href.length > best.len)) best = { item, len: href.length };
  }
  return best?.item;
}

/** The deepest staff entry (STAFF_NAV or UNLISTED_NAV) whose href covers `path`, if any. */
const coveringEntry = (path: string) => longestMatch(path, STAFF_ENTRIES.map((i) => [i, i.href] as const));

/**
 * Whether `role` may open `path`, by the gate of the deepest staff entry
 * whose href covers it: /settings/chat follows Chat (every role), while
 * /settings/accounting/mappings has no entry of its own and follows
 * Accounting (admin). A path no entry covers has no nav gate and counts as
 * open. Back links use this so they never point a role at a page that sends
 * it to No access (#444).
 */
export function canOpen(roles: readonly StaffRole[], path: string): boolean {
  const best = coveringEntry(path);
  return !best || allowed(best, roles);
}

/** Subpages with their own headings but no sidebar entry (#1255).
 * Exact matches keep a creation page's title from leaking into record pages. */
const SUBPAGE_TITLES: Readonly<Record<string, string>> = {
  "/kegs/report": "Keg report",
  "/kegs/history": "Keg event history",
  "/cellar/vessels/new": "Add vessel",
  "/catalog/brands/new": "New brand",
  "/recipes/new": "New recipe",
  "/orders/new": "New order",
  "/routes/new": "New route",
  "/purchase-orders/new": "New PO",
  "/compliance/licenses": "Licenses",
  "/settings/chat/preferences": "My notification preferences",
};

/** Browser-tab title without the root layout's " · MGR" suffix.
 * Named subpages use their heading; other pages use their navigation section.
 * Record pages with a data-dependent heading export generateMetadata instead. */
export function navTitle(path: string): string {
  const title = SUBPAGE_TITLES[path];
  if (title) return title;
  const entry = coveringEntry(path);
  if (!entry) throw new Error(`No STAFF_NAV entry covers ${path}`);
  return entry.label;
}

/** The tab whose href (or a child's) is the longest prefix of the path. */
export function activeTab(items: readonly NavItem[], pathname: string): NavItem | undefined {
  return longestMatch(pathname, items.flatMap((tab) =>
    [tab.href, ...(tab.children ?? []).map((c) => c.href)].map((href) => [tab, href] as const)));
}

/**
 * The one child of `tab` to highlight: the longest href prefix of the path, so
 * /taproom/board lights Tap board and not Weekly count too.
 */
export function activeChild(tab: NavItem, pathname: string): NavItem | undefined {
  return longestMatch(pathname, (tab.children ?? []).map((c) => [c, c.href] as const));
}

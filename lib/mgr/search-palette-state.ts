import { STAFF_NAV, UNLISTED_NAV, navFor, shippedNav, type NavItem } from "@/lib/mgr/nav";
import type { StaffRole } from "@/lib/commands/registry";

export function searchCacheKey(breweryId: string, term: string) {
  return `mgr-search:${breweryId}:${term.trim().toLowerCase()}`;
}

export function searchLoading(term: string, answeredTerm: string, status: string) {
  return term !== "" && (status === "loading" || term !== answeredTerm);
}

export function searchDestinations(roles: readonly StaffRole[], term: string) {
  const query = term.trim().toLowerCase();
  if (!query) return [];
  const pages = [...navFor(shippedNav(STAFF_NAV), roles).flatMap(item => [item, ...(item.children ?? [])]), ...navFor(UNLISTED_NAV, roles)];
  const titles: NavItem[] = [];
  const descriptions: NavItem[] = [];
  for (const page of pages) {
    if (page.label.toLowerCase().includes(query)) titles.push(page);
    else if (page.about?.toLowerCase().includes(query) || page.searchWords?.some(word => word.includes(query))) descriptions.push(page);
  }
  return titles.concat(descriptions);
}

/** Where the palette's record search stands for the current term. */
export type SearchStatus = "idle" | "loading" | "ready" | "error" | "offline";

/**
 * What the palette says when it lists nothing: a first-use hint before any
 * term, a no-match note once a search finished empty, and nothing while one
 * loads, fails or is offline (the palette shows those states itself).
 */
export function searchEmptyMessage(term: string, status: SearchStatus) {
  const what = "a page name, any word in a record name or alias, a customer PO or a document number";
  if (!term) return `Type ${what}.`;
  if (status !== "ready") return "";
  return `No pages or records found · Try ${what}.`;
}

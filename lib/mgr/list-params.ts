// lib/mgr/list-params.ts — a list page's search, sort and filter live in the URL.
// listParams parses them with a zod schema whose fields each `.catch(default)`,
// so one hand-edited bad value falls back instead of failing the page, and
// queryWith/hrefWith build the query or link for one changed control while
// keeping the others. searchQuery is the `q` field every list shares.
import { z } from "zod";
import { SEARCH_QUERY_MAX_LENGTH } from "./search-view";

/** The longest list search; the box stops typing here (components/mgr/list-controls.tsx). It is the header
 *  search's limit because Compliance sends the same text to search_entities. */
export const SEARCH_MAX = SEARCH_QUERY_MAX_LENGTH;

/** A list's `q`: trimmed, and a longer one hand-typed into the URL is cut to
 *  SEARCH_MAX rather than dropped, so it still narrows the list and keeps Clear search. */
export const searchQuery = z.string().trim().catch("").transform(q => q.slice(0, SEARCH_MAX));

type Raw = Record<string, string | string[] | undefined>;

export function listParams<S extends z.ZodObject>(schema: S, raw: Raw) {
  const first = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const params = schema.parse(first) as z.infer<S>;
  const defaults = schema.parse({}) as Record<string, unknown>;
  /** The current params with `patch` applied; a default or empty value is left out. */
  const queryWith = (patch: Partial<z.infer<S>>) => {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, ...patch })) {
      if (v !== "" && v != null && v !== defaults[k]) query.set(k, String(v));
    }
    return query;
  };
  const hrefWith = (path: string, patch: Partial<z.infer<S>>) => {
    const query = queryWith(patch);
    return query.size ? `${path}?${query}` : path;
  };
  return { params, queryWith, hrefWith };
}

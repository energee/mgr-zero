// lib/mgr/saved-columns.ts — the columns the brand form saves. The form sends the ones it opened on as
// `expected`, so the save is refused when someone else has changed the record since
// (private.refuse_outdated_save). The command accepts only these columns.

/** What Save brand writes. */
export const BRAND_COLUMNS = ["name", "alias", "style_id", "abv", "description", "category", "price_group_id", "hops"] as const;

/** Those columns of a record as it was read, nulls included: an empty text and null are different saved values. */
export const savedColumns = <R, C extends keyof R>(record: R, columns: readonly C[]) =>
  Object.fromEntries(columns.map(column => [column, record[column]])) as Pick<R, C>;

# Brand alias, and a recipe's brand that can change

Status: shipped in `20261014100500_brand_alias.sql`.

## Decisions

- **One alias per brand** (user, 2026-10-14). The brand name is the beer's real
  name; the alias is its informal name, such as a series number. "Series #1
  Meadow Pale" is brand "Meadow Pale", alias "Series #1". A beer with only a
  series number keeps it as its name and gets no alias.
- **Buyers see the alias** (owner, 2026-11-18;
  `20261119150200_portal_brand_alias.sql`). It was staff-only at first. It shows
  under the brand name in Shop and on order and invoice lines. Buyers read it
  through portal projections, never the `brands` table.
- The alias does not change Square, QuickBooks, the public menu or SKU names.
- `upsert_brand` replaces every field, so an upsert without an alias clears it.
- Search finds a brand's SKUs and recipes by alias. There is no brand search kind.
- **`set_recipe_brand`** (admin, brewer) sets or clears a recipe's brand. A batch
  copies the brand into `intended_brand_id` when scheduled, so changing a
  recipe's brand never rewrites past batches.
- Since `20261210190000_recipe_brand_title.sql` a recipe with a brand is titled
  by it, so a recipe without its own name cannot clear its brand.

`nameWithAlias` in `lib/mgr/labels.ts` writes "Name · Alias" in pickers and
titles.

## Known default

Batch and packaging-run rows show the brand name without the alias. The owner was
offered it on 2026-10-14 (default: no). It would need `brandNames()` in
`lib/commands/packaging.ts` to return the alias.

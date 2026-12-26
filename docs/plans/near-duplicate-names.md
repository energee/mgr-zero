# Near-duplicate names

Status: built 2026-11-19 (#1894). Source: use case 23 in `docs/plans/jev-use-cases.md`.

## The problem

Customer, vendor, material and brand names are unique only to the letter.
"Joe's Bar" and "Joes Bar" both save. The second record then splits orders,
stock or purchasing history across two rows.

## Owner decisions (2026-11-19)

1. **Code only, no Jev.** Most duplicates are spelling, not meaning, and `pg_trgm`
   with `unaccent` measures that. Code needs no key or consent, works for every
   brewery, and sends no name anywhere. Jev could add matches that share meaning but
   not spelling ("Joe's Tavern LLC" and "Joes Bar"). Build that only if staff report
   duplicates the code check missed.
2. **Warn, never block.** Two real records can have close names. The database still
   refuses an exact duplicate.
3. **All four kinds:** customers, vendors, materials and brands.
4. **Edit forms too,** when the name changes.

## How it works

Leaving the name field shows **Similar: Joes Bar** under it: up to three names,
closest first, each linking to its record. A material's name is plain text because a
material has no page. A field error replaces the note.

- `similar_names` (`supabase/migrations/20261119150000_similar_names.sql`) compares
  keys: lowercase, accents removed, "&" read as "and", a leading "the" dropped, then
  only letters and digits. A customer's or brand's alias is compared too.
- It is a security definer function because browser roles cannot use the
  `extensions` schema. It checks the caller's roles for the kind asked.
- **The threshold is 0.61.** On the 45 labeled pairs in
  `tests/fixtures/near-duplicate-names.json` it flags no pair of different records.
  "16oz Can Lids" and "12oz Can Lids" score 0.60.
- All four forms share one hook, `useSimilarNames` in `components/mgr/similar-names.tsx`.

## Known gaps

- A swapped-letter typo is missed ("Mosiac Cryo", 0.47).
- CSV import rows are not checked (use case 8 covers imports).
- There is no tool to merge records that are already duplicated.

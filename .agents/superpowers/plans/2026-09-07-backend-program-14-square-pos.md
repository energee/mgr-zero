# Program 14 — Square point of sale, menus and mappings

Status: shipped. Code: `lib/pos.ts` and `lib/commands/pos.ts`. Hosted Square setup and the
D7 acceptance test are still open on #311. Reasons are in schema design §16.5, §16.7,
§16.14 and §16.15. The packaged menu is in `docs/plans/square-packaged-menu.md`.

## Decisions

- Square sales never write inventory movements. The weekly count posts depletion.
- A mapping belongs to one Square variation, not to the item. It points to a packaged SKU
  or to a pour on a price group, or a person marks it ignored. A pour has no link to a package.
- Guest and event items are ignored, never mapped.
- One Square location maps to one MGR location. A second claim is refused.
- Every sync reads the location list again, and a new Square location appears unmapped.
- Menu availability comes from stock in the mapped bin. Nobody switches it by hand.
- The menu price is the channel price, with an optional price per location
  (`set_pos_price_override`).
- MGR calls Square with `fetch`. Ask before adding the Square SDK.
- Square's own QuickBooks connector is a note and a link, not an MGR integration.
- Tokens go only through `lib/supabase/integration-tokens.ts`.

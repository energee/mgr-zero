# Beer page: "Sells as"

Status: shipped (#1091). Decided with the owner 2026-10-21: one place says what a
beer sells, without the word SKU.

- The Brand page's **Sells as** list has one switch per packaged format. On
  creates the SKU or turns it back on. Off makes it inactive and never deletes it.
- A format inside another (Four Pack in Case) has no switch of its own, unless a
  SKU was already made in it. It is listed read-only and sells from its parent's
  stock.
- The price group's pours and each sale channel's prices are shown read-only.
  Both are edited on the price group. A pour is a serving, not a SKU.
- UPC, keg pool and batch share stay on the SKU sheet, opened from the switch's row.
- A switch sends only the active state, so a stale page cannot overwrite a
  barcode someone changed since.
- `/catalog/brands/[id]/skus` stays for old links.

Not built, ask first:

- Formats a new beer starts with switched on. That needs a stored brewery setting.
- Editing prices or pours from the beer page.
- Removing the SKU list route.

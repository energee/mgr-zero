# COLA search on the Brand approval sheet

Status: shipped. `lib/ttb/colas.ts` is the client; `search_colas`,
`get_cola_details` and `get_cola_image` in `lib/commands/compliance.ts` own
access. How staff use it: `content/docs/staff-guide.mdx#catalog`.

## Facts about TTB's registry (checked 2026-10-14)

- The public search needs no captcha or login. It returns 20 rows a page, and the
  next page needs the same session cookie.
- TTB rejects a date range of 15 years or more, so older COLAs cannot be found by
  search.
- ttbonline.gov omits its intermediate certificate. `lib/ttb/colas.ts` bundles it
  (Entrust OV TLS Issuing RSA CA 2). Never set `rejectUnauthorized: false`.
- Fanciful names repeat, and one serial number appeared on two COLAs, so neither
  identifies a COLA.

## Decisions

- **Search by the brewery's permit** (`breweries.ttb_registry_no`). Without one
  the search is refused. There is no name-only fallback.
- **Staff confirm every match.** The bulk review preselects a COLA only when
  exactly one matches the brand, and saves nothing until staff save.
- **A TTB failure is an error, never a short or empty list.** A missing Next link
  before the reported total throws.
- **Search results are never stored.** Each search asks TTB again. Only the label
  image of a saved approval is kept as MGR's own copy.
- **Date approved** is filled from TTB's completed date, which is the approval
  date.

## Open

- The bundled intermediate certificate **expires 2027-12-10** and must be
  replaced before then.

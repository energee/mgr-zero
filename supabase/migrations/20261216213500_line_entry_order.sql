-- A document's lines read back in the order they were entered. Purchase order
-- lines, receipt lines and stock transfer lines had only a random uuid to sort
-- by, so a saved document listed its lines in a different order from the form.
-- Each table gets seq, a number the database assigns at insert. The functions
-- that write these lines insert one row per entered line, in entry order, so
-- no function changes: readers order by seq.
--
-- Identity, not bigserial: an identity insert needs no grant on the sequence,
-- and the baseline revokes sequences from every API role.
--
-- Rows that already exist are numbered in the order the table stores them.
-- That is close to entry order, but a line updated since (a recorded pick, for
-- one) may sit after lines entered later.
alter table public.purchase_order_lines add column seq bigint generated always as identity;
alter table public.receipt_lines add column seq bigint generated always as identity;
alter table public.stock_transfer_lines add column seq bigint generated always as identity;

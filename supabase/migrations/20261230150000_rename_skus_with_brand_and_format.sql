-- create_sku names a SKU "brand · format" and stores that text. Renaming the brand or
-- the format left the old text on the SKU, so search, pickers, new invoice lines and
-- QuickBooks kept the wrong name (#2732).
--
-- Triggers, not a change inside upsert_brand and upsert_format: the rename then follows
-- every way a name is saved, and those functions keep their latest bodies.
--
-- Only a name that is still exactly the old "brand · format" changes, so a SKU given its
-- own name keeps it. Issued invoice lines hold their own copy of the text and keep it.
--
-- Each function locks the SKUs first, in id order, and renames them in a second statement.
-- That statement sees what a rename it waited for has saved, so renaming a brand and its
-- format at the same time ends with both new names.

create function private.rename_brand_skus() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.skus where brewery_id = new.brewery_id and brand_id = new.id order by id for no key update;
  update public.skus s set name = new.name || ' · ' || f.name
    from public.formats f
    where f.id = s.format_id and s.brewery_id = new.brewery_id and s.brand_id = new.id
      and s.name = old.name || ' · ' || f.name;
  return null;
end $$;
revoke all on function private.rename_brand_skus() from public, anon, authenticated, service_role;

create function private.rename_format_skus() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.skus where brewery_id = new.brewery_id and format_id = new.id order by id for no key update;
  update public.skus s set name = b.name || ' · ' || new.name
    from public.brands b
    where b.id = s.brand_id and s.brewery_id = new.brewery_id and s.format_id = new.id
      and s.name = b.name || ' · ' || old.name;
  return null;
end $$;
revoke all on function private.rename_format_skus() from public, anon, authenticated, service_role;

create trigger brands_rename_skus after update of name on public.brands
for each row when (old.name is distinct from new.name) execute function private.rename_brand_skus();
create trigger formats_rename_skus after update of name on public.formats
for each row when (old.name is distinct from new.name) execute function private.rename_format_skus();

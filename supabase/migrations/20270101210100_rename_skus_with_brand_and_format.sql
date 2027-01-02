-- create_sku names a SKU "brand · format" and stores that text. Renaming the brand or
-- the format left the old text on the SKU, so search, pickers, new invoice lines and
-- QuickBooks kept the wrong name (#2732).
--
-- A trigger, not a change inside upsert_brand and upsert_format: the rename then follows
-- every way a name is saved, and those functions keep their latest bodies.
--
-- Only a name that is still exactly the old "brand · format" changes, so a SKU given its
-- own name keeps it. Issued invoice lines hold their own copy of the text and keep it.
--
-- NOWAIT: this save already holds the brand or format row, and an order takes its SKUs
-- first and then their brands and formats. Waiting for an order's SKU could deadlock with
-- it, so the rename is refused instead and the person saves again.
create function private.rename_skus() returns trigger
language plpgsql set search_path = '' as $$
begin
  begin
    perform 1 from public.skus s
      where s.brewery_id = new.brewery_id and new.id = case tg_table_name when 'brands' then s.brand_id else s.format_id end
      for no key update nowait;
  exception when lock_not_available then
    raise exception 'Another change is using these packages. Nothing was saved. Save again.' using errcode = 'MG409';
  end;
  update public.skus s set name = b.name || ' · ' || f.name
    from public.brands b, public.formats f
    where b.id = s.brand_id and f.id = s.format_id
      and s.brewery_id = new.brewery_id and new.id = case tg_table_name when 'brands' then b.id else f.id end
      and s.name = case tg_table_name when 'brands' then old.name || ' · ' || f.name else b.name || ' · ' || old.name end;
  return null;
end $$;
revoke all on function private.rename_skus() from public, anon, authenticated, service_role;

create trigger brands_rename_skus after update of name on public.brands
for each row when (old.name is distinct from new.name) execute function private.rename_skus();
create trigger formats_rename_skus after update of name on public.formats
for each row when (old.name is distinct from new.name) execute function private.rename_skus();

-- Copied from: 20261222060002_composed_volume_lock.sql; only the brand's "for share" is
-- new. Without it a SKU created during a rename could keep the old brand name.
create or replace function public.create_sku(
  p_brewery uuid, p_brand uuid, p_format uuid, p_name text, p_upc text, p_request_id uuid, p_keg_pool uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.skus; v_brand public.brands; v_format public.formats;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  p_upc := private.normalize_upc(p_upc);
  v_replay := private.claim_command_request(p_brewery, 'create_sku', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'brand', p_brand, 'format', p_format, 'name', p_name, 'upc', p_upc)
      || case when p_keg_pool is not null then jsonb_build_object('keg_pool', p_keg_pool) else '{}'::jsonb end);
  if v_replay is not null then return v_replay; end if;
  select * into v_brand from public.brands where id = p_brand and brewery_id = p_brewery for share;
  select * into v_format from public.formats where id = p_format and brewery_id = p_brewery for share;
  if v_brand.id is null then raise exception 'brand not found'; end if;
  if v_format.id is null then raise exception 'format not found'; end if;
  if v_format.basis <> 'packaged' then raise exception 'a sku needs a packaged format; a poured format is never stock'; end if;
  if (select bbl_per_unit from public.format_volumes where id = p_format) is null then raise exception 'format has no volume yet: type bbl_per_unit or add components'; end if;
  insert into public.skus (brewery_id, brand_id, format_id, name, upc, keg_pool_id, container_source)
    values (p_brewery, p_brand, p_format, coalesce(nullif(trim(p_name), ''), v_brand.name || ' · ' || v_format.name), p_upc, p_keg_pool, private.sku_keg_source(p_brewery, p_format, p_keg_pool)) returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- Contents are editable definitions, but cannot reinterpret an externally used
-- package. Keep typed-volume matching's existing 1e-6 tolerance; derived-only
-- totals must stay exactly equal, including their stored fractional quantities.
create or replace function public.replace_format_components(p_brewery uuid, p_format uuid, p_components jsonb, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_replay jsonb; v_parent public.formats; c record; v_child public.formats;
  v_total numeric; v_old_volume numeric; v_new_volume numeric; v_used boolean;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'replace_format_components', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'format', p_format, 'components', p_components));
  if v_replay is not null then return v_replay; end if;
  select * into v_parent from public.formats where id = p_format and brewery_id = p_brewery for update;
  if v_parent.id is null then raise exception 'format not found'; end if;
  if v_parent.basis <> 'packaged' then raise exception 'only a packaged format composes'; end if;
  if exists (select 1 from public.format_components where child_format_id = p_format) then
    raise exception 'one level only: this format is already a component of another';
  end if;
  select bbl_per_unit into v_old_volume from public.format_volumes where id = p_format;
  delete from public.format_components where parent_format_id = p_format;
  -- Exclude the parent's own contents, not SKU/BOM/other-package references.
  -- The parent lock also serializes those references' packaged-format guards.
  v_used := private.format_used_as_packaged(p_format);
  for c in select (e->>'child_format_id')::uuid as child, (e->>'qty')::numeric as qty
    from jsonb_array_elements(coalesce(p_components, '[]'::jsonb)) e order by child loop
    -- Freeze each child before reading its volume or checking it is atomic.
    select * into v_child from public.formats where id = c.child and brewery_id = p_brewery for share;
    if v_child.id is null then raise exception 'child format not found'; end if;
    if v_child.id = p_format then raise exception 'a format cannot contain itself (cycle)'; end if;
    if v_child.basis <> 'packaged' or v_child.bbl_per_unit is null
       or exists (select 1 from public.format_components where parent_format_id = v_child.id) then
      raise exception 'one level only: children must be atomic packaged formats (a cycle or a composed child is refused)';
    end if;
    insert into public.format_components (brewery_id, parent_format_id, child_format_id, qty) values (p_brewery, p_format, c.child, c.qty);
  end loop;
  if v_parent.bbl_per_unit is not null then
    select sum(fc.qty * f.bbl_per_unit) into v_total from public.format_components fc
      join public.formats f on f.id = fc.child_format_id where fc.parent_format_id = p_format;
    if v_total is not null and abs(v_total - v_parent.bbl_per_unit) > 0.000001 then
      raise exception 'contents volume % bbl does not match this format''s volume % bbl', v_total, v_parent.bbl_per_unit;
    end if;
  end if;
  select bbl_per_unit into v_new_volume from public.format_volumes where id = p_format;
  if v_used and v_old_volume is distinct from v_new_volume then
    raise exception 'format is in use: its derived volume cannot change';
  end if;
  return private.complete_command_request(p_request_id,
    (select to_jsonb(v) from public.format_volumes v where v.id = p_format));
end $$;

-- Take the same parent lock before the volume check, not only later inside the
-- SKU insert trigger: a concurrent clear must not leave a SKU without volume.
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
  select * into v_brand from public.brands where id = p_brand and brewery_id = p_brewery;
  select * into v_format from public.formats where id = p_format and brewery_id = p_brewery for share;
  if v_brand.id is null then raise exception 'brand not found'; end if;
  if v_format.id is null then raise exception 'format not found'; end if;
  if v_format.basis <> 'packaged' then raise exception 'a sku needs a packaged format; a poured format is never stock'; end if;
  if (select bbl_per_unit from public.format_volumes where id = p_format) is null then raise exception 'format has no volume yet: type bbl_per_unit or add components'; end if;
  insert into public.skus (brewery_id, brand_id, format_id, name, upc, keg_pool_id, container_source)
    values (p_brewery, p_brand, p_format, coalesce(nullif(trim(p_name), ''), v_brand.name || ' · ' || v_format.name), p_upc, p_keg_pool, private.sku_keg_source(p_brewery, p_format, p_keg_pool)) returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- #2758: a package built from smaller ones takes its container count from
-- them, as it already takes its volume, so its labels can be counted.

-- Containers in one composed package: 6 four-packs make 24. Null, meaning
-- unknown, when any child has no count, the total is not whole, or there are
-- no contents.
create function private.composed_units_per_case(p_format uuid) returns integer
language sql stable set search_path = '' as $$
  select case when bool_and(c.units_per_case is not null) and sum(fc.qty * c.units_per_case) % 1 = 0
    then sum(fc.qty * c.units_per_case)::integer end
  from public.format_components fc
  join public.formats c on c.id = fc.child_format_id
  where fc.parent_format_id = p_format
$$;
revoke all on function private.composed_units_per_case(uuid) from public, anon, authenticated, service_role;

-- Copied from: 20261222060005_first_package_volume.sql; only the count is new.
-- An unknown count on a format in use may be filled in; a known one may not
-- change. create or replace keeps the grants.
create or replace function public.replace_format_components(p_brewery uuid, p_format uuid, p_components jsonb, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_replay jsonb; v_parent public.formats; c record; v_child public.formats;
  v_total numeric; v_old_volume numeric; v_new_volume numeric; v_used boolean; v_count integer;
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
  v_used := v_old_volume is not null and private.format_used_as_packaged(p_format);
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
  -- A parent with its own typed volume keeps its typed count too.
  if v_parent.bbl_per_unit is null then
    v_count := private.composed_units_per_case(p_format);
    if v_used and v_parent.units_per_case is not null and v_count is distinct from v_parent.units_per_case then
      raise exception 'format is in use: its containers per package cannot change';
    end if;
    update public.formats set units_per_case = v_count where id = p_format;
  end if;
  return private.complete_command_request(p_request_id,
    (select to_jsonb(v) from public.format_volumes v where v.id = p_format));
end $$;

-- Copied from: 20260918100000_format_lifecycle.sql; only the read before the
-- return is new. create or replace keeps the grants.
create or replace function public.create_composed_format(p_brewery uuid, p_name text, p_package_type public.package_type, p_components jsonb, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.formats;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'create_composed_format', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'name', p_name, 'package_type', p_package_type, 'components', p_components));
  if v_replay is not null then return v_replay; end if;
  if p_package_type is null or p_components is null or jsonb_typeof(p_components) <> 'array' then
    raise exception 'Choose a container and package contents';
  end if;
  if jsonb_array_length(p_components) = 0 or exists (
    select 1 from jsonb_array_elements(p_components) e where jsonb_typeof(e->'qty') is distinct from 'number'
  ) then raise exception 'Choose packages and enter positive quantities'; end if;
  insert into public.formats (brewery_id, name, basis, package_type)
    values (p_brewery, btrim(p_name), 'packaged', p_package_type) returning * into v_row;
  -- Reuse the existing child validation in the same transaction. Its request is
  -- internal; replay of the outer command returns before either dependent write.
  perform public.replace_format_components(p_brewery, v_row.id, p_components, private.new_uuid());
  -- Saving the contents set the count, so read the row again.
  select * into v_row from public.formats where id = v_row.id;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- Existing composed formats. A count someone typed is left alone.
update public.formats f set units_per_case = private.composed_units_per_case(f.id)
where f.units_per_case is null and f.bbl_per_unit is null
  and exists (select 1 from public.format_components where parent_format_id = f.id);

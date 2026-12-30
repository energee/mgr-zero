-- Price assignments are pricing work, including writes made by import RPCs.
create function private.guard_catalog_price_assignment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null and (
    (tg_op = 'INSERT' and new.price_group_id is not null)
    or (tg_op = 'UPDATE' and new.price_group_id is distinct from old.price_group_id)
  ) then
    perform private.assert_staff(new.brewery_id, array['admin','pricing_manager']::public.staff_role[]);
  end if;
  return new;
end $$;
revoke all on function private.guard_catalog_price_assignment() from public, anon, authenticated, service_role;

create trigger brands_price_assignment before insert or update of price_group_id on public.brands
for each row execute function private.guard_catalog_price_assignment();
-- Runs after formats_pour_owner, which resolves a legacy brand-owned pour's group.
create trigger formats_price_assignment before insert or update of price_group_id, brand_id, basis on public.formats
for each row execute function private.guard_catalog_price_assignment();

-- Omitted pricing fields preserve the assignment inside the same transaction.
drop function public.upsert_brand(uuid, uuid, text, text, numeric, text, text, uuid, text, uuid, text);
create function public.upsert_brand(
  p_brewery uuid, p_id uuid, p_name text, p_style text, p_abv numeric,
  p_description text, p_category text, p_price_group uuid, p_hops text, p_request_id uuid,
  p_alias text default null, p_keep_price_group boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.brands; v_style uuid; v_payload jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery', p_brewery, 'id', p_id, 'name', p_name, 'style', p_style, 'abv', p_abv,
    'description', p_description, 'category', p_category, 'price_group', p_price_group, 'hops', p_hops);
  if p_alias is not null then v_payload := v_payload || jsonb_build_object('alias', p_alias); end if;
  if p_keep_price_group then v_payload := v_payload || jsonb_build_object('keep_price_group', true); end if;
  v_replay := private.claim_command_request(p_brewery, 'upsert_brand', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;
  if nullif(trim(p_style), '') is not null then
    insert into public.styles (brewery_id, name) values (p_brewery, trim(p_style))
      on conflict (brewery_id, name) do update set name = excluded.name returning id into v_style;
  end if;
  if p_id is null then
    insert into public.brands (brewery_id, name, style_id, abv, description, category, price_group_id, hops, alias)
    values (p_brewery, p_name, v_style, p_abv, p_description, p_category, p_price_group, p_hops, p_alias) returning * into v_row;
  else
    update public.brands set name = p_name, style_id = v_style, abv = p_abv, description = p_description,
      category = p_category, price_group_id = case when p_keep_price_group then price_group_id else p_price_group end,
      hops = p_hops, alias = p_alias
    where id = p_id and brewery_id = p_brewery returning * into v_row;
    if v_row.id is null then raise exception 'brand not found'; end if;
  end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.upsert_brand(uuid, uuid, text, text, numeric, text, text, uuid, text, uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.upsert_brand(uuid, uuid, text, text, numeric, text, text, uuid, text, uuid, text, boolean) to authenticated;

create function public.set_brand_price_group(p_brewery uuid, p_brand uuid, p_price_group uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.brands;
begin
  perform private.assert_staff(p_brewery, array['admin','pricing_manager']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_brand_price_group', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'brand', p_brand, 'price_group', p_price_group));
  if v_replay is not null then return v_replay; end if;
  update public.brands set price_group_id = p_price_group
    where id = p_brand and brewery_id = p_brewery returning * into v_row;
  if v_row.id is null then raise exception 'brand not found'; end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_brand_price_group(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_brand_price_group(uuid, uuid, uuid, uuid) to authenticated;

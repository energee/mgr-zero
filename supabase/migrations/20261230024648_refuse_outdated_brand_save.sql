-- A form saves every field it shows, so a save from an older page put back what
-- someone else had changed since. Each save can now say what it was looking at,
-- and is refused when that is no longer what is saved (#2733).

-- Refuses a save made from an older copy of a record. p_expected holds the values the
-- caller last read; every one it names must equal p_current's. Null means the caller
-- did not say, so nothing is compared. jsonb compares numbers by value: 6.2 is 6.20.
create function private.refuse_outdated_save(p_record text, p_current jsonb, p_expected jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from jsonb_each(p_expected) e where p_current -> e.key is distinct from e.value) then
    raise exception 'This % was changed after you opened it. Reload the page, then make your change again.', p_record
      using errcode = 'MG409';
  end if;
end $$;
revoke all on function private.refuse_outdated_save(text, jsonb, jsonb) from public, anon, authenticated, service_role;

-- Copied from: 20261229120400_catalog_pricing.sql; p_expected and its check are new.
drop function public.upsert_brand(uuid, uuid, text, text, numeric, text, text, uuid, text, uuid, text, boolean);
create function public.upsert_brand(
  p_brewery uuid, p_id uuid, p_name text, p_style text, p_abv numeric,
  p_description text, p_category text, p_price_group uuid, p_hops text, p_request_id uuid,
  p_alias text default null, p_keep_price_group boolean default false, p_expected jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.brands; v_style uuid; v_payload jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery', p_brewery, 'id', p_id, 'name', p_name, 'style', p_style, 'abv', p_abv,
    'description', p_description, 'category', p_category, 'price_group', p_price_group, 'hops', p_hops);
  if p_alias is not null then v_payload := v_payload || jsonb_build_object('alias', p_alias); end if;
  if p_keep_price_group then v_payload := v_payload || jsonb_build_object('keep_price_group', true); end if;
  -- Requests completed before p_expected existed keep their original hash.
  if p_expected is not null then v_payload := v_payload || jsonb_build_object('expected', p_expected); end if;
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
    select * into v_row from public.brands where id = p_id and brewery_id = p_brewery for update;
    if v_row.id is null then raise exception 'brand not found'; end if;
    perform private.refuse_outdated_save('brand', to_jsonb(v_row), p_expected);
    update public.brands set name = p_name, style_id = v_style, abv = p_abv, description = p_description,
      category = p_category, price_group_id = case when p_keep_price_group then price_group_id else p_price_group end,
      hops = p_hops, alias = p_alias
    where id = p_id returning * into v_row;
  end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.upsert_brand(uuid, uuid, text, text, numeric, text, text, uuid, text, uuid, text, boolean, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.upsert_brand(uuid, uuid, text, text, numeric, text, text, uuid, text, uuid, text, boolean, jsonb) to authenticated;

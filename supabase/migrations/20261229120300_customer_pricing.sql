-- Customer creation assigns pricing; account edits and channel reassignment have separate authority.
CREATE OR REPLACE FUNCTION public.upsert_customer(p_brewery uuid, p_id uuid, p_name text, p_type public.customer_type, p_state text, p_sale_channel uuid, p_license_no text, p_payment_terms text, p_tax_treatment public.tax_treatment, p_request_id uuid, p_alias text DEFAULT NULL::text, p_country text DEFAULT 'US'::text, p_release_delay_days integer DEFAULT NULL::integer, p_release_share_pct numeric DEFAULT NULL::numeric, p_clear_release_share boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
declare
  v_replay jsonb; v_row public.customers; v_terms text := nullif(btrim(p_payment_terms), ''); v_payload jsonb;
  v_name text := btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
begin
  if p_id is null then
    perform private.assert_staff(p_brewery, array['admin','pricing_manager']::public.staff_role[]);
  else
    perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  end if;
  v_payload := jsonb_build_object('brewery', p_brewery, 'id', p_id, 'name', p_name, 'type', p_type, 'state', p_state, 'sale_channel', p_sale_channel, 'license_no', p_license_no, 'payment_terms', p_payment_terms, 'tax_treatment', p_tax_treatment);
  if p_alias is not null then v_payload := v_payload || jsonb_build_object('alias', p_alias); end if;
  if p_country is distinct from 'US' then v_payload := v_payload || jsonb_build_object('country', p_country); end if;
  if p_release_delay_days is not null then v_payload := v_payload || jsonb_build_object('release_delay_days', p_release_delay_days); end if;
  if p_release_share_pct is not null then v_payload := v_payload || jsonb_build_object('release_share_pct', p_release_share_pct); end if;
  if p_clear_release_share then v_payload := v_payload || jsonb_build_object('clear_release_share', true); end if;
  v_replay := private.claim_command_request(p_brewery, 'upsert_customer', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;
  if v_name is null or v_name = '' then raise exception 'a customer name is required' using errcode = '22023'; end if;
  if p_sale_channel is null then raise exception 'customer needs a sale channel' using errcode = 'P0001'; end if;
  if p_id is null then
    insert into public.customers (brewery_id, name, type, state, sale_channel_id, license_no, payment_terms, tax_treatment, alias, country, release_delay_days, release_share_pct)
      values (p_brewery, v_name, p_type, p_state, p_sale_channel, p_license_no, coalesce(v_terms, 'net30'), p_tax_treatment, p_alias, p_country, coalesce(p_release_delay_days, 0), p_release_share_pct) returning * into v_row;
  else
    select * into v_row from public.customers where id = p_id and brewery_id = p_brewery for update;
    if not found then raise exception 'customer not found'; end if;
    if p_sale_channel is distinct from v_row.sale_channel_id
       and not public.has_staff_role(p_brewery, array['admin','pricing_manager']::public.staff_role[]) then
      raise exception 'permission denied' using errcode = '42501';
    end if;
    update public.customers set name = v_name, type = p_type, state = p_state, sale_channel_id = p_sale_channel,
      license_no = p_license_no, payment_terms = coalesce(v_terms, payment_terms), tax_treatment = p_tax_treatment,
      alias = p_alias, country = p_country, release_delay_days = coalesce(p_release_delay_days, release_delay_days),
      release_share_pct = case when p_clear_release_share then null else coalesce(p_release_share_pct, release_share_pct) end
      where id = p_id and brewery_id = p_brewery returning * into v_row;
  end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $function$;
revoke all on function public.upsert_customer(uuid, uuid, text, public.customer_type, text, uuid, text, text, public.tax_treatment, uuid, text, text, integer, numeric, boolean) from public, anon, authenticated, service_role;
grant execute on function public.upsert_customer(uuid, uuid, text, public.customer_type, text, uuid, text, text, public.tax_treatment, uuid, text, text, integer, numeric, boolean) to authenticated;

create function public.set_customer_sale_channel(p_brewery uuid, p_customer uuid, p_sale_channel uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.customers;
begin
  perform private.assert_staff(p_brewery, array['admin','pricing_manager']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_customer_sale_channel', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'customer', p_customer, 'sale_channel', p_sale_channel));
  if v_replay is not null then return v_replay; end if;
  if p_sale_channel is null then raise exception 'customer needs a sale channel' using errcode = '22023'; end if;
  update public.customers set sale_channel_id = p_sale_channel
    where id = p_customer and brewery_id = p_brewery returning * into v_row;
  if not found then raise exception 'customer not found'; end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_customer_sale_channel(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_customer_sale_channel(uuid, uuid, uuid, uuid) to authenticated;

-- Kind-specific authorization keeps Pricing Manager out of vendor/material/catalog management.
create or replace function public.similar_names(p_brewery uuid, p_kind text, p_name text, p_exclude uuid default null)
returns table (id uuid, name text) language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery, case
    when p_kind = 'customer' then array['admin', 'sales', 'pricing_manager']
    when p_kind = 'brand' then array['admin', 'sales']
    when p_kind in ('vendor', 'material') then array['admin', 'warehouse', 'brewer']
  end::public.staff_role[]);
  return query
  with candidates as (
    select c.id as record_id, c.name as record_name, v.compared
      from public.customers c cross join lateral (values (c.name), (c.alias)) v(compared)
      where p_kind = 'customer' and c.brewery_id = p_brewery
    union all
    select b.id, b.name, v.compared
      from public.brands b cross join lateral (values (b.name), (b.alias)) v(compared)
      where p_kind = 'brand' and b.brewery_id = p_brewery
    union all
    select v.id, v.name, v.name from public.vendors v
      where p_kind = 'vendor' and v.brewery_id = p_brewery
    union all
    select m.id, m.name, m.name from public.materials m
      where p_kind = 'material' and m.brewery_id = p_brewery
  )
  select c.record_id, c.record_name from candidates c
  where c.compared is not null and c.record_id is distinct from p_exclude
    and private.names_close(c.compared, p_name)
  group by c.record_id, c.record_name
  order by max(private.name_similarity(c.compared, p_name)) desc, c.record_name limit 3;
end $$;

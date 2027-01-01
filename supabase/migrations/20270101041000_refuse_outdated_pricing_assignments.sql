-- Quick assignments compare just the field shown. Omitted expectations keep the
-- original request hash; {"price_group_id": null} means the brand was unpriced.

-- Copied from: 20261229120300_customer_pricing.sql
drop function public.set_customer_sale_channel(uuid, uuid, uuid, uuid);
create function public.set_customer_sale_channel(
  p_brewery uuid, p_customer uuid, p_sale_channel uuid, p_request_id uuid, p_expected jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.customers; v_payload jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','pricing_manager']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery', p_brewery, 'customer', p_customer, 'sale_channel', p_sale_channel);
  if p_expected is not null then v_payload := v_payload || jsonb_build_object('expected', p_expected); end if;
  v_replay := private.claim_command_request(p_brewery, 'set_customer_sale_channel', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;
  if p_sale_channel is null then raise exception 'customer needs a sale channel' using errcode = '22023'; end if;
  select * into v_row from public.customers where id = p_customer and brewery_id = p_brewery for update;
  if not found then raise exception 'customer not found'; end if;
  perform private.refuse_outdated_save('customer', jsonb_build_object('sale_channel_id', v_row.sale_channel_id), p_expected);
  update public.customers set sale_channel_id = p_sale_channel
    where id = p_customer and brewery_id = p_brewery returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_customer_sale_channel(uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.set_customer_sale_channel(uuid, uuid, uuid, uuid, jsonb) to authenticated;

-- Copied from: 20261229120400_catalog_pricing.sql
drop function public.set_brand_price_group(uuid, uuid, uuid, uuid);
create function public.set_brand_price_group(
  p_brewery uuid, p_brand uuid, p_price_group uuid, p_request_id uuid, p_expected jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.brands; v_payload jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','pricing_manager']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery', p_brewery, 'brand', p_brand, 'price_group', p_price_group);
  if p_expected is not null then v_payload := v_payload || jsonb_build_object('expected', p_expected); end if;
  v_replay := private.claim_command_request(p_brewery, 'set_brand_price_group', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;
  select * into v_row from public.brands where id = p_brand and brewery_id = p_brewery for update;
  if not found then raise exception 'brand not found'; end if;
  perform private.refuse_outdated_save('brand', jsonb_build_object('price_group_id', v_row.price_group_id), p_expected);
  update public.brands set price_group_id = p_price_group
    where id = p_brand and brewery_id = p_brewery returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_brand_price_group(uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.set_brand_price_group(uuid, uuid, uuid, uuid, jsonb) to authenticated;

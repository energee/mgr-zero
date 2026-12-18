-- Beer Sales belongs to the connected company, not an individual SKU.
-- Keep accounting identity in the private comparison, never the buyer result.
CREATE OR REPLACE FUNCTION private.portal_quote_snapshot(p_brewery uuid, p_customer uuid, p_ship_to uuid, p_requested date, p_po text, p_note text, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_customer public.customers; v_ship public.ship_tos; v_source public.locations;
  v_lines jsonb; v_deposits jsonb; v_subtotal bigint; v_deposit bigint; v_fees jsonb; v_fee bigint;
  v_qbo_mapping jsonb;
begin
  perform private.assert_order_lines(p_lines);
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e)<>'object' or not (e ?& array['sku_id','qty'])
      or exists (select 1 from jsonb_object_keys(e) k where k not in ('sku_id','qty','release_id'))
      or jsonb_typeof(e->'sku_id')<>'string' or jsonb_typeof(e->'qty')<>'number'
      or (e ? 'release_id' and jsonb_typeof(e->'release_id')<>'string')
      or (e->>'qty')::numeric<=0 or (e->>'qty')::numeric<>trunc((e->>'qty')::numeric)
  ) then raise exception 'quote lines require a SKU and positive whole quantity'; end if;
  if (select count(distinct (e->>'sku_id')::uuid) from jsonb_array_elements(p_lines) e)<>jsonb_array_length(p_lines) then
    raise exception 'duplicate quote line';
  end if;
  select * into v_customer from public.customers where id=p_customer and brewery_id=p_brewery;
  if not found then raise exception 'customer not found'; end if;
  select * into v_ship from public.ship_tos where id=p_ship_to and customer_id=p_customer and brewery_id=p_brewery;
  if not found then raise exception 'ship-to not found'; end if;
  select l.* into v_source from public.breweries b join public.locations l
    on l.id=b.portal_fulfillment_location_id and l.brewery_id=b.id
    where b.id=p_brewery and 'warehouse' = any(l.uses);
  if not found then raise exception 'portal fulfillment source is not configured'; end if;

  with requested as (
    select (e->>'sku_id')::uuid sku_id,(e->>'qty')::numeric qty,(e->>'release_id')::uuid release_id from jsonb_array_elements(p_lines) e
  ), resolved as (
    select r.sku_id,r.qty,r.release_id,p.sku_name,p.brand_name,p.unit_price_cents,
      (r.qty*p.unit_price_cents)::bigint amount_cents,
      k.id pool_id,k.name pool_name,f.keg_size,k.deposit_cents
    from requested r
    join public.sku_prices p on p.brewery_id=p_brewery and p.sale_channel_id=v_customer.sale_channel_id
      and p.sku_id=r.sku_id and p.active
    join public.skus s on s.id=r.sku_id and s.brewery_id=p_brewery
    join public.formats f on f.id=s.format_id
    left join public.keg_pools k on k.id=s.keg_pool_id and k.brewery_id=p_brewery
  )
  select jsonb_agg(jsonb_build_object(
      'skuId',sku_id,'name',sku_name,'product',brand_name,'qty',qty,
      'unitPriceCents',unit_price_cents,'amountCents',amount_cents,
      'depositPoolId',pool_id,'depositName',pool_name,'kegSize',keg_size,
      'depositUnitPriceCents',case when deposit_cents>0 then deposit_cents end)
      || case when release_id is null then '{}'::jsonb else jsonb_build_object('releaseId',release_id) end order by sku_id),
    coalesce(sum(amount_cents),0)
  into v_lines,v_subtotal from resolved;
  if coalesce(jsonb_array_length(v_lines),0)<>jsonb_array_length(p_lines) then
    raise exception 'sku is not active and priced for this customer';
  end if;
  perform private.assert_portal_offers(p_brewery, p_customer, p_requested, p_lines);

  with requested as (
    select (e->>'sku_id')::uuid sku_id,(e->>'qty')::numeric qty from jsonb_array_elements(p_lines) e
  ), deposits as (
    select k.id pool_id,k.name,k.deposit_cents,f.keg_size,sum(r.qty)::int qty
    from requested r join public.skus s on s.id=r.sku_id and s.brewery_id=p_brewery
    join public.formats f on f.id=s.format_id
    join public.keg_pools k on k.id=s.keg_pool_id and k.brewery_id=p_brewery
    where k.deposit_cents>0 group by k.id,k.name,k.deposit_cents,f.keg_size
  )
  select coalesce(jsonb_agg(jsonb_build_object('poolId',pool_id,'name',name,'kegSize',keg_size,
      'qty',qty,'unitPriceCents',deposit_cents,'amountCents',qty*deposit_cents) order by pool_id),'[]'),
    coalesce(sum(qty*deposit_cents),0)
  into v_deposits,v_deposit from deposits;

  with requested as (
    select (e->>'sku_id')::uuid sku_id,(e->>'qty')::numeric qty from jsonb_array_elements(p_lines) e
  ), fees as (
    select s.id,s.name,r.qty,c.one_way_keg_fee_cents fee
    from requested r join public.skus s on s.id=r.sku_id and s.brewery_id=p_brewery
    join public.formats f on f.id=s.format_id and f.brewery_id=p_brewery
    join public.sale_channels c on c.id=v_customer.sale_channel_id and c.brewery_id=p_brewery
    where f.package_type='keg' and s.container_source is null and c.one_way_keg_fee_cents>0
  )
  select coalesce(jsonb_agg(jsonb_build_object('name',name,'qty',qty,'unitPriceCents',fee,'amountCents',(qty*fee)::bigint) order by id),'[]'),
    coalesce(sum(qty*fee),0)::bigint
  into v_fees,v_fee from fees;

  select jsonb_build_object('connectionId',c.id,'realmId',c.realm_id,'beerSalesItemId',c.qbo_beer_sales_item_id)
    || case when v_deposit>0 then jsonb_build_object('depositItemId',c.qbo_deposit_item_id) else '{}'::jsonb end
    || case when v_fee>0 then jsonb_build_object('oneWayFeeItemId',c.qbo_one_way_fee_item_id) else '{}'::jsonb end
  into v_qbo_mapping from public.qbo_connections c where c.brewery_id=p_brewery;

  return jsonb_build_object(
    'input',jsonb_build_object('shipToId',p_ship_to,'requestedShipDate',p_requested,'poNumber',p_po,'note',p_note,'lines',p_lines),
    'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name,'qboCustomerId',v_customer.qbo_customer_id,'qboRealmId',v_customer.qbo_realm_id),
    'qboMapping',v_qbo_mapping,
    'source',jsonb_build_object('id',v_source.id,'name',v_source.name,'address',v_source.address),
    'destination',jsonb_build_object('id',v_ship.id,'label',v_ship.label,'address1',v_ship.address1,'address2',v_ship.address2,'city',v_ship.city,'state',v_ship.state,'zip',v_ship.zip),
    'lines',v_lines,'deposits',v_deposits,'subtotalCents',v_subtotal,
    'depositCents',v_deposit,'oneWayFees',v_fees,'oneWayFeeCents',v_fee,'amountBeforeTaxCents',v_subtotal+v_deposit+v_fee
  );
end $function$;

create or replace function public.portal_quote_order(
  p_brewery uuid, p_customer uuid, p_ship_to uuid, p_requested date,
  p_po text, p_note text, p_lines jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; v_snapshot jsonb; v_result jsonb;
  v_quote uuid:=private.new_uuid(); v_connection uuid; v_beer_item text; v_deposit_item text; v_fee_item text;
  v_public_lines jsonb; v_tax_lines jsonb; v_public_deposits jsonb;
begin
  v_actor:=private.assert_customer(p_brewery,p_customer);
  v_replay:=private.claim_command_request(p_brewery,'portal_quote_order',p_request_id,
    jsonb_build_object('brewery',p_brewery,'customer',p_customer,'shipToId',p_ship_to,'requestedShipDate',p_requested,'poNumber',p_po,'note',p_note,'lines',p_lines));
  if v_replay is not null then return v_replay; end if;
  v_snapshot:=private.portal_quote_snapshot(p_brewery,p_customer,p_ship_to,p_requested,p_po,p_note,p_lines);
  select coalesce(jsonb_agg(x-array['depositPoolId','depositName','kegSize','depositUnitPriceCents']),'[]') into v_public_lines
    from jsonb_array_elements(v_snapshot->'lines') x;
  select coalesce(jsonb_agg(x-array['poolId']),'[]') into v_public_deposits
    from jsonb_array_elements(v_snapshot->'deposits') x;
  select c.id,c.qbo_beer_sales_item_id,c.qbo_deposit_item_id,c.qbo_one_way_fee_item_id into v_connection,v_beer_item,v_deposit_item,v_fee_item
  from public.qbo_connections c
  where c.brewery_id=p_brewery and c.state='connected'
    and c.id=(v_snapshot#>>'{qboMapping,connectionId}')::uuid
    and c.realm_id=v_snapshot#>>'{qboMapping,realmId}'
    and c.qbo_beer_sales_item_id=v_snapshot#>>'{qboMapping,beerSalesItemId}'
    and nullif(c.qbo_beer_sales_item_id,'') is not null
    and 'com.intuit.quickbooks.accounting'=any(c.granted_scopes)
    and 'indirect-tax.tax-calculation.quickbooks'=any(c.granted_scopes)
    and c.realm_id=v_snapshot#>>'{customer,qboRealmId}'
    and nullif(v_snapshot#>>'{customer,qboCustomerId}','') is not null
    and nullif(v_snapshot#>>'{source,address}','') is not null
    and ((v_snapshot->>'depositCents')::bigint=0 or (nullif(c.qbo_deposit_item_id,'') is not null
      and c.qbo_deposit_item_id=v_snapshot#>>'{qboMapping,depositItemId}'))
    and ((v_snapshot->>'oneWayFeeCents')::bigint=0 or (nullif(c.qbo_one_way_fee_item_id,'') is not null
      and c.qbo_one_way_fee_item_id=v_snapshot#>>'{qboMapping,oneWayFeeItemId}'))
    and exists(select 1 from private.integration_tokens t where t.brewery_id=p_brewery and t.provider='qbo' and t.connection_id=c.id);
  if v_connection is not null then
    select coalesce(jsonb_agg(jsonb_build_object('itemId',v_beer_item,'qty',(x->>'qty')::numeric,
      'unitPriceCents',(x->>'unitPriceCents')::int)),'[]') into v_tax_lines
      from jsonb_array_elements(v_snapshot->'lines') x;
    if (v_snapshot->>'depositCents')::bigint>0 then
      v_tax_lines:=v_tax_lines||jsonb_build_array(jsonb_build_object(
        'itemId',v_deposit_item,'qty',1,'unitPriceCents',(v_snapshot->>'depositCents')::int));
    end if;
    if (v_snapshot->>'oneWayFeeCents')::bigint>0 then
      v_tax_lines:=v_tax_lines||jsonb_build_array(jsonb_build_object(
        'itemId',v_fee_item,'qty',1,'unitPriceCents',(v_snapshot->>'oneWayFeeCents')::int));
    end if;
    v_snapshot:=v_snapshot||jsonb_build_object('taxInput',jsonb_build_object(
      'transactionDate',coalesce(p_requested,private.brewery_today(p_brewery)),'customerId',v_snapshot#>>'{customer,qboCustomerId}',
      'sourceAddress',v_snapshot#>>'{source,address}',
      'destinationAddress',concat_ws(', ',v_snapshot#>>'{destination,address1}',v_snapshot#>>'{destination,address2}',v_snapshot#>>'{destination,city}',v_snapshot#>>'{destination,state}',v_snapshot#>>'{destination,zip}'),
      'lines',v_tax_lines));
  end if;
  v_result:=jsonb_build_object('quoteId',v_quote,'expiresAt',now()+interval '10 minutes','taxStatus','pending',
    'source',v_snapshot->'source','destination',v_snapshot->'destination','lines',v_public_lines,'deposits',v_public_deposits,
    'subtotalCents',(v_snapshot->>'subtotalCents')::bigint,'depositCents',(v_snapshot->>'depositCents')::bigint,
    'oneWayFees',v_snapshot->'oneWayFees','oneWayFeeCents',(v_snapshot->>'oneWayFeeCents')::bigint,
    'amountBeforeTaxCents',(v_snapshot->>'amountBeforeTaxCents')::bigint,'taxReady',v_connection is not null);
  insert into private.portal_order_quotes(id,actor_id,brewery_id,customer_id,request_id,snapshot,result,connection_id)
    values(v_quote,v_actor,p_brewery,p_customer,p_request_id,v_snapshot,v_result,v_connection);
  return private.complete_command_request(p_request_id,v_result);
end $$;

-- Preserve the release/batch locks and the later saved-draft terms correction.
-- The brewery lock also prevents insertion of a previously absent connection;
-- the connection lock serializes mapping changes and company replacement.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.portal_submit_quote(uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  v_old text := '  perform 1 from public.breweries where id=p_brewery for update;';
  v_new text := $new$  perform 1 from public.breweries where id=p_brewery for update;
  perform 1 from public.qbo_connections where brewery_id=p_brewery for update;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'portal_submit_quote brewery lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

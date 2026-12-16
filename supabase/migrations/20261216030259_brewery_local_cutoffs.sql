-- Planning, portal estimates and sent purchase orders share the brewery's day.
-- Existing document dates and backdated receipt history remain unchanged.
create or replace function public.send_purchase_order(p_brewery uuid, p_po uuid, p_sent_via text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_po public.purchase_orders;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'send_purchase_order', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'po', p_po, 'sent_via', p_sent_via));
  if v_replay is not null then return v_replay; end if;
  v_po := private.lock_purchase_order(p_brewery, p_po, array['draft']::public.po_status[]);
  update public.purchase_orders set status = 'sent', ordered_on = private.brewery_today(p_brewery), sent_via = p_sent_via, sent_by = v_actor
  where id = p_po returning * into v_po;
  return private.complete_command_request(p_request_id, to_jsonb(v_po));
end $$;

-- A receipt before sending is date evidence, not an observed delivery time.
-- Exclude the whole PO before ranking so ten eligible orders still contribute.
create or replace view public.vendor_lead_times with (security_invoker = true) as
  with per_po as (
    select po.brewery_id, po.vendor_id, po.sent_via,
           max(r.received_on) - po.ordered_on as lead_days,
           min(r.received_on) - po.ordered_on as first_lead_days,
           max(r.received_on) - po.expected_on as late_days,
           row_number() over (partition by po.vendor_id order by po.ordered_on desc, po.id) as recency
    from public.purchase_orders po join public.receipts r on r.po_id = po.id
    where po.status = 'received' and po.ordered_on is not null
    group by po.id
    having min(r.received_on) >= po.ordered_on)
  select brewery_id, vendor_id, sent_via, count(*)::int as n,
         round(avg(lead_days), 1) as avg_lead_days,
         round(avg(first_lead_days), 1) as avg_first_lead_days,
         round(avg(late_days), 1) as avg_late_days
  from per_po where recency <= 10
  group by 1, 2, 3;

create or replace function public.order_packaging_shortfall_rows()
returns table (brewery_id uuid, sku_id uuid, units numeric, needed_by date)
language sql stable security definer set search_path = '' as $$
  with ord as (
    select al.brewery_id, al.sku_id, sum(al.qty) as qty, min(o.requested_ship_date) as ship_on
    from public.allocations al
    join public.order_lines ol on ol.id = al.ref and ol.brewery_id = al.brewery_id
    join public.orders o on o.id = ol.order_id and o.brewery_id = al.brewery_id
    where al.source = 'order_line' and al.status = 'open'
      and al.brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer']::public.staff_role[]))
    group by 1, 2
  ), supply as (
    select r.brewery_id, o.sku_id, o.qty_planned as units
    from public.packaging_runs r join public.packaging_run_outputs o on o.run_id = r.id
    where r.closed_at is null and r.cancelled_at is null
    union all
    select b.brewery_id, b.sku_id, b.units from public.projected_batch_packaging_units b
  ), planned as (
    select brewery_id, sku_id, sum(units) as qty from supply group by 1, 2
  )
  select a.brewery_id, a.sku_id, least(-a.qty, ord.qty) - coalesce(p.qty, 0),
    coalesce(ord.ship_on, private.brewery_today(a.brewery_id))
  from public.atp a
  join ord on ord.brewery_id = a.brewery_id and ord.sku_id = a.sku_id
  left join planned p on p.brewery_id = a.brewery_id and p.sku_id = a.sku_id
  where least(-a.qty, ord.qty) > coalesce(p.qty, 0);
$$;

create or replace view public.material_requirements with (security_invoker = true) as
  with sku_units as (
    select r.brewery_id, o.sku_id, o.qty_planned as units, r.planned_on as needed_by, false as projected
    from public.packaging_runs r join public.packaging_run_outputs o on o.run_id = r.id
    where r.closed_at is null and r.cancelled_at is null
    union all
    select b.brewery_id, b.sku_id, b.units, b.needed_by, true from public.projected_batch_packaging_units b
    union all
    select d.brewery_id, d.sku_id, d.units, d.needed_by, true from public.order_packaging_shortfall_rows() d
  ), req as (
    select b.brewery_id, ri.material_id, sum(ri.per_bbl_qty * b.planned_bbl) as required,
      min(b.planned_on) as needed_by, 0::numeric as projected
    from public.batches b join public.recipe_ingredients ri on ri.recipe_version_id = b.recipe_version_id
    where b.brewed_on is null and b.cancelled_at is null group by 1, 2
    union all
    select q.brewery_id, q.material_id, sum(q.qty), min(q.needed_by), coalesce(sum(q.qty) filter (where q.projected), 0)
    from (
      select u.brewery_id, bom.material_id, u.needed_by, u.projected,
        case when pm.base_uom = 'each' then ceil(u.units * bom.qty_per_unit) else u.units * bom.qty_per_unit end as qty
      from sku_units u
      join public.skus s on s.id = u.sku_id
      join public.format_bom bom on bom.format_id = s.format_id
      join public.materials pm on pm.id = bom.material_id
    ) q group by 1, 2
  ), gap as (
    select req.brewery_id, req.material_id, sum(req.required) as required, min(req.needed_by) as needed_by,
      coalesce(oh.qty, 0) as on_hand, coalesce(oo.qty, 0) as on_order,
      sum(req.required) - coalesce(oh.qty, 0) - coalesce(oo.qty, 0) as short,
      sum(req.projected) as projected
    from req
    left join public.material_on_hand oh on oh.material_id = req.material_id
    left join public.material_on_order oo on oo.material_id = req.material_id
    group by 1, 2, oh.qty, oo.qty
  )
  select gap.brewery_id, gap.material_id, gap.required, gap.needed_by, gap.on_hand, gap.on_order, gap.short,
    m.name as material_name, m.base_uom, m.purchase_uom, m.purchase_uom_factor,
    ceil(greatest(gap.short, 0) / m.purchase_uom_factor) as purchase_units_short,
    coalesce(c.vendor_id, m.default_vendor_id) as vendor_id, v.name as vendor_name, v.lead_time_days,
    public.add_business_days(gap.needed_by, -v.lead_time_days) as buy_by,
    coalesce(public.add_business_days(gap.needed_by, -v.lead_time_days) < (now() at time zone br.timezone)::date, false) as out_of_reach,
    c.contract_id, c.qty_available as contract_qty_available, c.unit_cost_cents as contract_unit_cost_cents,
    gap.projected
  from gap join public.materials m on m.id = gap.material_id
  join public.breweries br on br.id = gap.brewery_id
  left join lateral (
    select cb.contract_id, cb.vendor_id, cb.qty_available, mc.unit_cost_cents
    from public.contract_balances cb join public.material_contracts mc on mc.id = cb.contract_id
    where cb.material_id = gap.material_id and cb.qty_available > 0
      and (mc.starts_on is null or mc.starts_on <= (now() at time zone br.timezone)::date)
      and (mc.ends_on is null or mc.ends_on >= (now() at time zone br.timezone)::date)
    order by mc.ends_on nulls last limit 1
  ) c on true
  left join public.vendors v on v.id = coalesce(c.vendor_id, m.default_vendor_id);

create or replace function public.portal_schedule_rows()
returns table (brewery_id uuid, brand_id uuid, brand_name text, planned_week date, listed boolean)
language sql stable security definer set search_path = '' as $$
  select distinct b.brewery_id, b.intended_brand_id, br.name, date_trunc('week', b.planned_on::timestamp)::date,
         exists (select 1 from public.sku_prices p
                 where p.brewery_id = b.brewery_id and p.brand_name = br.name and p.active
                   and p.sale_channel_id = c.sale_channel_id)
  from public.customers c
  join public.batches b on b.brewery_id = c.brewery_id and b.brewed_on is null and b.cancelled_at is null
    and b.planned_on >= date_trunc('week', private.brewery_today(c.brewery_id)::timestamp)::date
  join public.brands br on br.id = b.intended_brand_id and br.brewery_id = b.brewery_id
  where c.id in (select public.my_customer_ids());
$$;

create or replace function public.portal_quote_order(
  p_brewery uuid, p_customer uuid, p_ship_to uuid, p_requested date,
  p_po text, p_note text, p_lines jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; v_snapshot jsonb; v_result jsonb;
  v_quote uuid:=private.new_uuid(); v_connection uuid; v_realm text; v_deposit_item text; v_fee_item text;
  v_public_lines jsonb; v_tax_lines jsonb; v_public_deposits jsonb;
begin
  v_actor:=private.assert_customer(p_brewery,p_customer);
  v_replay:=private.claim_command_request(p_brewery,'portal_quote_order',p_request_id,
    jsonb_build_object('brewery',p_brewery,'customer',p_customer,'shipToId',p_ship_to,'requestedShipDate',p_requested,'poNumber',p_po,'note',p_note,'lines',p_lines));
  if v_replay is not null then return v_replay; end if;
  v_snapshot:=private.portal_quote_snapshot(p_brewery,p_customer,p_ship_to,p_requested,p_po,p_note,p_lines);
  select coalesce(jsonb_agg(x-array['qboItemId','qboRealmId','depositPoolId','depositName','kegSize','depositUnitPriceCents']),'[]') into v_public_lines
    from jsonb_array_elements(v_snapshot->'lines') x;
  select coalesce(jsonb_agg(x-array['poolId']),'[]') into v_public_deposits
    from jsonb_array_elements(v_snapshot->'deposits') x;
  select c.id,c.realm_id,c.qbo_deposit_item_id,c.qbo_one_way_fee_item_id into v_connection,v_realm,v_deposit_item,v_fee_item
  from public.qbo_connections c
  where c.brewery_id=p_brewery and c.state='connected'
    and 'com.intuit.quickbooks.accounting'=any(c.granted_scopes)
    and 'indirect-tax.tax-calculation.quickbooks'=any(c.granted_scopes)
    and c.realm_id=v_snapshot#>>'{customer,qboRealmId}'
    and nullif(v_snapshot#>>'{customer,qboCustomerId}','') is not null
    and nullif(v_snapshot#>>'{source,address}','') is not null
    and not exists(select 1 from jsonb_array_elements(v_snapshot->'lines') x
      where nullif(x->>'qboItemId','') is null or x->>'qboRealmId'<>c.realm_id)
    and ((v_snapshot->>'depositCents')::bigint=0 or nullif(c.qbo_deposit_item_id,'') is not null)
    and ((v_snapshot->>'oneWayFeeCents')::bigint=0 or nullif(c.qbo_one_way_fee_item_id,'') is not null)
    and exists(select 1 from private.integration_tokens t where t.brewery_id=p_brewery and t.provider='qbo' and t.connection_id=c.id);
  if v_connection is not null then
    select coalesce(jsonb_agg(jsonb_build_object('itemId',x->>'qboItemId','qty',(x->>'qty')::numeric,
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

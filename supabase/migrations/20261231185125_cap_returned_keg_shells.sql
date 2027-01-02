-- #2749: credit the beer even when its shells were already returned or lost.
-- Both full-beer return paths use this helper, once per shipped source.
create or replace function private.return_keg_shells(p_shipment uuid,p_sku uuid,p_qty numeric,p_location uuid,p_bin uuid)
returns void language plpgsql set search_path = '' as $$
declare v_pool uuid; v_size public.keg_size; v_brewery uuid; v_customer uuid; v_held integer;
begin
  if p_shipment is null then return; end if;
  -- Physical ownership is frozen at shipment, independently of deposit charges.
  select sh.brewery_id,o.customer_id,(shell->>'pool_id')::uuid,(shell->>'keg_size')::public.keg_size
    into v_brewery,v_customer,v_pool,v_size
    from public.shipments sh join public.orders o on o.id=sh.order_id and o.brewery_id=sh.brewery_id
    join public.order_events event on event.order_id=sh.order_id and event.brewery_id=sh.brewery_id and event.event='shipped'
    cross join lateral jsonb_array_elements(coalesce(event.payload->'keg_shells','[]'::jsonb)) shell
    where sh.id=p_shipment and (shell->>'sku_id')::uuid=p_sku;
  -- Legacy shipments never posted shells; preserve their fractional beer returns.
  if v_pool is null then return; end if;
  if p_qty<>trunc(p_qty) then raise exception 'returnable kegs return in whole kegs'; end if;
  -- Beer stock is written first by both callers. Serialize the balance read
  -- with other shell writers, and see earlier sources' returns in this call.
  perform private.lock_ledger(v_brewery, 'keg_events');
  select coalesce(sum(qty),0) into v_held from public.keg_customer_balances
    where brewery_id=v_brewery and customer_id=v_customer and pool_id=v_pool and keg_size=v_size;
  -- The rest were already returned or lost. Never block the customer's credit.
  if least(p_qty,v_held)<=0 then return; end if;
  insert into public.keg_events(brewery_id,pool_id,keg_size,location_id,bin_id,qty,reason,customer_id,shipment_id,note,created_by)
    values(v_brewery,v_pool,v_size,p_location,p_bin,least(p_qty::integer,v_held),'returned',v_customer,p_shipment,'returned with beer',auth.uid());
end $$;
revoke all on function private.return_keg_shells(uuid,uuid,numeric,uuid,uuid) from public,anon,authenticated,service_role;

-- Saving a route and receiving its stock must agree on which happens first.
-- Hold the transfer through stop insertion, just as receipt holds it through posting.
do $migration$
declare
  definition text := pg_get_functiondef('private.save_route_impl(uuid,uuid,text,date,uuid,text,text,jsonb)'::regprocedure);
  eligibility text := $sql$select 1 from public.stock_transfers where id = v_tr and brewery_id = p_brewery and status in ('picked','in_transit')$sql$;
begin
  if strpos(definition, eligibility) = 0 then raise exception 'unexpected transfer eligibility in save_route_impl'; end if;
  execute replace(definition, eligibility, eligibility || ' for update');
end $migration$;

-- A stop left for a later route may already be in transit. Check the current
-- route's departure, not the status inherited from the earlier route.
do $migration$
declare
  definition text := pg_get_functiondef('private.receive_stock_transfer_impl(uuid,jsonb)'::regprocedure);
  lock_transfer text := $sql$t := private.lock_transfer(p_transfer, array['picked','in_transit']::public.stock_transfer_status[]);$sql$;
  route_guard text := $sql$
  if exists (
    select 1 from public.deliveries d join public.routes r on r.id = d.route_id
    where d.stock_transfer_id = p_transfer and d.delivered_at is null and r.departed_at is null
  ) then
    raise exception 'Depart the route or remove this transfer from its stops before receiving it';
  end if;$sql$;
begin
  if strpos(definition, lock_transfer) = 0 or strpos(definition, 'coalesce(v_qty, l.qty_picked, l.qty)') = 0
     or strpos(definition, 'coalesce(l.qty_picked,l.qty)') = 0 then
    raise exception 'unexpected lock or quantity checks in receive_stock_transfer_impl';
  end if;
  definition := replace(definition, lock_transfer, lock_transfer || route_guard);
  -- Both the default and the explicit upper bound are zero for an unpicked line.
  definition := replace(definition, 'coalesce(v_qty, l.qty_picked, l.qty)', 'coalesce(v_qty, l.qty_picked, 0)');
  execute replace(definition, 'coalesce(l.qty_picked,l.qty)', 'coalesce(l.qty_picked,0)');
end $migration$;

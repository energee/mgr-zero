-- Complete transfer already puts a taproom transfer order's beer in the taproom, so list_routes never
-- offers its shipment as a stop. save_route still accepted one; refuse it beside the pickup check.
do $migration$
declare
  definition text := pg_get_functiondef('private.save_route_impl(uuid,uuid,text,date,uuid,text,text,jsonb)'::regprocedure);
  pickup_guard text := $sql$) then raise exception 'a pickup order is not delivered on a route'; end if;$sql$;
  transfer_guard text := $sql$
    if v_ship is not null and exists (
      select 1 from public.shipments sh join public.orders o on o.id = sh.order_id and o.brewery_id = sh.brewery_id
      where sh.id = v_ship and o.kind = 'taproom_transfer'
    ) then raise exception 'a taproom transfer order is not delivered on a route'; end if;$sql$;
begin
  if strpos(definition, pickup_guard) = 0 then raise exception 'unexpected pickup check in save_route_impl'; end if;
  execute replace(definition, pickup_guard, pickup_guard || transfer_guard);
end $migration$;

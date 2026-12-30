-- Saving a route replaces its stops, so a save from an older page took off stops a
-- coworker had just added. An edit must now say which plan it changes, and is refused
-- when that is no longer the saved plan (#2774). See private.refuse_outdated_save.
-- The vehicle and name are left out: they are trimmed when saved, so a person's own second save would differ.
-- Copied from: 00001_baseline.sql; p_expected and its check are new.
drop function public.save_route(uuid, uuid, text, date, uuid, text, text, jsonb, uuid);
create function public.save_route(
  p_brewery uuid, p_id uuid, p_name text, p_delivery_date date, p_driver uuid, p_vehicle text, p_note text, p_stops jsonb, p_request_id uuid,
  p_expected jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_result jsonb; v_route public.routes;
begin
  perform private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'save_route', p_request_id,
    jsonb_build_object('id', p_id, 'name', p_name, 'delivery_date', p_delivery_date, 'driver', p_driver, 'vehicle', p_vehicle, 'note', p_note, 'stops', p_stops)
      || case when p_expected is null then '{}'::jsonb else jsonb_build_object('expected', p_expected) end);
  if v_replay is not null then return v_replay; end if;
  -- save_route_impl refuses a route that is not found.
  select * into v_route from public.routes where id = p_id and brewery_id = p_brewery for update;
  if found then
    if p_expected is null then
      raise exception 'Reload this route before you change it. An edit must send expected, the plan as last read.' using errcode = 'MG409';
    end if;
    perform private.refuse_outdated_save('route', jsonb_build_object(
      'delivery_date', v_route.delivery_date, 'driver', v_route.driver_user_id,
      'stops', (select coalesce(jsonb_object_agg(coalesce(shipment_id, stock_transfer_id), stop_no), '{}') from public.deliveries where route_id = p_id)
    ), p_expected);
  end if;
  v_result := private.save_route_impl(p_brewery, p_id, p_name, p_delivery_date, p_driver, p_vehicle, p_note, p_stops);
  return private.complete_command_request(p_request_id, v_result);
end $$;
revoke all on function public.save_route(uuid, uuid, text, date, uuid, text, text, jsonb, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_route(uuid, uuid, text, date, uuid, text, text, jsonb, uuid, jsonb) to authenticated;

-- The refusal named the other route by its internal id. Name the document and the route as the Deliveries pages do.
do $migration$
declare
  definition text := pg_get_functiondef('private.save_route_impl(uuid,uuid,text,date,uuid,text,text,jsonb)'::regprocedure);
  old_text text := $old$    if v_route is not null and v_route <> v_id then raise exception 'document is already on route %', v_route; end if;$old$;
  new_text text := $new$    if v_route is not null and v_route <> v_id then
      raise exception '% is already on another route: %',
        (select private.doc_no('ORD', o.order_no) from public.shipments sh join public.orders o on o.id = sh.order_id where sh.id = v_ship
         union all select private.doc_no('TRF', t.transfer_no) from public.stock_transfers t where t.id = v_tr),
        (select coalesce(other.name, 'Route') || ' · ' || to_char(other.delivery_date, 'Mon FMDD, YYYY') from public.routes other where other.id = v_route);
    end if;$new$;
begin
  if position(old_text in definition) = 0 then raise exception 'unexpected already-on-route refusal in save_route_impl'; end if;
  execute replace(definition, old_text, new_text);
end $migration$;

-- A transfer raised and picked again while Complete transfer was open still
-- moved the older, smaller quantity, and cancelled the rest without saying so:
-- a transfer asks for no shortage reason. An order with a reason already typed
-- did the same. A shipped line can now say which ordered quantity it was drawn
-- with, as a pick does, and is refused when that changed since.
-- Without that quantity nothing is compared, so older requests work as before.
do $migration$
declare
  definition text := pg_get_functiondef('private.ship_order_impl(uuid,jsonb,text,text,text,date)'::regprocedure);
  old_start text := $old$  if not exists (select 1 from jsonb_array_elements(p_ship) e where (e->>'qty_shipped')::numeric is distinct from 0) then$old$;
  new_start text := $new$  if exists (select 1 from jsonb_array_elements(p_ship) e join public.order_lines l on l.id = (e->>'line_id')::uuid
             where (e->>'qty_ordered')::numeric <> l.qty_ordered) then
    raise exception 'This order was changed after you opened it. Check the current lines and counts before shipping.' using errcode = 'MG409';
  end if;
  if not exists (select 1 from jsonb_array_elements(p_ship) e where (e->>'qty_shipped')::numeric is distinct from 0) then$new$;
begin
  if strpos(definition, old_start) = 0 then
    raise exception 'ship_order_impl start did not match';
  end if;
  execute replace(definition, old_start, new_start);
end $migration$;

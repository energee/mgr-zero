-- #2798: placing a saved draft locks the draft before its customer and ship-to. Deleting
-- either one locks that record, then checks which orders name it. The check has to wait
-- for a draft locked "for update", which closed a cycle. "No key update" lets the check
-- read the draft, and still stops staff or a coworker from changing it.
do $migration$
declare
  v_target regprocedure := 'public.portal_submit_quote(uuid,uuid,uuid,uuid,uuid)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_old text := $old$  -- it then waits here, before this holds a record that they need.
  if p_order is not null then
    perform 1 from public.orders where id=p_order and brewery_id=p_brewery and customer_id=p_customer for update;
$old$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'portal_submit_quote draft lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, replace(v_old, 'for update', 'for no key update'));
end $migration$;

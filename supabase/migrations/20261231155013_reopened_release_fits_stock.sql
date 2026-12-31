-- 20261231155013_reopened_release_fits_stock.sql: a stock release past its order-by
-- date gives its beer back, and moving that date later took it again without a
-- check, so two releases could sell the same cases (#2801). Reopening a release is
-- now checked against the free stock, like making one larger.
do $migration$
declare
  v_patch record; v_definition text := pg_get_functiondef('public.update_release(uuid,uuid,numeric,date,uuid,numeric)'::regprocedure);
begin
  for v_patch in select * from (values
    ('v_batch uuid; v_pool numeric;', 'v_batch uuid; v_pool numeric; v_open boolean;'),
    ('select r.confirmed into v_confirmed from', 'select r.confirmed, r.open into v_confirmed, v_open from'),
    ('  if v_row.batch_id is null and p_qty > v_row.qty then',
     '  -- A release past its order-by date claims no stock, so opening it again claims all of it.
  if v_row.batch_id is null and (p_qty > v_row.qty
      or (not v_open and (p_orders_close_on is null or p_orders_close_on >= private.brewery_today(p_brewery)))) then'),
    ('greatest(v_free - (v_row.qty - v_confirmed), 0)',
     'trim_scale(greatest(v_free - case when v_open then v_row.qty - v_confirmed else 0 end, 0))')
  ) as p(old_text, new_text)
  loop
    if strpos(v_definition, v_patch.old_text) = 0 then
      raise exception 'update_release did not match the expected definition: %', v_patch.old_text;
    end if;
    v_definition := replace(v_definition, v_patch.old_text, v_patch.new_text);
  end loop;
  execute v_definition;
end $migration$;

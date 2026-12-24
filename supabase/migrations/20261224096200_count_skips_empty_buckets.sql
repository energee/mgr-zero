-- The weekly count no longer asks for a typed 0 on a bin, beer and lot already
-- at zero, so its list stops growing with every used-up lot. A bucket below
-- zero stays: it needs Warehouse. The worksheet, print labels and count command
-- all read this one snapshot, so they agree. Saved receipts keep their old lines.
do $migration$
declare
  v_definition text := pg_get_functiondef('private.taproom_count_snapshot(uuid,uuid)'::regprocedure);
  v_old text := 'from movements group by bin_id, sku_id, lot_id';
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'taproom_count_snapshot buckets did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_old || ' having sum(qty) <> 0');
end $migration$;

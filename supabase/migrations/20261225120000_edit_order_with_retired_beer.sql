-- A line already on an order keeps the price it was ordered at. Looking its
-- price up again refused every edit of an order that held a beer since
-- switched off or unpriced. Only a newly added beer needs a current price.
do $migration$
declare
  target regprocedure := 'private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_price text := $old$case when o.kind = 'wholesale' then private.order_line_price$old$;
begin
  if strpos(definition, old_price) = 0 then
    raise exception 'adjust_order_lines_impl price lookup did not match the expected definition';
  end if;
  -- An existing line's 0 is never stored: the insert conflicts, and the update leaves the price alone.
  execute replace(definition, old_price,
    $new$case when o.kind = 'wholesale' and not v_existing then private.order_line_price$new$);
end $migration$;

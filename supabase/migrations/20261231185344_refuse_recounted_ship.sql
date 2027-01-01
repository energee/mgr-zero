-- Check the reviewed pick, not the amount being shipped: a partial shipment
-- can deliberately leave beer behind. Older requests omit the pick, so <> is
-- unknown for them and the ordered check still applies independently.
do $migration$
declare
  definition text := pg_get_functiondef('private.ship_order_impl(uuid,jsonb,text,text,text,date)'::regprocedure);
  ordered_check text := $old$where (e->>'qty_ordered')::numeric <> l.qty_ordered$old$;
  both_checks text := ordered_check || $new$
                or (e->>'qty_picked')::numeric <> l.qty_picked$new$;
begin
  if strpos(definition, ordered_check) = 0 then
    raise exception 'ship_order_impl ordered check did not match';
  end if;
  execute replace(definition, ordered_check, both_checks);
end $migration$;

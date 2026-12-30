-- Shipping an order with every line at 0 closed it as shipped: no invoice, no
-- backorder, and the customer's beer cancelled without anyone saying so. Ship
-- now refuses it. Sales or Admin cancels the order instead, with a reason (#2784).
-- A missing or negative quantity still gets its own message further down.
do $migration$
declare
  definition text := pg_get_functiondef('private.ship_order_impl(uuid,jsonb,text,text,text,date)'::regprocedure);
  old_start text := $old$  v_posted_at := clock_timestamp();$old$;
  new_start text := $new$  if not exists (select 1 from jsonb_array_elements(p_ship) e where (e->>'qty_shipped')::numeric is distinct from 0) then
    raise exception 'Nothing to ship. Ask Sales or Admin to cancel this order.';
  end if;
  v_posted_at := clock_timestamp();$new$;
begin
  if (length(definition) - length(replace(definition, old_start, ''))) <> length(old_start) then
    raise exception 'ship_order_impl start did not match once';
  end if;
  execute replace(definition, old_start, new_start);
end $migration$;

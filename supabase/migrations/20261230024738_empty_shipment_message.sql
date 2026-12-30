-- Who may cancel an order depends on the order and on the person, and the page
-- works that out. The database's own refusal names no role, so it stays true
-- when those permissions change (#2784).
do $migration$
declare
  definition text := pg_get_functiondef('private.ship_order_impl(uuid,jsonb,text,text,text,date)'::regprocedure);
  old_message text := 'Nothing to ship. Ask Sales or Admin to cancel this order.';
begin
  if strpos(definition, old_message) = 0 then
    raise exception 'ship_order_impl empty shipment message did not match';
  end if;
  execute replace(definition, old_message, 'Nothing to ship. Cancel this order instead, or ask someone who can.');
end $migration$;

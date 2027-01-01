-- A changed balance proves neither who changed it nor whether it was a new receipt.
do $migration$
declare
  definition text := pg_get_functiondef('public.receive_purchase_order(uuid,uuid,uuid,uuid,date,jsonb,uuid)'::regprocedure);
  old_message text := 'Someone else received part of this order. Check what is left and receive again.';
begin
  if strpos(definition, old_message) = 0 then
    raise exception 'receive_purchase_order conflict message did not match';
  end if;
  execute replace(definition, old_message, 'The amount due changed after this order was loaded.');
end $migration$;

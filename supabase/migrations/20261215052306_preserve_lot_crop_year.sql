-- A prefilled year on a later delivery must not overwrite a receiver's correction.
do $migration$
declare
  definition text := pg_get_functiondef('public.receive_purchase_order(uuid,uuid,uuid,uuid,date,jsonb,uuid)'::regprocedure);
  incoming_first text := 'crop_year = coalesce(excluded.crop_year, public.material_lots.crop_year)';
begin
  if strpos(definition, incoming_first) = 0 then
    raise exception 'receive_purchase_order crop year assignment did not match';
  end if;
  execute replace(definition, incoming_first,
    'crop_year = coalesce(public.material_lots.crop_year, excluded.crop_year)');
end $migration$;

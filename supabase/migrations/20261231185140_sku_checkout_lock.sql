-- #2927: share edits must serialize on the brand before the SKU. Checkout locks
-- those rows in reverse order, so first wait at the brewery, as Square does.
do $migration$
declare
  v_target regprocedure := 'public.update_sku(uuid,uuid,boolean,text,uuid,uuid,boolean,numeric,boolean,boolean,boolean)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_brand text := '  -- All share editors take the brand lock before a SKU lock, matching the trigger.';
begin
  if strpos(v_definition, v_brand) = 0 then
    raise exception 'update_sku brand lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_brand, $new$  perform 1 from public.breweries where id = p_brewery for share;
$new$ || v_brand);
end $migration$;

-- #2798: matching Square sales to beers locks each beer and package as its sale comes up,
-- while portal_submit_quote locks them by id. An insert that names the brewery used to
-- keep the two apart. The lighter brewery lock in 20261231155006 lets that insert through,
-- so take a share lock before the first match: it waits for an order being placed.
do $migration$
declare
  v_target regprocedure;
  v_definition text;
  v_match text := 'PERFORM private.reconcile_pos_sale(';
begin
  foreach v_target in array array[
    'public.record_square_sales_page(uuid,uuid,uuid,uuid,bigint,text[],text,text,jsonb,jsonb)',
    'public.set_pos_item_mapping(uuid,text,text,uuid,uuid,boolean,uuid)',
    'public.set_pos_location_mapping(uuid,text,uuid,uuid)'
  ]::regprocedure[] loop
    v_definition := pg_get_functiondef(v_target);
    if (length(v_definition) - length(replace(v_definition, v_match, ''))) <> length(v_match) then
      raise exception '% did not match the expected definition', v_target;
    end if;
    execute replace(v_definition, v_match,
      '-- Wait for a portal order being placed, before locking the beers it uses (#2798).
  PERFORM 1 FROM public.breweries WHERE id=p_brewery FOR SHARE;
  ' || v_match);
  end loop;
end $migration$;

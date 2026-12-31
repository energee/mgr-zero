-- #2929: after the inventory ledger, lock the same rows in the same order as
-- portal_submit_quote. A depletion also shares the buyer's sale channel.
-- Keep preview reads unlocked and rebuild the approval from the locked rows.
do $migration$
declare
  v_target regprocedure := 'private.inventory_movement_proposal(uuid,uuid,uuid,uuid,numeric,public.movement_type,uuid,text,text,uuid,boolean)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_catalog text := $old$  if p_lock then
    select brand_id,format_id into v_brand,v_format from public.skus$old$;
  v_source text := $old$    perform 1 from public.locations where id=p_location and brewery_id=p_brewery for share;
$old$;
  v_channel text := $old$    if p_lock then perform 1 from public.sale_channels where id=p_sale_channel and brewery_id=p_brewery for share; end if;
$old$;
begin
  if strpos(v_definition, v_catalog) = 0 or strpos(v_definition, v_source) = 0 or strpos(v_definition, v_channel) = 0 then
    raise exception 'inventory_movement_proposal locks did not match the expected definition';
  end if;
  v_definition := replace(replace(v_definition, v_source, ''), v_channel, '');
  execute replace(v_definition, v_catalog, $new$  if p_lock then
    if p_sale_channel is not null then
      perform 1 from public.sale_channels where id=p_sale_channel and brewery_id=p_brewery for share;
    end if;
    perform 1 from public.locations where id=p_location and brewery_id=p_brewery for share;
    select brand_id,format_id into v_brand,v_format from public.skus$new$);
end $migration$;

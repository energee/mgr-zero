-- #2929: the parent format must stay locked while reading its components.
-- A checkout at another location can lock the packs before the case. Wait
-- at the brewery before either format, as Square matching does (#2798).
do $migration$
declare
  v_target regprocedure := 'private.inventory_movement_proposal(uuid,uuid,uuid,uuid,numeric,public.movement_type,uuid,text,text,uuid,boolean)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_lock text := $old$  if p_lock then
    if p_sale_channel is not null then$old$;
begin
  if strpos(v_definition, v_lock) = 0 then
    raise exception 'inventory_movement_proposal lock order did not match the expected definition';
  end if;
  execute replace(v_definition, v_lock, $new$  if p_lock then
    perform 1 from public.breweries where id=p_brewery for share;
    if p_sale_channel is not null then$new$);
end $migration$;

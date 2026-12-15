-- A raise clears the pick for recount. If a later edit needs beer put back,
-- restore the physical count for the existing order, Put back and restock reads.
-- Leave the order confirmed: restoring a count does not complete a re-pick.
do $migration$
declare
  definition text := pg_get_functiondef('private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure);
  old_guard text := $old$    update public.orders set
      -- Staged excess still needs put-back while other lines await re-pick.
      needs_restock = needs_restock or v_dropped_picked or exists (
        select 1 from public.order_lines where order_id = p_order
          and coalesce(qty_picked, (v_staged_picks->>id::text)::numeric) > qty_ordered),$old$;
  new_guard text := $new$    update public.order_lines set qty_picked = (v_staged_picks->>id::text)::numeric
    where order_id = p_order and qty_picked is null
      and (v_staged_picks->>id::text)::numeric > qty_ordered;
    update public.orders set
      needs_restock = needs_restock or v_dropped_picked or exists (
        select 1 from public.order_lines where order_id = p_order and qty_picked > qty_ordered),$new$;
begin
  if strpos(definition, old_guard) = 0 then
    raise exception 'adjust_order_lines_impl staged guard did not match';
  end if;
  execute replace(definition, old_guard, new_guard);
end $migration$;

-- Cancellation keeps nothing. New counts, including zero, take precedence.
do $migration$
declare
  definition text := pg_get_functiondef('private.cancel_order_impl(uuid,text)'::regprocedure);
  old_guard text := $old$  update public.orders set status = 'cancelled',
    needs_restock = needs_restock
      or exists (select 1 from public.order_lines where order_id = p_order and qty_picked > 0)
      or exists (
        select 1 from public.order_lines ol
        cross join (
          select e.payload->'staged_picks' as picks from public.order_events e
          where e.order_id = p_order and e.event in ('lines_adjusted', 'restocked')
          order by e.created_at desc limit 1
        ) pending
        where ol.order_id = p_order and ol.qty_picked is null and pending.picks ? ol.id::text
      )
  where id = p_order;$old$;
  new_guard text := $new$  update public.order_lines ol set qty_picked = (pending.picks->>ol.id::text)::numeric
  from (
    select e.payload->'staged_picks' as picks from public.order_events e
    where e.order_id = p_order and e.event in ('lines_adjusted', 'restocked')
    order by e.created_at desc limit 1
  ) pending
  where ol.order_id = p_order and ol.qty_picked is null and pending.picks ? ol.id::text;
  update public.orders set status = 'cancelled',
    needs_restock = needs_restock
      or exists (select 1 from public.order_lines where order_id = p_order and qty_picked > 0)
  where id = p_order;$new$;
begin
  if strpos(definition, old_guard) = 0 then
    raise exception 'cancel_order_impl staged guard did not match';
  end if;
  execute replace(definition, old_guard, new_guard);
end $migration$;

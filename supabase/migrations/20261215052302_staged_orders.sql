-- Staged stock survives repeated adjustments while an order waits for re-pick.
-- Keep cleared positive counts in the adjustment event, not in the pick count:
-- raising still requires a recount and does not itself require put-back.
do $migration$
declare
  v_definition text := pg_get_functiondef('private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure);
  v_old text;
  v_new text;
begin
  for v_old, v_new in select * from (values
    ($old$declare o public.orders; l record; v_line uuid; v_before jsonb; v_existing boolean; v_dropped_picked boolean; w jsonb; v_skus uuid[];$old$,
     $new$declare o public.orders; l record; v_line uuid; v_before jsonb; v_existing boolean; v_dropped_picked boolean; w jsonb; v_skus uuid[]; v_staged_picks jsonb;$new$),
    ($old$  select jsonb_object_agg(ol.sku_id, ol.qty_ordered) into v_before
  from public.order_lines ol where ol.order_id = p_order;
  -- #811: a counted line dropped from a picked order leaves staged beer behind.
  v_dropped_picked := o.status = 'picked' and exists (select 1 from public.order_lines
    where order_id = p_order and coalesce(qty_picked, 0) > 0
      and sku_id not in (select (e->>'sku_id')::uuid from jsonb_array_elements(p_lines) e));$old$,
     $new$  select jsonb_object_agg(ol.sku_id, ol.qty_ordered) into v_before
  from public.order_lines ol where ol.order_id = p_order;
  -- Only the last adjustment's pending counts matter. Put-back clears them;
  -- a new count (including zero) replaces the pending count for that line.
  select e.payload->'staged_picks' into v_staged_picks
  from public.order_events e where e.order_id = p_order and e.event in ('lines_adjusted', 'restocked')
  order by e.created_at desc limit 1;
  select coalesce(jsonb_object_agg(ol.id, coalesce(ol.qty_picked, (v_staged_picks->>ol.id::text)::numeric)), '{}'::jsonb)
    into v_staged_picks
  from public.order_lines ol where ol.order_id = p_order
    and coalesce(ol.qty_picked, (v_staged_picks->>ol.id::text)::numeric, 0) > 0;
  v_dropped_picked := exists (select 1 from public.order_lines
    where order_id = p_order and v_staged_picks ? id::text
      and sku_id not in (select (e->>'sku_id')::uuid from jsonb_array_elements(p_lines) e));$new$),
    ($old$when o.status = 'picked' and excluded.qty_ordered$old$,
     $new$when o.status in ('confirmed', 'picked') and excluded.qty_ordered$new$),
    ($old$repick_since = case when exists (select 1 from public.order_lines where order_id = p_order and qty_picked is null)$old$,
     $new$repick_since = case when o.status = 'picked' and exists (select 1 from public.order_lines where order_id = p_order and qty_picked is null)$new$),
    ($old$  if o.status = 'picked' then
    update public.orders set
      -- staged beer to put back: a dropped counted line, or counted above the new order
      needs_restock = needs_restock or v_dropped_picked or exists (
        select 1 from public.order_lines where order_id = p_order and qty_picked > qty_ordered),$old$,
     $new$  if o.status in ('confirmed', 'picked') then
    update public.orders set
      -- Staged excess still needs put-back while other lines await re-pick.
      needs_restock = needs_restock or v_dropped_picked or exists (
        select 1 from public.order_lines where order_id = p_order
          and coalesce(qty_picked, (v_staged_picks->>id::text)::numeric) > qty_ordered),$new$),
    ($old$  insert into public.order_events (brewery_id, order_id, actor, event, payload)
  values (o.brewery_id, p_order, auth.uid(), 'lines_adjusted',
          jsonb_build_object('before', v_before, 'lines', p_lines, 'reason', p_reason)
            || case when p_reason_code is null then '{}'::jsonb else jsonb_build_object('reason_code', p_reason_code) end);$old$,
     $new$  -- Retain only positive staged counts whose line is now uncounted.
  select coalesce(jsonb_object_agg(ol.id, v_staged_picks->ol.id::text), '{}'::jsonb) into v_staged_picks
  from public.order_lines ol where ol.order_id = p_order and ol.qty_picked is null
    and v_staged_picks ? ol.id::text;
  insert into public.order_events (brewery_id, order_id, actor, event, payload, created_at)
  values (o.brewery_id, p_order, auth.uid(), 'lines_adjusted',
          jsonb_build_object('before', v_before, 'lines', p_lines, 'reason', p_reason)
            || case when p_reason_code is null then '{}'::jsonb else jsonb_build_object('reason_code', p_reason_code) end
            || case when v_staged_picks = '{}'::jsonb then '{}'::jsonb else jsonb_build_object('staged_picks', v_staged_picks) end,
          clock_timestamp());$new$)
  ) as patches(old_text, new_text) loop
    if strpos(v_definition, v_old) = 0 then
      raise exception 'adjust_order_lines_impl staged-stock patch did not match the expected definition';
    end if;
    v_definition := replace(v_definition, v_old, v_new);
  end loop;
  execute v_definition;
end $migration$;

-- Preserve obligations from dropped lines, and recover positive staged counts
-- cleared by a raise. A fresh zero count or put-back must not resurrect them.
do $migration$
declare
  v_definition text := pg_get_functiondef('private.cancel_order_impl(uuid,text)'::regprocedure);
  v_old text := $old$  -- Staged beer is a fact about the lines, not the status: a picked order sent
  -- back to confirmed by an added line still holds its counted beer.
  update public.orders set status = 'cancelled',
    needs_restock = exists (select 1 from public.order_lines where order_id = p_order and qty_picked > 0)
  where id = p_order;$old$;
  v_new text := $new$  -- Preserve earlier put-back work even when its picked line was removed.
  update public.orders set status = 'cancelled',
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
  where id = p_order;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'cancel_order_impl staged-stock patch did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

-- Both marker writes use wall-clock time so their order also holds when more
-- than one command runs in a transaction (now() is fixed at transaction start).
do $migration$
declare
  v_definition text := pg_get_functiondef('private.confirm_restock_impl(uuid)'::regprocedure);
  v_old text := $old$  insert into public.order_events (brewery_id, order_id, actor, event, payload)
  values (o.brewery_id, p_order, auth.uid(), 'restocked', jsonb_build_object('lines', v_lines));$old$;
  v_new text := $new$  insert into public.order_events (brewery_id, order_id, actor, event, payload, created_at)
  values (o.brewery_id, p_order, auth.uid(), 'restocked', jsonb_build_object('lines', v_lines), clock_timestamp());$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'confirm_restock_impl staged-stock patch did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

-- An order picked in full went back to confirmed when Sales added a line, and
-- stayed there when Sales took the line off again: nothing was left to count,
-- but Ship was not offered. A change that takes away the last uncounted line of
-- an order that was picked before now ends the re-pick (#2799).
-- A count restored by a cut still does not end one (20261215052307).
do $migration$
declare
  definition text := pg_get_functiondef('private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure);
  old_declare text := $old$v_added uuid[] := '{}';
begin$old$;
  new_declare text := $new$v_added uuid[] := '{}'; v_uncounted boolean; v_restored boolean;
begin$new$;
  old_drop text := $old$  -- Drop lines (and their open allocations) not present in the new set.$old$;
  new_drop text := $new$  v_uncounted := exists (select 1 from public.order_lines where order_id = p_order and qty_picked is null);
  -- Drop lines (and their open allocations) not present in the new set.$new$;
  old_restore text := $old$      and (v_staged_picks->>id::text)::numeric > qty_ordered;
    update public.orders set$old$;
  new_restore text := $new$      and (v_staged_picks->>id::text)::numeric > qty_ordered;
    v_restored := found;
    update public.orders set$new$;
  old_end text := $old$                          then coalesce(repick_since, now()) else repick_since end
    where id = p_order;$old$;
  new_end text := $new$                          then coalesce(repick_since, now()) else repick_since end
    where id = p_order;
    -- Taking off the last uncounted line leaves an order that was picked before
    -- fully counted, so it is picked again (#2799).
    if o.repick_since is not null and v_uncounted and not v_restored then
      perform private.mark_picked_if_complete(p_order);
    end if;$new$;
begin
  if strpos(definition, old_declare) = 0 or strpos(definition, old_drop) = 0
     or strpos(definition, old_restore) = 0 or strpos(definition, old_end) = 0 then
    raise exception 'adjust_order_lines_impl re-pick did not match';
  end if;
  execute replace(replace(replace(replace(definition, old_declare, new_declare), old_drop, new_drop), old_restore, new_restore), old_end, new_end);
end $migration$;

-- #2528: every short order carries a reason before it ships (owner, 2026-12-25).
-- ship_order asked for one only below the picked count, so a line picked short
-- shipped and invoiced less than was ordered without saying why. It now asks
-- below the ordered count too. Taproom transfers still need none.
do $migration$
declare
  target regprocedure := 'private.ship_order_impl(uuid,jsonb,text,text,text,date)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_rule text := $old$    -- #624: a wholesale line shipped below picked says why, on the line the
    -- buyer reads. The ship form prefills any short-pick reason, so an
    -- unchanged one is resent rather than retyped; a full ship leaves it alone.
    if o.kind = 'wholesale' and sp.qty < coalesce(v_line.qty_picked, 0) then
      if sp.short_reason is null then raise exception 'shortage reason is required when shipping less than picked'; end if;$old$;
begin
  if strpos(definition, old_rule) = 0 then
    raise exception 'ship_order_impl shortage rule did not match the expected definition';
  end if;
  execute replace(definition, old_rule,
    $new$    -- #624, #2528: a wholesale line shipped below ordered says why, on the line
    -- the buyer reads. The ship form prefills any short-pick reason, so an
    -- unchanged one is resent rather than retyped; a full ship leaves it alone.
    -- greatest: an older line can be picked above its order.
    if o.kind = 'wholesale' and sp.qty < greatest(v_line.qty_ordered, v_line.qty_picked) then
      if sp.short_reason is null then raise exception 'shortage reason is required when shipping less than ordered'; end if;$new$);
end $migration$;

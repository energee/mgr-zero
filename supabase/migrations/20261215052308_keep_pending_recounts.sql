-- An adjustment snapshots only lines awaiting recount. Put back changes only
-- counted lines, so it cannot retire that snapshot. A new pick (even zero)
-- takes precedence over it, and the next adjustment replaces it.
do $migration$
declare
  target regprocedure;
  definition text;
  old_filter text := $old$e.event in ('lines_adjusted', 'restocked')$old$;
begin
  foreach target in array array[
    'private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure,
    'private.cancel_order_impl(uuid,text)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if strpos(definition, old_filter) = 0 then
      raise exception 'pending recount lookup did not match %', target;
    end if;
    definition := replace(definition, 'pending counts matter. Put-back clears them;', 'pending counts matter;');
    execute replace(definition, old_filter, $new$e.event = 'lines_adjusted'$new$);
  end loop;
end $migration$;

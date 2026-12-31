-- #2798: two more functions follow the lock order in .agents/ARCHITECTURE.md, now that
-- the brewery lock in portal_submit_quote no longer keeps them apart from it.

-- Saving a recipe moves its unbrewed batches in one update, which locks them in whatever
-- sequence they are read. An order for two of those batches locks them by id.
do $migration$
declare
  v_target regprocedure := 'public.create_recipe_version(uuid,uuid,jsonb,jsonb,jsonb,numeric,numeric,integer,numeric,text,jsonb,uuid,integer)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_old text := '  update public.batches set recipe_version_id = v_row.id where id = any(v_batches);';
begin
  if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
    raise exception 'create_recipe_version batch update did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, $new$  -- By id, as portal_submit_quote locks them (#2798).
  perform 1 from public.batches where id = any(v_batches) order by id for no key update;
$new$ || v_old);
end $migration$;

-- Discarding a draft locked the brewery before the order, to match the old sequence in
-- portal_submit_quote. That now locks the draft first, so the discard only needs the order.
do $migration$
declare
  v_target regprocedure := 'public.portal_discard_draft(uuid,uuid,uuid,uuid)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_old text := $old$  -- Brewery before order, as portal_submit_quote locks them. The cancelled event
  -- needs the brewery row, so the other order deadlocks with placing the draft.
  perform 1 from public.breweries where id = p_brewery for key share;
$old$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'portal_discard_draft brewery lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, '');
end $migration$;

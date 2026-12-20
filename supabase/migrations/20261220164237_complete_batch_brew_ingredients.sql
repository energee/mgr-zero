-- complete_batch already checks every brew turn by brewed_on. Only separate
-- cellar additions have their own time of use; a brew ingredient's entry time
-- can be later than the day the tank was emptied.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.complete_batch(uuid,uuid,uuid,numeric,date)'::regprocedure);
  v_old text := 'from public.batch_additions d where d.batch_id = p_batch and d.at > v_close';
  v_new text := 'from public.batch_additions d where d.batch_id = p_batch and d.brew_record_id is null and d.at > v_close';
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'complete_batch addition guard did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

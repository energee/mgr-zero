-- Keep the live release's authorization, replay, cellar lock and date guards.
-- An already-counted empty stay needs no pending-packaging reconciliation.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.release_tank_for_packaging(uuid,uuid,date,numeric,uuid)'::regprocedure);
  v_edit record;
begin
  for v_edit in select * from (values
    ('or p_confirm_in_tank_bbl <= 0 then', 'or p_confirm_in_tank_bbl < 0 then'),
    ('acknowledged volume must be positive and finite', 'acknowledged volume must be nonnegative and finite'),
    ('if v_available <= 0 then raise exception ''this occupancy has no positive tank volume to release''; end if;',
     'if v_available < 0 then raise exception ''this occupancy has a negative tank balance; correct it before releasing''; end if;'),
    ('  if (select count(*) from public.packaging_runs where brewery_id = p_brewery',
     '  if v_available = 0 and exists (select 1 from public.packaging_runs where brewery_id = p_brewery
      and occupancy_id = p_occupancy and closed_at is null and cancelled_at is null) then
    raise exception ''Cannot free an empty tank with unfinished packaging run %; close or cancel it first.'',
      (select ''RUN-'' || lpad(run_no::text, greatest(4, length(run_no::text)), ''0'')
       from public.packaging_runs where brewery_id = p_brewery and occupancy_id = p_occupancy
         and closed_at is null and cancelled_at is null order by run_no limit 1);
  end if;
  if (select count(*) from public.packaging_runs where brewery_id = p_brewery'),
    ('set ended_at = v_at, packaging_pending_on = p_on',
     'set ended_at = v_at, packaging_pending_on = case when v_available > 0 then p_on else null end')
  ) as edits(old_text, new_text) loop
    if array_length(string_to_array(v_definition, v_edit.old_text), 1) <> 2 then
      raise exception 'release_tank_for_packaging does not contain the expected check exactly once: %', v_edit.old_text;
    end if;
    v_definition := replace(v_definition, v_edit.old_text, v_edit.new_text);
  end loop;
  execute v_definition;
end $migration$;

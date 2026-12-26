-- A brew entered late could not be moved, released or written off on an earlier
-- day. Its ingredient rows carry the time they were entered, so they looked like
-- something added to the tank afterwards. Every brew turn is already checked by
-- brewed_on, so skip those rows here, as 20261220164237 did for complete_batch.
--
-- Emptying a tank by an earlier-dated transfer was also refused after an older
-- loss on it was reclassified. The two rows a reclassification writes change the
-- loss's class, not what the tank held. complete_batch, record_cellar_loss and
-- release_tank_for_packaging already skip those two rows.
do $migration$
declare
  v_edit record;
  v_definition text;
begin
  for v_edit in select * from (values
    ('public.record_cellar_loss(uuid,uuid,numeric,uuid,date)'::regprocedure,
      'where batch_id = v_occ.batch_id and (occupancy_id = p_occupancy or occupancy_id is null) and at > v_at',
      'where batch_id = v_occ.batch_id and brew_record_id is null and (occupancy_id = p_occupancy or occupancy_id is null) and at > v_at'),
    ('public.release_tank_for_packaging(uuid,uuid,date,numeric,uuid)'::regprocedure,
      'where batch_id = v_occ.batch_id and (occupancy_id = p_occupancy or occupancy_id is null) and at > v_at',
      'where batch_id = v_occ.batch_id and brew_record_id is null and (occupancy_id = p_occupancy or occupancy_id is null) and at > v_at'),
    ('private.cellar_transfer(uuid,uuid,uuid,uuid,numeric,numeric,uuid,date)'::regprocedure,
      'from public.batch_additions where batch_id = v_from.batch_id',
      'from public.batch_additions where batch_id = v_from.batch_id and brew_record_id is null'),
    ('private.cellar_transfer(uuid,uuid,uuid,uuid,numeric,numeric,uuid,date)'::regprocedure,
      'from public.volume_adjustments where occupancy_id = v_from.id and at > v_at)',
      'from public.volume_adjustments where occupancy_id = v_from.id and at > v_at and reclassification_id is null)')
  ) as edits(target, old_text, new_text) loop
    v_definition := pg_get_functiondef(v_edit.target);
    if array_length(string_to_array(v_definition, v_edit.old_text), 1) <> 2 then
      raise exception '% does not contain the expected check exactly once: %', v_edit.target, v_edit.old_text;
    end if;
    execute replace(v_definition, v_edit.old_text, v_edit.new_text);
  end loop;
end $migration$;

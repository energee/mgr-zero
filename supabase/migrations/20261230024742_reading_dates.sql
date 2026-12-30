-- record_fermentation_reading refuses a time in the future, and in a tank a day
-- before that tank took the beer (#2735). A misdated reading stayed the tank's
-- newest one, or became the batch's original gravity.
-- A reading that names only a batch keeps no early limit: imported history uses it.
-- The checks come after the replay, so a retry of a saved reading still answers.
-- The body is otherwise the one in 20261014100300_history_without_tanks.sql.
create or replace function public.record_fermentation_reading(
  p_brewery uuid, p_batch uuid, p_occupancy uuid, p_at timestamptz, p_temp_f numeric,
  p_gravity_plato numeric, p_ph numeric, p_note text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_row public.fermentation_readings; v_batch public.batches; v_held uuid;
  v_started timestamptz; v_tz text;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'record_fermentation_reading', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'batch', p_batch, 'occupancy', p_occupancy, 'at', p_at, 'temp_f', p_temp_f,
      'gravity_plato', p_gravity_plato, 'ph', p_ph, 'note', p_note));
  if v_replay is not null then return v_replay; end if;

  perform private.lock_cellar_workflow(p_brewery);
  -- The time comes from the device, so a clock a few minutes fast is not refused.
  if p_at > now() + interval '10 minutes' then raise exception 'a reading cannot be dated in the future'; end if;
  if p_occupancy is not null then
    perform private.assert_open_occupancy(p_brewery, p_occupancy);
    select o.batch_id, o.started_at, b.timezone into v_held, v_started, v_tz
      from public.vessel_occupancies o join public.breweries b on b.id = o.brewery_id where o.id = p_occupancy;
    if p_batch is not null and p_batch <> v_held then raise exception 'occupancy does not hold this batch'; end if;
    -- Days, not instants: a transfer fills a tank during the day, and a reading taken that morning is fine.
    -- least(): a brew day dated ahead still takes a reading now.
    if (p_at at time zone v_tz)::date < (least(v_started, now()) at time zone v_tz)::date then
      raise exception 'a reading cannot be dated before the tank held this beer';
    end if;
  else
    if p_batch is null then raise exception 'a reading needs a batch or an occupancy'; end if;
    select * into v_batch from public.batches where id = p_batch and brewery_id = p_brewery;
    if v_batch.id is null then raise exception 'batch not found'; end if;
    if v_batch.cancelled_at is not null then raise exception 'batch is cancelled'; end if;
    if v_batch.brewed_on is null then raise exception 'batch has not been brewed'; end if;
    if v_batch.closed_at is not null and exists (select 1 from public.vessel_occupancies where batch_id = p_batch)
      then raise exception 'batch is closed'; end if;
    v_held := p_batch;
  end if;

  insert into public.fermentation_readings (brewery_id, batch_id, occupancy_id, at, temp_f, gravity_plato, ph, note, created_by)
  values (p_brewery, v_held, p_occupancy, coalesce(p_at, now()), p_temp_f, p_gravity_plato, p_ph, p_note, v_actor)
  returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

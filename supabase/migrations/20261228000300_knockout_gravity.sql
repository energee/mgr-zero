-- The brew and its optional first reading share one transaction and replay key.
drop function public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean,boolean);
CREATE FUNCTION public.record_brew_day(p_brewery uuid, p_batch uuid, p_vessel uuid, p_initial_bbl numeric, p_brewed_on date, p_request_id uuid, p_actuals jsonb DEFAULT NULL::jsonb, p_process jsonb DEFAULT '{}'::jsonb, p_confirm_empty boolean DEFAULT false, p_ingredients_pending boolean DEFAULT false, p_starting_gravity_plato numeric DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_replay jsonb; v_batch public.batches; v_vessel public.vessels; v_occ public.vessel_occupancies;
  v_start timestamptz; v_tz text; v_payload jsonb; v_record public.brew_records;
  v_turn integer := 1; v_current_bbl numeric;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery',p_brewery,'batch',p_batch,'vessel',p_vessel,'initial_bbl',p_initial_bbl,'brewed_on',p_brewed_on);
  if p_actuals is not null or p_process<>'{}'::jsonb or p_confirm_empty then
    v_payload := v_payload || jsonb_build_object('actuals',p_actuals,'process',p_process,'confirm_empty',p_confirm_empty);
  end if;
  if p_ingredients_pending then
    if p_actuals is not null or p_confirm_empty then
      raise exception 'Ingredients pending cannot be combined with actuals or confirmation of zero use.';
    end if;
    v_payload := v_payload || jsonb_build_object('ingredients_pending',true);
  end if;
  if p_starting_gravity_plato is not null then
    v_payload := v_payload || jsonb_build_object('starting_gravity_plato',p_starting_gravity_plato);
  end if;
  v_replay := private.claim_command_request(p_brewery,'record_brew_day',p_request_id,v_payload);
  if v_replay is not null then return v_replay; end if;

  perform private.assert_brew_process(p_process);
  if p_initial_bbl is null or p_initial_bbl<=0 or p_initial_bbl<>round(p_initial_bbl,3) or p_initial_bbl::text in ('NaN','Infinity','-Infinity') then raise exception 'knockout barrels must be positive with at most three decimals'; end if;
  perform private.lock_cellar_workflow(p_brewery);

  select * into v_vessel from public.vessels where id = p_vessel and brewery_id = p_brewery for update;
  if v_vessel.id is null then raise exception 'vessel not found'; end if;
  select * into v_batch from public.batches where id = p_batch and brewery_id = p_brewery for update;
  if v_batch.id is null then raise exception 'batch not found'; end if;
  if v_batch.cancelled_at is not null then raise exception 'batch is cancelled'; end if;
  if v_batch.closed_at is not null then raise exception 'batch is closed'; end if;
  if exists(select 1 from public.report_filings where brewery_id=p_brewery and filed_at is not null and period_end>=p_brewed_on) then raise exception 'a filed report already depends on this brew turn date'; end if;
  if v_batch.brewed_on is not null then
    if p_starting_gravity_plato is not null then raise exception 'Starting gravity belongs to the first brew turn only.'; end if;
    if p_brewed_on < v_batch.brewed_on then raise exception 'brew turn cannot precede the first brew day'; end if;
    select * into v_occ from public.vessel_occupancies
      where brewery_id=p_brewery and batch_id=p_batch and vessel_id=p_vessel and ended_at is null for update;
    if v_occ.id is null then raise exception 'brew turn must use the batch existing open tank'; end if;
    if exists(select 1 from public.transfers where from_occupancy_id=v_occ.id or to_occupancy_id=v_occ.id) then raise exception 'a cellar transfer already depends on this batch'; end if;
    if exists(select 1 from public.packaging_runs where occupancy_id=v_occ.id and cancelled_at is null and (started_at is not null or closed_at is not null)) then raise exception 'started packaging already depends on this batch'; end if;
    select bbl into v_current_bbl from public.occupancy_volumes where occupancy_id=v_occ.id;
    perform private.assert_vessel_fits(v_vessel,v_current_bbl+p_initial_bbl);
    update public.vessel_occupancies set initial_bbl=initial_bbl+p_initial_bbl where id=v_occ.id returning * into v_occ;
    select coalesce(max(turn),0)+1 into v_turn from public.brew_records where batch_id=p_batch;
  else
    -- A vessel emptied earlier on the same local day is available from that instant.
    select timezone into v_tz from public.breweries where id = p_brewery;
    select greatest(p_brewed_on::timestamp at time zone v_tz, max(o.ended_at)) into v_start
    from public.vessel_occupancies o
    where o.vessel_id = p_vessel
      and o.ended_at >= p_brewed_on::timestamp at time zone v_tz
      and o.ended_at < (p_brewed_on + 1)::timestamp at time zone v_tz;
    if exists (
      select 1 from public.vessel_occupancies o
      where o.vessel_id = p_vessel
        and tstzrange(o.started_at, o.ended_at) && tstzrange(v_start, null)
    ) then raise exception 'vessel % is occupied on %; empty it first', v_vessel.name, p_brewed_on; end if;

    update public.batches set brewed_on = p_brewed_on where id = p_batch returning * into v_batch;
    perform private.assert_vessel_fits(v_vessel, p_initial_bbl);
    insert into public.vessel_occupancies (brewery_id, vessel_id, batch_id, started_at, initial_bbl)
    values (p_brewery, p_vessel, p_batch, v_start, p_initial_bbl) returning * into v_occ;
    -- A day of steady gravity can mark beer Finished. Count from recording, not
    -- midnight. For a backdated brew use the latest instant on its local day.
    if p_starting_gravity_plato is not null then
      insert into public.fermentation_readings (brewery_id, batch_id, occupancy_id, at, gravity_plato, created_by)
      values (p_brewery, p_batch, v_occ.id,
        greatest(v_start, least(now(), ((p_brewed_on + 1)::timestamp at time zone v_tz) - interval '1 microsecond')),
        p_starting_gravity_plato, auth.uid());
    end if;
  end if;
  insert into public.brew_records(brewery_id,batch_id,occupancy_id,recipe_version_id,brewed_on,initial_bbl,plan_snapshot,process,turn,created_by,ingredients_pending)
    values(p_brewery,p_batch,v_occ.id,v_batch.recipe_version_id,p_brewed_on,p_initial_bbl,private.brew_plan_snapshot(p_batch),p_process,v_turn,auth.uid(),p_ingredients_pending)
    returning * into v_record;
  if not p_ingredients_pending then
    perform private.append_brew_actuals(v_record.id,p_actuals,p_confirm_empty);
  end if;
  return private.complete_command_request(p_request_id,
    jsonb_build_object('batch',to_jsonb(v_batch),'occupancy',to_jsonb(v_occ),'record',to_jsonb(v_record)));
end $function$;

revoke all on function public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean,boolean,numeric) from public,anon,service_role;
grant execute on function public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean,boolean,numeric) to authenticated;

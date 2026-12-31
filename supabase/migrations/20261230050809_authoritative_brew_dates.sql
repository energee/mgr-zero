-- Brew turns use the brewery's day; accepted requests still replay first.
CREATE OR REPLACE FUNCTION public.record_brew_day(p_brewery uuid, p_batch uuid, p_vessel uuid, p_initial_bbl numeric, p_brewed_on date, p_request_id uuid, p_actuals jsonb DEFAULT NULL::jsonb, p_process jsonb DEFAULT '{}'::jsonb, p_confirm_empty boolean DEFAULT false, p_ingredients_pending boolean DEFAULT false, p_starting_gravity_plato numeric DEFAULT NULL)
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

  if p_brewed_on > private.brewery_today(p_brewery) then
    raise exception 'a brew cannot be dated in the future';
  end if;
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

-- The same history guard covers packaging draws and knockout reductions.
create or replace function private.assert_packaging_volume_history(p_brewery uuid, p_occupancy uuid, p_on date)
returns void language plpgsql set search_path = '' as $$
declare v_tz text; v_today date; v_negative_on date;
begin
  select timezone, (now() at time zone timezone)::date into v_tz, v_today
    from public.breweries where id = p_brewery;
  with days as (
    select p_on as d
    union select v_today
    union select brewed_on from public.brew_records where occupancy_id = p_occupancy
    union select (at at time zone v_tz)::date from public.transfers where to_occupancy_id = p_occupancy
    union select (at at time zone v_tz)::date from public.transfers where from_occupancy_id = p_occupancy
    union select (at at time zone v_tz)::date from public.volume_adjustments where occupancy_id = p_occupancy and affects_occupancy
    union select l.packaged_on from public.packaging_runs pr
      join public.lots l on l.packaging_run_id = pr.id and l.brewery_id = pr.brewery_id
      where pr.occupancy_id = p_occupancy and pr.closed_at is not null
  )
  select min(d) into v_negative_on from days
    where d between p_on and v_today
      and private.occupancy_volume_at(p_brewery, p_occupancy, d,
        least((d + 1)::timestamp at time zone v_tz, now())) < 0;
  if v_negative_on is not null then
    raise exception 'this change would leave negative tank volume on %; check the brew volume, dated tank entries and packaging draws', v_negative_on;
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.correct_brew_record(p_brewery uuid, p_record uuid, p_reason text, p_initial_bbl numeric, p_actuals jsonb, p_process jsonb, p_confirm_empty boolean, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare old_record public.brew_records; new_record public.brew_records; vessel public.vessels;
  batch public.batches; occupancy public.vessel_occupancies; replay jsonb; adjustment uuid;
  delta numeric; current_bbl numeric; v_tz text; v_at timestamptz;
begin
  perform private.assert_staff(p_brewery,array['admin','brewer']::public.staff_role[]);
  replay := private.claim_command_request(p_brewery,'correct_brew_record',p_request_id,
    jsonb_build_object('record',p_record,'reason',p_reason,'initial_bbl',p_initial_bbl,'actuals',p_actuals,'process',p_process,'confirm_empty',p_confirm_empty));
  if replay is not null then return replay; end if;
  if p_reason is null or length(trim(p_reason))=0 then raise exception 'correction reason required'; end if;
  if p_initial_bbl is null or p_initial_bbl<=0 or p_initial_bbl<>round(p_initial_bbl,3) or p_initial_bbl::text in ('NaN','Infinity','-Infinity') then raise exception 'knockout barrels must be positive with at most three decimals'; end if;
  perform private.assert_brew_process(p_process);
  perform private.lock_cellar_workflow(p_brewery);
  select * into old_record from public.brew_records where id=p_record and brewery_id=p_brewery;
  if old_record.id is null then raise exception 'brew record not found'; end if;
  select v.* into vessel from public.vessels v join public.vessel_occupancies o on o.vessel_id=v.id where o.id=old_record.occupancy_id for update of v;
  select * into batch from public.batches where id=old_record.batch_id for update;
  select * into occupancy from public.vessel_occupancies where id=old_record.occupancy_id for update;
  if exists(select 1 from public.brew_records where corrects_id=p_record) then raise exception 'brew record already corrected; reload the current revision'; end if;
  delta := p_initial_bbl-old_record.initial_bbl;
  -- Ingredient and process corrections do not rewrite downstream beer facts.
  -- A volume change still needs beer in this occupancy and unfiled books.
  if delta<>0 then
    if batch.closed_at is not null or batch.cancelled_at is not null or occupancy.ended_at is not null then
      raise exception 'a volume correction requires an open batch and occupancy; keep the recorded knockout to correct ingredients or process';
    end if;
    if exists(select 1 from public.report_filings where brewery_id=p_brewery and filed_at is not null and period_end>=old_record.brewed_on) then
      raise exception 'a filed report already depends on this brew volume';
    end if;
    select bbl into current_bbl from public.occupancy_volumes where occupancy_id=occupancy.id;
    if current_bbl+delta<=0 then raise exception 'corrected occupancy must retain positive volume'; end if;
    perform private.assert_vessel_fits(vessel,current_bbl+delta);
  end if;
  -- Both old and replacement identities precede the material ledger lock.
  perform 1 from public.materials where id in (
    select m.material_id from public.batch_additions a join public.material_movements m on m.id=a.movement_id where a.brew_record_id=p_record
    union select (e->>'material_id')::uuid from jsonb_array_elements(p_actuals) e
  ) order by id for key share;
  perform 1 from public.material_lots where id in (
    select m.lot_id from public.batch_additions a join public.material_movements m on m.id=a.movement_id where a.brew_record_id=p_record
    union select (e->>'lot_id')::uuid from jsonb_array_elements(p_actuals) e
  ) order by id for key share;
  perform private.lock_ledger(p_brewery, 'material_movements');
  insert into public.material_movements(brewery_id,material_id,location_id,bin_id,lot_id,qty,type,unit_cost_cents,compensates_id,note,created_by)
    select m.brewery_id,m.material_id,m.location_id,m.bin_id,m.lot_id,-m.qty,'adjustment',m.unit_cost_cents,m.id,p_reason,auth.uid()
    from public.batch_additions a join public.material_movements m on m.id=a.movement_id where a.brew_record_id=p_record;
  if delta<>0 then
    select timezone into v_tz from public.breweries where id=p_brewery;
    v_at := greatest(occupancy.started_at,
      least(now(), (old_record.brewed_on + 1)::timestamp at time zone v_tz - interval '1 microsecond'));
    insert into public.volume_adjustments(brewery_id,occupancy_id,bbl,reason,note,created_by,at)
      values(p_brewery,occupancy.id,delta,'measurement',p_reason,auth.uid(),v_at) returning id into adjustment;
  end if;
  insert into public.brew_records(brewery_id,batch_id,occupancy_id,recipe_version_id,brewed_on,initial_bbl,plan_snapshot,process,corrects_id,correction_reason,volume_adjustment_id,turn,created_by)
    values(p_brewery,batch.id,occupancy.id,old_record.recipe_version_id,old_record.brewed_on,p_initial_bbl,old_record.plan_snapshot,p_process,p_record,p_reason,adjustment,old_record.turn,auth.uid()) returning * into new_record;
  if delta<0 then
    perform private.assert_packaging_volume_history(p_brewery,occupancy.id,old_record.brewed_on);
  end if;
  perform private.append_brew_actuals(new_record.id,p_actuals,p_confirm_empty);
  return private.complete_command_request(p_request_id,jsonb_build_object('record',to_jsonb(new_record)));
end $function$;

-- Keep filed snapshots and their dependent dates untouched. Preview the repair
-- count before updating; created_at and created_by retain the original audit.
do $repair$
declare v_count bigint;
begin
  select count(*) into v_count
  from public.volume_adjustments a
  join public.brew_records r on r.volume_adjustment_id=a.id and r.brewery_id=a.brewery_id
  join public.vessel_occupancies o on o.id=r.occupancy_id and o.brewery_id=r.brewery_id
  join public.breweries b on b.id=r.brewery_id
  where not exists(select 1 from public.report_filings f
    where f.brewery_id=r.brewery_id and f.filed_at is not null and f.period_end>=r.brewed_on)
    and a.at is distinct from greatest(o.started_at,
      least(now(), (r.brewed_on + 1)::timestamp at time zone b.timezone - interval '1 microsecond'));
  raise notice 'Redating % unfiled brew volume corrections to their brew day', v_count;

  update public.volume_adjustments a
  set at=greatest(o.started_at,
    least(now(), (r.brewed_on + 1)::timestamp at time zone b.timezone - interval '1 microsecond'))
  from public.brew_records r
  join public.vessel_occupancies o on o.id=r.occupancy_id and o.brewery_id=r.brewery_id
  join public.breweries b on b.id=r.brewery_id
  where r.volume_adjustment_id=a.id and r.brewery_id=a.brewery_id
    and not exists(select 1 from public.report_filings f
      where f.brewery_id=r.brewery_id and f.filed_at is not null and f.period_end>=r.brewed_on)
    and a.at is distinct from greatest(o.started_at,
      least(now(), (r.brewed_on + 1)::timestamp at time zone b.timezone - interval '1 microsecond'));
end $repair$;

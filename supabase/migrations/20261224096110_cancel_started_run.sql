-- A run started by mistake can be cancelled while nothing is recorded on it.
-- Closing it at zero was the only exit, and that leaves an empty lot in the lot
-- list, search and ingredient recall. started_at stays on the cancelled run.
-- Rescheduling a started run stays refused.
--
-- The check constraint had kept a cancelled run from being a started one. Three
-- functions read "started and not closed" as a run still drawing from its tank,
-- so they now leave cancelled runs out. Every other reader already did.

alter table public.packaging_runs drop constraint cancelled_run_is_unstarted;
alter table public.packaging_runs add constraint cancelled_run_is_unrecorded check
  (cancelled_at is null or (closed_at is null and bbl_drawn is null));

-- Locks an open run that has nothing recorded on it, started or not. A stock
-- movement always has a lot or an output's movement_id, and a material movement
-- always has a consumption row, so those rows stand for the movements.
create function private.lock_unrecorded_packaging_run(p_brewery uuid, p_run uuid) returns public.packaging_runs
language plpgsql security definer set search_path = '' as $$
declare v_row public.packaging_runs;
begin
  perform private.lock_cellar_workflow(p_brewery);
  perform private.assert_packaging_not_pending(p_brewery, p_run);
  select * into v_row from public.packaging_runs where brewery_id = p_brewery and id = p_run for update;
  if v_row.id is null then raise exception 'packaging run not found'; end if;
  if v_row.cancelled_at is not null then raise exception 'packaging run is cancelled'; end if;
  if v_row.closed_at is not null or v_row.bbl_drawn is not null
    or exists (select 1 from public.packaging_run_outputs where brewery_id = p_brewery and run_id = p_run and (qty_actual is not null or movement_id is not null))
    or exists (select 1 from public.packaging_run_consumptions where brewery_id = p_brewery and run_id = p_run)
    or exists (select 1 from public.packaging_material_records where brewery_id = p_brewery and run_id = p_run)
    or exists (select 1 from public.volume_adjustments where brewery_id = p_brewery and packaging_run_id = p_run)
    or exists (select 1 from public.lots where brewery_id = p_brewery and packaging_run_id = p_run)
    then raise exception 'physical work is already recorded; this plan cannot be cancelled or rescheduled'; end if;
  return v_row;
end $$;
revoke all on function private.lock_unrecorded_packaging_run(uuid, uuid) from public, anon, authenticated, service_role;

-- Copied from: 20260928040000_unstarted_plans.sql, with the pending check of
-- 20261223044141. Its checks moved to the function above; only the start is left.
create or replace function private.lock_unstarted_packaging_run(p_brewery uuid, p_run uuid) returns public.packaging_runs
language plpgsql security definer set search_path = '' as $$
declare v_row public.packaging_runs;
begin
  v_row := private.lock_unrecorded_packaging_run(p_brewery, p_run);
  if v_row.started_at is not null then
    raise exception 'physical work is already recorded; this plan cannot be cancelled or rescheduled';
  end if;
  return v_row;
end $$;

-- Copied from: 20260928220000_unstarted_plans_efficiency.sql. Only the lock changed.
CREATE OR REPLACE FUNCTION public.cancel_packaging_run(p_brewery uuid, p_run uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_replay jsonb; v_row public.packaging_runs;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'cancel_packaging_run', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'run', p_run));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_unrecorded_packaging_run(p_brewery, p_run);
  update public.packaging_runs set cancelled_at = now() where brewery_id = p_brewery and id = p_run returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $function$
;

-- Copied from: 20261215023000_complete_batch_on_day.sql, as patched by
-- 20261215052303_volume_precision.sql. Changed: the started-run check, its comment and its message.
CREATE OR REPLACE FUNCTION private.cellar_transfer(p_brewery uuid, p_actor uuid, p_from_occupancy uuid, p_to_vessel uuid, p_volume_bbl numeric, p_loss_bbl numeric, p_to_batch uuid, p_on date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_vessel public.vessels;
  v_from public.vessel_occupancies; v_to public.vessel_occupancies; v_row public.transfers;
  v_batch public.batches; v_tz text; v_today date; v_on date;
  v_available numeric; v_now timestamptz := now();
  -- When the beer moved: now, or the last instant of the backdated day.
  v_at timestamptz := v_now;
  -- numeric(10,3) rounding means "empty" is never exactly zero after a split.
  c_epsilon constant numeric := 0.0005;
begin
  perform private.lock_cellar_workflow(p_brewery);

  select timezone into v_tz from public.breweries where id = p_brewery;
  v_today := (v_now at time zone v_tz)::date;
  v_on := coalesce(p_on, v_today);
  if v_on > v_today then raise exception 'a transfer cannot be dated in the future'; end if;

  select * into v_vessel from public.vessels where id = p_to_vessel and brewery_id = p_brewery for update;
  if v_vessel.id is null then raise exception 'vessel not found'; end if;
  select * into v_from from public.vessel_occupancies
    where id = p_from_occupancy and brewery_id = p_brewery for update;
  if v_from.id is null then raise exception 'occupancy not found'; end if;
  if v_from.ended_at is not null then raise exception 'occupancy is closed'; end if;
  if v_from.vessel_id = p_to_vessel then raise exception 'a vessel cannot be transferred into itself'; end if;

  select bbl into v_available from public.occupancy_volumes where occupancy_id = v_from.id;
  if p_volume_bbl + coalesce(p_loss_bbl, 0) > v_available + c_epsilon then
    raise exception 'only % bbl in that vessel; asked for %', v_available, p_volume_bbl + coalesce(p_loss_bbl, 0);
  end if;
  -- Movement and loss round independently to three decimals. Their raw sum
  -- can fit while their stored sum overdraws the source by a whole tick.
  if round(p_volume_bbl, 3) + round(coalesce(p_loss_bbl, 0), 3) > v_available then
    raise exception 'only % bbl in that vessel; asked for % after rounding',
      v_available, round(p_volume_bbl, 3) + round(coalesce(p_loss_bbl, 0), 3);
  end if;

  select * into v_to from public.vessel_occupancies
    where vessel_id = p_to_vessel and brewery_id = p_brewery and ended_at is null for update;

  if p_to_batch is not null then
    if v_to.id is not null then raise exception 'another batch can only start in an empty vessel'; end if;
    select * into v_batch from public.batches where id = p_to_batch and brewery_id = p_brewery for update;
    if v_batch.id is null then raise exception 'batch not found'; end if;
    if v_batch.id = v_from.batch_id or v_batch.brewed_on is not null
      or v_batch.closed_at is not null or v_batch.cancelled_at is not null then
      raise exception 'only an unstarted planned batch can start from a transfer';
    end if;
  end if;

  if v_on < v_today then
    -- The removal reports date a cellar loss by when it was recorded (#821 D1), so a loss dated
    -- on an earlier day would count in two periods.
    if round(coalesce(p_loss_bbl, 0), 3) > 0 then
      raise exception 'a transfer dated before today cannot carry a loss; record the loss on its own';
    end if;
    -- The transfer is dated on v_on, so a report filed through that day or later would no longer match.
    if exists (select 1 from public.report_filings
      where brewery_id = p_brewery and filed_at is not null and period_end >= v_on) then
      raise exception 'a report is filed for a period ending on or after %', v_on;
    end if;
    -- The last instant of that day, so anything recorded during the day came before the transfer.
    v_at := (v_on + 1)::timestamp at time zone v_tz - interval '1 microsecond';
    if v_from.started_at > v_at or v_to.started_at > v_at then
      raise exception 'the source or destination tank did not hold this beer on %', v_on;
    end if;
    -- An empty destination was empty then too. This reports it instead of the range constraint.
    if v_to.id is null and exists (select 1 from public.vessel_occupancies
      where vessel_id = p_to_vessel and brewery_id = p_brewery and ended_at > v_at) then
      raise exception 'vessel % is occupied on %; empty it first', v_vessel.name, v_on;
    end if;
    -- The volume check above reads what the source holds now, and lot trace keeps only the ingredients
    -- added before the transfer that carried the beer on (private.lot_ingredients). Anything added to
    -- the source after v_at would make either wrong.
    if exists (select 1 from public.transfers where to_occupancy_id = v_from.id and at > v_at)
      or exists (select 1 from public.volume_adjustments
        where occupancy_id = v_from.id and affects_occupancy and bbl > 0 and at > v_at)
      or exists (select 1 from public.brew_records where occupancy_id = v_from.id and brewed_on > v_on)
      or exists (select 1 from public.batch_additions where batch_id = v_from.batch_id
        and (occupancy_id is null or occupancy_id = v_from.id) and at > v_at) then
      raise exception 'beer or ingredients were added to that tank after %; date the transfer after it', v_on;
    end if;
    -- A lot traces every transfer into its tank made before its run closed (private.lot_lineage),
    -- so an earlier-dated blend would join a lot already packaged.
    if exists (select 1 from public.packaging_runs where occupancy_id = v_to.id and closed_at > v_at) then
      raise exception 'that tank was packaged after %; date the blend after it', v_on;
    end if;
  end if;

  -- #488: what the target already holds (nothing when empty) plus this volume
  -- must fit it. Checked before an empty target's occupancy is opened.
  perform private.assert_vessel_fits(v_vessel, p_volume_bbl + coalesce(
    (select bbl from public.occupancy_volumes where occupancy_id = v_to.id), 0));
  if v_to.id is null then
    insert into public.vessel_occupancies (brewery_id, vessel_id, batch_id, started_at, initial_bbl)
    values (p_brewery, p_to_vessel, coalesce(p_to_batch, v_from.batch_id), v_at, 0) returning * into v_to;
  end if;
  if p_to_batch is not null then
    -- The planned batch starts here: it has no brew record, its volume is this transfer in.
    update public.batches set brewed_on = v_on where id = p_to_batch;
  end if;

  insert into public.transfers (brewery_id, from_occupancy_id, to_occupancy_id, bbl, at, created_by)
  values (p_brewery, v_from.id, v_to.id, p_volume_bbl, v_at, p_actor) returning * into v_row;
  -- The loss is a generic cellar loss on the source, the one ledger the report
  -- and batch completion read, and reattributable from the loss review (#485).
  -- round(3): the precision transfers.loss_bbl stored.
  if round(coalesce(p_loss_bbl, 0), 3) > 0 then
    insert into public.volume_adjustments (brewery_id, occupancy_id, bbl, reason, removal_class, at, note, created_by)
    values (p_brewery, v_from.id, -round(p_loss_bbl, 3), 'loss', 'loss', v_at, 'cellar transfer loss', p_actor);
  end if;

  -- Re-read the view: it now includes the row just written.
  select bbl into v_available from public.occupancy_volumes where occupancy_id = v_from.id;
  if v_available <= c_epsilon then
    -- #466: ending the occupancy under a started, unclosed packaging run
    -- strands it -- close_packaging_run refuses an emptied tank. A cancelled run
    -- no longer draws from it. Refuse the emptying transfer instead (the raise
    -- rolls back the transfer row written above); a partial transfer is fine.
    if exists (
      select 1 from public.packaging_runs r
      where r.brewery_id = p_brewery and r.occupancy_id = v_from.id
        and r.started_at is not null and r.closed_at is null and r.cancelled_at is null
    ) then
      raise exception 'a started packaging run still draws from this tank; close or cancel the run before transferring the heel out';
    end if;
    -- A backdated transfer ends the source on its day, so the tank's two stays do not overlap.
    -- Anything recorded on the source after then would sit outside its stay.
    if v_at < v_now and (
      exists (select 1 from public.fermentation_readings where occupancy_id = v_from.id and at > v_at)
      or exists (select 1 from public.transfers where from_occupancy_id = v_from.id and at > v_at)
      or exists (select 1 from public.volume_adjustments where occupancy_id = v_from.id and at > v_at)
      -- A closed run counts by the day its lot was packaged: a run entered late is started and closed
      -- after the day the beer moved. A started, unclosed run was refused above.
      or exists (select 1 from public.packaging_runs r join public.lots l on l.packaging_run_id = r.id
        where r.occupancy_id = v_from.id and l.packaged_on > v_on)
    ) then
      raise exception 'that tank has entries after %; it cannot be emptied on that day', v_on;
    end if;
    -- greatest(): a brew day may be dated ahead of today, so the occupancy can
    -- start in the future. tstzrange would reject an ended_at below its start;
    -- an empty range there simply frees the vessel.
    update public.vessel_occupancies set ended_at = greatest(v_from.started_at, v_at)
    where id = v_from.id returning * into v_from;
  end if;

  return jsonb_build_object('transfer', to_jsonb(v_row), 'from_occupancy', to_jsonb(v_from), 'to_occupancy', to_jsonb(v_to));
end $function$
;

-- Copied from: 20261223002755_record_cellar_loss.sql. Changed: the started-run check and its message.
CREATE OR REPLACE FUNCTION public.record_cellar_loss(p_brewery uuid, p_occupancy uuid, p_confirm_in_tank_bbl numeric, p_request_id uuid, p_on date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid; v_replay jsonb; v_occ public.vessel_occupancies;
  v_available numeric; v_adjustment uuid;
  v_tz text; v_today date; v_at timestamptz := now();
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'record_cellar_loss', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'occupancy', p_occupancy,
      'confirm_in_tank_bbl', p_confirm_in_tank_bbl)
      || jsonb_strip_nulls(jsonb_build_object('on', p_on)));
  if v_replay is not null then return v_replay; end if;

  if p_confirm_in_tank_bbl is null
    or p_confirm_in_tank_bbl in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
    or p_confirm_in_tank_bbl <= 0 then
    raise exception 'acknowledged volume must be positive and finite';
  end if;

  -- Transfers, packaging draws, physical adjustments and filings use this same
  -- workflow gate. No stock balance is read or inventory movement written here.
  perform private.lock_cellar_workflow(p_brewery);
  select * into v_occ from public.vessel_occupancies
    where id = p_occupancy and brewery_id = p_brewery for update;
  if v_occ.id is null then raise exception 'occupancy not found'; end if;
  if v_occ.ended_at is not null then raise exception 'occupancy is closed'; end if;
  if not exists (select 1 from public.transfers
    where brewery_id = p_brewery and from_occupancy_id = p_occupancy) then
    raise exception 'this tank has no outbound cellar transfer; complete the batch to record its loss';
  end if;

  select bbl into v_available from public.occupancy_volumes where occupancy_id = p_occupancy;
  if v_available <= 0 then raise exception 'this occupancy has no positive tank volume to record as loss'; end if;
  -- Unlike an emptying transfer, a write-off must match exactly, not within
  -- the three-decimal transfer tolerance. Never round away acknowledged beer.
  if p_confirm_in_tank_bbl is distinct from v_available then
    raise exception 'Tank now holds % bbl, not the % bbl acknowledged. Review the tank and confirm again.',
      trim_scale(v_available), trim_scale(p_confirm_in_tank_bbl);
  end if;
  if exists (select 1 from public.packaging_runs
    where brewery_id = p_brewery and occupancy_id = p_occupancy
      and started_at is not null and closed_at is null and cancelled_at is null) then
    raise exception 'a started packaging run still draws from this tank; close or cancel the run before recording the remaining beer as loss';
  end if;

  select timezone into v_tz from public.breweries where id = p_brewery;
  v_today := (v_at at time zone v_tz)::date;
  if p_on > v_today then raise exception 'a loss cannot be dated in the future'; end if;
  if p_on < v_today then
    -- Same effective instant and filing guard as dated batch completion.
    if exists (select 1 from public.report_filings
      where brewery_id = p_brewery and filed_at is not null and period_end >= p_on) then
      raise exception 'a report is filed for a period ending on or after %', p_on;
    end if;
    v_at := (p_on + 1)::timestamp at time zone v_tz - interval '1 microsecond';
  end if;
  if v_occ.started_at > v_at then
    raise exception 'that tank did not hold this beer on %', coalesce(p_on, v_today);
  end if;

  if p_on < v_today and (
    exists (select 1 from public.fermentation_readings where occupancy_id = p_occupancy and at > v_at)
    or exists (select 1 from public.transfers
      where (from_occupancy_id = p_occupancy or to_occupancy_id = p_occupancy) and at > v_at)
    -- Later reclassification legs change a loss's class, not this tank's volume.
    or exists (select 1 from public.volume_adjustments
      where occupancy_id = p_occupancy and at > v_at and reclassification_id is null)
    or exists (select 1 from public.brew_records where occupancy_id = p_occupancy and brewed_on > p_on)
    -- A run entered late counts by the day its lot was packaged, not its close time.
    or exists (select 1 from public.packaging_runs r join public.lots l on l.packaging_run_id = r.id
      where r.occupancy_id = p_occupancy and l.packaged_on > p_on)
    or exists (select 1 from public.batch_additions
      where batch_id = v_occ.batch_id and (occupancy_id = p_occupancy or occupancy_id is null) and at > v_at)
  ) then
    raise exception 'that tank has entries after %; date the loss after them', p_on;
  end if;

  insert into public.volume_adjustments
    (brewery_id, occupancy_id, bbl, reason, removal_class, affects_occupancy, at, occurred_on, note, created_by)
  values (p_brewery, p_occupancy, -v_available, 'loss', 'loss', true, v_at,
    case when p_on < v_today then p_on end, 'remaining beer after cellar transfer', v_actor)
  returning id into v_adjustment;
  update public.vessel_occupancies set ended_at = v_at where id = p_occupancy;

  return private.complete_command_request(p_request_id, jsonb_build_object(
    'occupancyId', p_occupancy, 'batchId', v_occ.batch_id,
    'adjustmentId', v_adjustment, 'lostBbl', v_available, 'endedAt', v_at));
end $function$
;

-- Copied from: 20261223071802_pending_brew_ingredients.sql. Changed: the started-packaging check.
CREATE OR REPLACE FUNCTION public.record_brew_day(p_brewery uuid, p_batch uuid, p_vessel uuid, p_initial_bbl numeric, p_brewed_on date, p_request_id uuid, p_actuals jsonb DEFAULT NULL::jsonb, p_process jsonb DEFAULT '{}'::jsonb, p_confirm_empty boolean DEFAULT false, p_ingredients_pending boolean DEFAULT false)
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
  end if;
  insert into public.brew_records(brewery_id,batch_id,occupancy_id,recipe_version_id,brewed_on,initial_bbl,plan_snapshot,process,turn,created_by,ingredients_pending)
    values(p_brewery,p_batch,v_occ.id,v_batch.recipe_version_id,p_brewed_on,p_initial_bbl,private.brew_plan_snapshot(p_batch),p_process,v_turn,auth.uid(),p_ingredients_pending)
    returning * into v_record;
  if not p_ingredients_pending then
    perform private.append_brew_actuals(v_record.id,p_actuals,p_confirm_empty);
  end if;
  return private.complete_command_request(p_request_id,
    jsonb_build_object('batch',to_jsonb(v_batch),'occupancy',to_jsonb(v_occ),'record',to_jsonb(v_record)));
end $function$
;

-- #1970: a cellar transfer can be dated on the day the beer moved, and
-- split_batch plans the receiving batch and transfers into it in one step
-- (docs/plans/cellar-split-backdate.md).
--
-- The transfer body moves from public.record_cellar_transfer (latest
-- definition: 20261116120000_batch_split.sql) into private.cellar_transfer,
-- unchanged except for p_on and the actor passed in. Two public RPCs call it:
--   * record_cellar_transfer gains p_on. Without it nothing changes, and the
--     request identity is the same as before, so earlier requests still replay.
--   * split_batch inserts the batch (as schedule_batch does) and passes it as
--     the batch the transfer starts.

drop function public.record_cellar_transfer(uuid, uuid, uuid, numeric, numeric, uuid, uuid);

-- p_on is the brewery-local day the beer moved; null means now.
create function private.cellar_transfer(
  p_brewery uuid, p_actor uuid, p_from_occupancy uuid, p_to_vessel uuid, p_volume_bbl numeric, p_loss_bbl numeric,
  p_to_batch uuid, p_on date
) returns jsonb language plpgsql security definer set search_path = '' as $$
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
    -- strands it -- close_packaging_run refuses an emptied tank and a started
    -- run cannot be cancelled. Refuse the emptying transfer instead (the raise
    -- rolls back the transfer row written above); a partial transfer is fine.
    if exists (
      select 1 from public.packaging_runs r
      where r.brewery_id = p_brewery and r.occupancy_id = v_from.id
        and r.started_at is not null and r.closed_at is null
    ) then
      raise exception 'a started packaging run still draws from this tank; close the run before transferring the heel out';
    end if;
    -- A backdated transfer ends the source on its day, so the tank's two stays do not overlap.
    -- Anything recorded on the source after then would sit outside its stay.
    if v_at < v_now and (
      exists (select 1 from public.fermentation_readings where occupancy_id = v_from.id and at > v_at)
      or exists (select 1 from public.transfers where from_occupancy_id = v_from.id and at > v_at)
      or exists (select 1 from public.volume_adjustments where occupancy_id = v_from.id and at > v_at)
      or exists (select 1 from public.packaging_runs where occupancy_id = v_from.id and (started_at > v_at or closed_at > v_at))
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
end $$;
revoke all on function private.cellar_transfer(uuid, uuid, uuid, uuid, numeric, numeric, uuid, date)
  from public, anon, authenticated, service_role;

create function public.record_cellar_transfer(
  p_brewery uuid, p_from_occupancy uuid, p_to_vessel uuid, p_volume_bbl numeric, p_loss_bbl numeric, p_request_id uuid,
  p_to_batch uuid default null, p_on date default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  -- strip_nulls: a request without p_to_batch or p_on keeps the identity it had before they existed.
  v_replay := private.claim_command_request(p_brewery, 'record_cellar_transfer', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'from_occupancy', p_from_occupancy, 'to_vessel', p_to_vessel,
      'volume_bbl', p_volume_bbl, 'loss_bbl', p_loss_bbl)
      || jsonb_strip_nulls(jsonb_build_object('to_batch', p_to_batch, 'on', p_on)));
  if v_replay is not null then return v_replay; end if;
  return private.complete_command_request(p_request_id, private.cellar_transfer(
    p_brewery, v_actor, p_from_occupancy, p_to_vessel, p_volume_bbl, p_loss_bbl, p_to_batch, p_on));
end $$;
revoke all on function public.record_cellar_transfer(uuid, uuid, uuid, numeric, numeric, uuid, uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.record_cellar_transfer(uuid, uuid, uuid, numeric, numeric, uuid, uuid, date) to authenticated;

-- One step for "part of this tank becomes another beer": the batch schedule_batch
-- would have planned (for the day and the barrels of the transfer), started by
-- the transfer. A refused transfer rolls the batch back with it.
create function public.split_batch(
  p_brewery uuid, p_from_occupancy uuid, p_to_vessel uuid, p_volume_bbl numeric, p_loss_bbl numeric,
  p_brand uuid, p_recipe_version uuid, p_on date, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_batch public.batches; v_moved jsonb;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'split_batch', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'from_occupancy', p_from_occupancy, 'to_vessel', p_to_vessel,
      'volume_bbl', p_volume_bbl, 'loss_bbl', p_loss_bbl, 'brand', p_brand, 'recipe_version', p_recipe_version, 'on', p_on));
  if v_replay is not null then return v_replay; end if;
  -- As in schedule_batch: the composite FKs already refuse another tenant's rows; these give a readable error.
  if not exists (select 1 from public.brands where id = p_brand and brewery_id = p_brewery)
    then raise exception 'brand not found'; end if;
  if p_recipe_version is not null and not exists (
    select 1 from public.recipe_versions where id = p_recipe_version and brewery_id = p_brewery)
    then raise exception 'recipe version not found'; end if;

  insert into public.batches (brewery_id, intended_brand_id, recipe_version_id, planned_on, planned_bbl, created_by)
  values (p_brewery, p_brand, p_recipe_version,
    coalesce(p_on, private.brewery_today(p_brewery)), p_volume_bbl, v_actor) returning * into v_batch;
  v_moved := private.cellar_transfer(p_brewery, v_actor, p_from_occupancy, p_to_vessel, p_volume_bbl, p_loss_bbl, v_batch.id, p_on);
  -- Re-read: the transfer stamped brewed_on.
  select * into v_batch from public.batches where id = v_batch.id;
  return private.complete_command_request(p_request_id, v_moved || jsonb_build_object('batch', to_jsonb(v_batch)));
end $$;
revoke all on function public.split_batch(uuid, uuid, uuid, numeric, numeric, uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.split_batch(uuid, uuid, uuid, numeric, numeric, uuid, uuid, date, uuid) to authenticated;

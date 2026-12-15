-- A batch can be completed on the day its tanks were emptied, entered later.
-- complete_batch gains p_on, the brewery-local day. Null or today means now, and
-- a request without it keeps the identity it had before the argument existed.
--
-- An earlier day ends the batch's tanks at the last instant of that day, as a
-- backdated transfer does (20261211200000_split_batch_backdate.sql), so the next
-- brew in the same tank can be dated that day. It is refused in the future,
-- before the batch's open tanks held their beer, inside a filed report's period,
-- and before anything later on the batch's tanks: a reading, a transfer, an
-- adjustment, a brew turn, an addition or a packaged lot.
--
-- Packaging is compared by the lot's packaged-on day, not by when its run was
-- closed. A late completion follows a run that was itself closed late, so the
-- run's closing time is always after the day being entered.
--
-- The write-off is dated and reported on that day too. Until now the removal
-- reports dated every cellar loss by when its row was inserted; #821 D1 left
-- that alone until a command took a day. volume_adjustments.occurred_on is that
-- day, written only here, and private.report_cellar_removals reads it. Without
-- it the tank would leave one report period and its loss land in a later one.
--
-- The body is otherwise the one in 20261104010440_brewery_ledger_locks.sql.
--
-- private.cellar_transfer, at the end of this file, gets the same packaged-on rule.

alter table public.volume_adjustments add column occurred_on date;
comment on column public.volume_adjustments.occurred_on is
  'The brewery-local day a removal happened, when that is not the day it was recorded. Null: the day it was recorded.';

-- Every removal report and the active-months list read cellar removals through this one function.
create or replace function private.report_cellar_removals(p_brewery uuid, p_start date, p_end date)
returns table (id uuid, removal_class text, tax_treatment text, dest_state text, d date, bbl numeric)
language sql stable set search_path = '' as $$
  select a.id, a.removal_class::text, a.tax_treatment::text, a.dest_state,
    coalesce(a.occurred_on, (a.created_at at time zone b.timezone)::date), a.bbl
  from public.breweries b
  join public.volume_adjustments a on a.brewery_id = b.id
    and (a.occurred_on between p_start and p_end
      or a.occurred_on is null
        and a.created_at >= (p_start::timestamp at time zone b.timezone)
        and a.created_at < ((p_end + 1)::timestamp at time zone b.timezone))
  where b.id = p_brewery and a.removal_class is not null
$$;

drop function public.complete_batch(uuid, uuid, uuid, numeric);

-- public.complete_batch(p_brewery uuid, p_batch uuid, p_request_id uuid, p_confirm_in_tank_bbl numeric, p_on date): 1 table lock(s) -> brewery lock on p_brewery
create function public.complete_batch(p_brewery uuid, p_batch uuid, p_request_id uuid,
  p_confirm_in_tank_bbl numeric default null, p_on date default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_actor uuid; v_replay jsonb; v_result jsonb; v_batch public.batches;
  v_close timestamptz; v_anchor uuid; v_adjustment uuid; v_residual numeric; v_threshold numeric;
  v_payload jsonb; v_tanks text; v_in_tank_bbl numeric;
  v_tz text; v_today date;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  -- Retain the pre-upgrade hash for ordinary and recovered unconfirmed requests.
  v_payload := jsonb_build_object('brewery', p_brewery, 'batch', p_batch);
  if p_confirm_in_tank_bbl is not null then
    v_payload := v_payload || jsonb_build_object('confirm_in_tank_bbl', p_confirm_in_tank_bbl);
  end if;
  if p_on is not null then
    v_payload := v_payload || jsonb_build_object('on', p_on);
  end if;
  v_replay := private.claim_command_request(p_brewery, 'complete_batch', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;

  perform private.lock_cellar_workflow(p_brewery);
  perform private.lock_ledger(p_brewery, 'inventory_movements');
  select * into v_batch from public.batches where id = p_batch and brewery_id = p_brewery for update;
  if v_batch.id is null then raise exception 'batch not found'; end if;
  perform o.id from public.vessel_occupancies o
    where o.brewery_id = p_brewery and o.batch_id = p_batch order by o.id for update;
  v_result := private.batch_completion_calculation(p_brewery, p_batch);
  v_residual := (v_result->>'residualBbl')::numeric;
  v_threshold := (v_result->>'thresholdBbl')::numeric;
  v_in_tank_bbl := (v_result->>'inTankBbl')::numeric;
  if (v_result->>'inTankRequiresConfirmation')::boolean
    and p_confirm_in_tank_bbl is distinct from v_in_tank_bbl then
    select string_agg(trim_scale((tank->>'bbl')::numeric)::text || ' bbl in ' || (tank->>'vesselName'), ', ' order by tank->>'vesselName')
    into v_tanks from jsonb_array_elements(v_result->'inTank') tank;
    if p_confirm_in_tank_bbl is null then
      raise exception 'Completing writes off % bbl still in tanks (%). Confirm this loss explicitly.',
        trim_scale(v_in_tank_bbl), v_tanks;
    end if;
    raise exception 'Tanks now hold % bbl (%), not the % bbl acknowledged. Review the batch and confirm again.',
      trim_scale(v_in_tank_bbl), v_tanks, trim_scale(p_confirm_in_tank_bbl);
  end if;

  select o.id into v_anchor from public.vessel_occupancies o
    where o.brewery_id = p_brewery and o.batch_id = p_batch
    order by (o.ended_at is null) desc, o.started_at desc, o.id desc limit 1;
  select greatest(now(), max(o.started_at)) into v_close from public.vessel_occupancies o
    where o.brewery_id = p_brewery and o.batch_id = p_batch;

  select timezone into v_tz from public.breweries where id = p_brewery;
  v_today := (now() at time zone v_tz)::date;
  if p_on > v_today then raise exception 'a completion cannot be dated in the future'; end if;
  if p_on < v_today then
    -- The tanks end on p_on, so a report filed through that day or later would no longer match.
    if exists (select 1 from public.report_filings
      where brewery_id = p_brewery and filed_at is not null and period_end >= p_on) then
      raise exception 'a report is filed for a period ending on or after %', p_on;
    end if;
    -- The last instant of that day, so anything recorded during the day came before the completion.
    v_close := (p_on + 1)::timestamp at time zone v_tz - interval '1 microsecond';
    if exists (select 1 from public.vessel_occupancies o
      where o.brewery_id = p_brewery and o.batch_id = p_batch and o.ended_at is null and o.started_at > v_close) then
      raise exception 'the batch was not in its tank on %', p_on;
    end if;
    if exists (select 1 from public.vessel_occupancies o
      where o.brewery_id = p_brewery and o.batch_id = p_batch and (
        exists (select 1 from public.fermentation_readings f where f.occupancy_id = o.id and f.at > v_close)
        or exists (select 1 from public.transfers t
          where (t.from_occupancy_id = o.id or t.to_occupancy_id = o.id) and t.at > v_close)
        -- A loss reclassified later writes its two legs now; they change its class, not the tank.
        or exists (select 1 from public.volume_adjustments a
          where a.occupancy_id = o.id and a.at > v_close and a.reclassification_id is null)
        or exists (select 1 from public.brew_records b where b.occupancy_id = o.id and b.brewed_on > p_on)
        or exists (select 1 from public.packaging_runs r join public.lots l on l.packaging_run_id = r.id
          where r.occupancy_id = o.id and l.packaged_on > p_on)))
      or exists (select 1 from public.batch_additions d where d.batch_id = p_batch and d.at > v_close) then
      raise exception 'the batch has entries after %; date the completion after them', p_on;
    end if;
  end if;

  if v_residual >= v_threshold then
    insert into public.volume_adjustments
      (brewery_id, occupancy_id, bbl, reason, removal_class, affects_occupancy, at, occurred_on, created_by)
    values (p_brewery, v_anchor, -v_residual, 'loss', 'loss', false, v_close,
      case when p_on < v_today then p_on end, v_actor)
    returning id into v_adjustment;
  end if;
  update public.vessel_occupancies set ended_at = v_close
    where brewery_id = p_brewery and batch_id = p_batch and ended_at is null;
  update public.batches set closed_at = v_close, completion_adjustment_id = v_adjustment
    where id = p_batch;

  v_result := v_result || jsonb_build_object('closedAt', v_close, 'adjustmentId', v_adjustment);
  return private.complete_command_request(p_request_id, v_result);
end $function$;

revoke all on function public.complete_batch(uuid, uuid, uuid, numeric, date)
  from public, anon, authenticated, service_role;
grant execute on function public.complete_batch(uuid, uuid, uuid, numeric, date) to authenticated;

-- The same rule for a backdated transfer that empties its source (#1970): packaging on the source
-- counts by the lot's packaged-on day, so beer packaged on a day and entered later can still be
-- moved out on that day. Otherwise unchanged from 20261211200000_split_batch_backdate.sql;
-- create or replace keeps the revoked grants.
create or replace function private.cellar_transfer(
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
end $$;

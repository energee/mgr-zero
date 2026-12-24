-- A partial transfer may leave beer in its source to record as loss later.
-- Post one physical generic loss, so occupancy, batch balance, loss review and
-- compliance all read the same removal. Only this source stay ends; its batch
-- and other tanks remain open. Reclassification keeps its existing signed pair.
create function public.record_cellar_loss(
  p_brewery uuid, p_occupancy uuid, p_confirm_in_tank_bbl numeric, p_request_id uuid,
  p_on date default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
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
      and started_at is not null and closed_at is null) then
    raise exception 'a started packaging run still draws from this tank; close the run before recording the remaining beer as loss';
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
end $$;

revoke all on function public.record_cellar_loss(uuid, uuid, numeric, uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.record_cellar_loss(uuid, uuid, numeric, uuid, date) to authenticated;

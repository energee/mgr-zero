-- Empty the physical vessel without inventing packaged stock or a cellar loss.
-- The ended stay retains its beer balance until its packaging is reconciled.
alter table public.vessel_occupancies add column packaging_pending_on date;
alter table public.vessel_occupancies add constraint packaging_pending_requires_ended_stay
  check (packaging_pending_on is null or ended_at is not null);
create index vessel_occupancies_pending_packaging_idx
  on public.vessel_occupancies (brewery_id, packaging_pending_on, batch_id)
  where packaging_pending_on is not null;

create function public.release_tank_for_packaging(
  p_brewery uuid, p_occupancy uuid, p_on date, p_confirm_in_tank_bbl numeric, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_replay jsonb; v_occ public.vessel_occupancies;
  v_available numeric; v_tz text; v_today date; v_at timestamptz := now();
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'release_tank_for_packaging', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'occupancy', p_occupancy,
      'on', p_on, 'confirm_in_tank_bbl', p_confirm_in_tank_bbl));
  if v_replay is not null then return v_replay; end if;
  if p_on is null then raise exception 'the day the tank was emptied is required'; end if;
  if p_confirm_in_tank_bbl is null
    or p_confirm_in_tank_bbl in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
    or p_confirm_in_tank_bbl <= 0 then
    raise exception 'acknowledged volume must be positive and finite';
  end if;

  -- The same gate serializes draws, transfers, completion and report filing.
  perform private.lock_cellar_workflow(p_brewery);
  select * into v_occ from public.vessel_occupancies
    where id = p_occupancy and brewery_id = p_brewery for update;
  if v_occ.id is null then raise exception 'occupancy not found'; end if;
  if v_occ.ended_at is not null then raise exception 'occupancy is closed'; end if;
  if exists (select 1 from public.batches where id = v_occ.batch_id and brewery_id = p_brewery
    and (closed_at is not null or cancelled_at is not null)) then
    raise exception 'the batch is completed or cancelled';
  end if;
  select bbl into v_available from public.occupancy_volumes where occupancy_id = p_occupancy;
  if v_available <= 0 then raise exception 'this occupancy has no positive tank volume to release'; end if;
  if p_confirm_in_tank_bbl is distinct from v_available then
    raise exception 'Tank now holds % bbl, not the % bbl acknowledged. Review the tank and confirm again.',
      trim_scale(v_available), trim_scale(p_confirm_in_tank_bbl);
  end if;
  -- One existing plan, started or not, will be reused by atomic reconciliation.
  -- There is no safe choice between two unfinished runs against the same stay.
  perform id from public.packaging_runs where brewery_id = p_brewery
    and occupancy_id = p_occupancy and closed_at is null and cancelled_at is null
    order by id for update;
  if (select count(*) from public.packaging_runs where brewery_id = p_brewery
    and occupancy_id = p_occupancy and closed_at is null and cancelled_at is null) > 1 then
    raise exception 'more than one unfinished packaging run draws from this tank; keep only one before releasing it';
  end if;

  select timezone into v_tz from public.breweries where id = p_brewery;
  v_today := (v_at at time zone v_tz)::date;
  if p_on > v_today then raise exception 'a tank release cannot be dated in the future'; end if;
  if exists (select 1 from public.report_filings
    where brewery_id = p_brewery and filed_at is not null and period_end >= p_on) then
    raise exception 'a report is filed for a period ending on or after %', p_on;
  end if;
  if p_on < v_today then
    v_at := (p_on + 1)::timestamp at time zone v_tz - interval '1 microsecond';
  end if;
  if v_occ.started_at > v_at then
    raise exception 'that tank did not hold this beer on %', p_on;
  end if;
  -- Match record_cellar_loss's prior-day rules: the current exact balance is
  -- valid on that day only if no later physical entry changes its history.
  if p_on < v_today and (
    exists (select 1 from public.fermentation_readings where occupancy_id = p_occupancy and at > v_at)
    or exists (select 1 from public.transfers
      where (from_occupancy_id = p_occupancy or to_occupancy_id = p_occupancy) and at > v_at)
    or exists (select 1 from public.volume_adjustments
      where occupancy_id = p_occupancy and at > v_at and reclassification_id is null)
    or exists (select 1 from public.brew_records where occupancy_id = p_occupancy and brewed_on > p_on)
    or exists (select 1 from public.packaging_runs r join public.lots l on l.packaging_run_id = r.id
      where r.occupancy_id = p_occupancy and l.packaged_on > p_on)
    or exists (select 1 from public.batch_additions
      where batch_id = v_occ.batch_id and (occupancy_id = p_occupancy or occupancy_id is null) and at > v_at)
  ) then
    raise exception 'that tank has entries after %; date the release after them', p_on;
  end if;

  update public.vessel_occupancies set ended_at = v_at, packaging_pending_on = p_on
    where id = p_occupancy;
  return private.complete_command_request(p_request_id, jsonb_build_object(
    'occupancyId', p_occupancy, 'batchId', v_occ.batch_id, 'emptiedOn', p_on, 'bbl', v_available));
end $$;
revoke all on function public.release_tank_for_packaging(uuid, uuid, date, numeric, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.release_tank_for_packaging(uuid, uuid, date, numeric, uuid) to authenticated;

-- Ordinary plan editing cannot detach or rewrite a run reserved for pending
-- reconciliation. The atomic late-packaging command clears pending_on before
-- changing and closing that run, in the same transaction.
create function private.assert_packaging_not_pending(p_brewery uuid, p_run uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.packaging_runs r
    join public.vessel_occupancies o on o.id = r.occupancy_id and o.brewery_id = r.brewery_id
    where r.id = p_run and r.brewery_id = p_brewery and o.packaging_pending_on is not null) then
    raise exception 'packaging reconciliation is pending for this tank; reconcile its packaging instead of changing the linked run';
  end if;
end $$;
revoke all on function private.assert_packaging_not_pending(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Preserve existing command hashes, authority, historic-date behavior and
-- safeguards. Both completion preview and save use one calculation.
do $migration$
declare
  v_target text;
  v_definition text;
  v_old text;
  v_check text;
begin
  foreach v_target in array array[
    'public.update_packaging_run(uuid,uuid,uuid,jsonb,timestamptz,uuid)',
    'private.lock_unstarted_packaging_run(uuid,uuid)',
    'private.batch_completion_calculation(uuid,uuid)',
    'public.correct_packaging_run_outputs(uuid,uuid,uuid,text,numeric,jsonb,uuid,uuid,uuid)',
    'public.file_compliance_report(uuid,text,date,date,text,uuid)'
  ] loop
    v_definition := pg_get_functiondef(v_target::regprocedure);
    v_old := case when v_target = 'private.batch_completion_calculation(uuid,uuid)'
      then 'if v_batch.closed_at is not null then raise exception ''batch is already completed''; end if;'
      else 'perform private.lock_cellar_workflow(p_brewery);' end;
    if array_length(string_to_array(v_definition, v_old), 1) <> 2 then
      raise exception 'pending packaging guard did not match the expected definition: %', v_target;
    end if;
    if v_target in ('public.update_packaging_run(uuid,uuid,uuid,jsonb,timestamptz,uuid)',
      'private.lock_unstarted_packaging_run(uuid,uuid)',
      'public.correct_packaging_run_outputs(uuid,uuid,uuid,text,numeric,jsonb,uuid,uuid,uuid)') then
      v_check := E'\n  perform private.assert_packaging_not_pending(p_brewery, p_run);';
    elsif v_target = 'private.batch_completion_calculation(uuid,uuid)' then
      v_check := $check$
  if exists (select 1 from public.vessel_occupancies
    where brewery_id = p_brewery and batch_id = p_batch and packaging_pending_on is not null) then
    raise exception 'packaging reconciliation is pending for this batch; reconcile its packaging before completing it';
  end if;$check$;
    else
      v_check := $check$
  if exists (select 1 from public.vessel_occupancies
    where brewery_id = p_brewery and packaging_pending_on <= p_end) then
    raise exception 'packaging reconciliation is pending on or before this period end; reconcile its packaging before filing';
  end if;$check$;
    end if;
    execute replace(v_definition, v_old, v_old || v_check);
  end loop;
end $migration$;

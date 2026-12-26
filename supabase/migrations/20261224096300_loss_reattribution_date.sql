-- A reattributed loss counts on the day of the loss, so reviewing losses changes
-- the period being reviewed. Both legs used to count on the day they were saved,
-- and a period can be filed only after it ends, so a reattribution made while
-- filing a quarter always landed in the next one.
--
-- Once a report is filed for a period ending on or after that day, both legs
-- still count today, so a filed report keeps matching the ledger. This is the
-- check private.recover_packaging_loss makes, which refuses instead.
--
-- Reattributions already saved keep the day they were saved.
--
-- Copied from: 20261223044142_late_packaging_loss.sql; only v_on is new.
-- create or replace keeps its grants.
create or replace function public.reattribute_loss(
  p_brewery uuid, p_adjustment uuid, p_bbl numeric, p_classification public.cellar_removal_class,
  p_destination_state text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; v_root public.volume_adjustments; v_row public.volume_adjustment_reclassifications;
  v_tax public.tax_treatment; v_remaining numeric; v_on date;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'reattribute_loss', p_request_id,
    jsonb_build_object('adjustment', p_adjustment, 'bbl', p_bbl, 'classification', p_classification, 'destination_state', p_destination_state));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_cellar_workflow(p_brewery);
  select adjustment.* into v_root from public.volume_adjustments adjustment
    where adjustment.id = p_adjustment and adjustment.brewery_id = p_brewery
      and adjustment.bbl < 0 and adjustment.reason = 'loss' and adjustment.removal_class = 'loss'
      and adjustment.tax_treatment is null and adjustment.dest_state is null
      and adjustment.reclassification_id is null and adjustment.recovered_loss_id is null
    for update of adjustment;
  if v_root.id is null then raise exception 'loss not found'; end if;
  perform 1 from public.volume_adjustment_reclassifications
    where brewery_id = p_brewery and source_adjustment_id = v_root.id order by id for update;
  if p_bbl is null or p_bbl in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
    or p_bbl <= 0 or p_bbl <> round(p_bbl, 8) then
    raise exception 'BBL must be positive, finite, and have at most eight fractional digits';
  end if;
  if p_classification is null or p_classification not in ('sample','taproom','destruction') then
    raise exception 'classification must be sample, taproom, or destruction';
  end if;
  if p_classification = 'sample' then
    if p_destination_state is null or p_destination_state !~ '^[A-Z]{2}$' then
      raise exception 'sample destination state must be two uppercase letters';
    end if;
  elsif p_destination_state is not null then
    raise exception 'destination state is only valid for samples';
  end if;
  if p_classification = 'taproom' then
    select tax_treatment into v_tax from public.sale_channels
      where brewery_id = p_brewery and system_code = 'taproom';
    if v_tax is null then raise exception 'Taproom sale channel is required'; end if;
  end if;
  v_remaining := private.unallocated_packaging_loss(p_brewery, v_root.id);
  if p_bbl > v_remaining then raise exception 'allocation exceeds the remaining loss'; end if;
  -- The loss's own day, so the report that counts the loss also counts its new class.
  -- Null dates both legs today, once a report is filed for a period ending on or after that day.
  select coalesce(v_root.occurred_on, (v_root.created_at at time zone b.timezone)::date)
    into v_on from public.breweries b where b.id = p_brewery;
  if exists (select 1 from public.report_filings
    where brewery_id = p_brewery and filed_at is not null and period_end >= v_on) then
    v_on := null;
  end if;
  insert into public.volume_adjustment_reclassifications(
    brewery_id, source_adjustment_id, bbl, target_class, tax_treatment, dest_state, created_by
  ) values (p_brewery, v_root.id, p_bbl, p_classification, v_tax, p_destination_state, v_actor)
  returning * into v_row;
  insert into public.volume_adjustments(
    brewery_id, occupancy_id, bbl, reason, removal_class, affects_occupancy,
    reclassification_id, reclassification_leg, occurred_on, created_by
  ) values (p_brewery, v_root.occupancy_id, p_bbl, 'loss', 'loss', false, v_row.id, 'reverse', v_on, v_actor);
  insert into public.volume_adjustments(
    brewery_id, occupancy_id, bbl, reason, removal_class, tax_treatment, dest_state, affects_occupancy,
    reclassification_id, reclassification_leg, occurred_on, created_by
  ) values (p_brewery, v_root.occupancy_id, -p_bbl, 'loss', p_classification, v_tax, p_destination_state, false,
    v_row.id, 'replacement', v_on, v_actor);
  return private.complete_command_request(p_request_id, jsonb_build_object(
    'id', v_row.id, 'adjustment_id', v_root.id, 'bbl', v_row.bbl::text,
    'classification', v_row.target_class, 'destination_state', v_row.dest_state,
    'tax_treatment', v_row.tax_treatment, 'created_at', v_row.created_at));
end $$;

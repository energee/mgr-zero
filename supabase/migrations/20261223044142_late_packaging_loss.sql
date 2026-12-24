-- Additional packaging recovers one exact generic loss without rewriting its
-- root, its completion pointer, or any previous package movement.
alter table public.volume_adjustments
  add column packaging_run_id uuid,
  add column recovered_loss_id uuid,
  add constraint volume_adjustments_packaging_run_fk
    foreign key (packaging_run_id, brewery_id) references public.packaging_runs(id, brewery_id),
  add constraint volume_adjustments_recovered_loss_fk
    foreign key (recovered_loss_id, brewery_id) references public.volume_adjustments(id, brewery_id);
create unique index volume_adjustments_recovery_run_idx
  on public.volume_adjustments(packaging_run_id) where packaging_run_id is not null;
create index volume_adjustments_recovered_loss_idx
  on public.volume_adjustments(recovered_loss_id) where recovered_loss_id is not null;

alter table public.volume_adjustments drop constraint volume_adjustment_classification;
alter table public.volume_adjustments add constraint volume_adjustment_classification check (
  (packaging_run_id is null and recovered_loss_id is null and (
    (reclassification_id is null and reclassification_leg is null and removal_class is null
      and reason in ('gain','measurement') and tax_treatment is null and dest_state is null)
    or
    (reclassification_id is null and reclassification_leg is null and bbl < 0 and removal_class is not null and reason in ('loss','dump')
      and (reason <> 'dump' or removal_class = 'destruction')
      and case removal_class
        when 'sample' then tax_treatment is null and dest_state is not null and dest_state ~ '^[A-Z]{2}$'
        when 'taproom' then tax_treatment is not null and dest_state is null
        else tax_treatment is null and dest_state is null
      end)
    or
    (reclassification_id is not null and reclassification_leg = 'reverse' and bbl > 0
      and reason = 'loss' and removal_class is not null and removal_class = 'loss'
      and tax_treatment is null and dest_state is null and not affects_occupancy)
    or
    (reclassification_id is not null and reclassification_leg = 'replacement' and bbl < 0
      and reason = 'loss' and removal_class in ('sample','taproom','destruction') and not affects_occupancy
      and case removal_class
        when 'sample' then tax_treatment is null and dest_state is not null and dest_state ~ '^[A-Z]{2}$'
        when 'taproom' then tax_treatment is not null and dest_state is null
        else tax_treatment is null and dest_state is null
      end)
  ))
  or
  (packaging_run_id is not null and recovered_loss_id is not null
    and reclassification_id is null and reclassification_leg is null
    and bbl > 0 and reason = 'loss' and removal_class is not null and removal_class = 'loss'
    and tax_treatment is null and dest_state is null)
);

-- Reclassification preserves the total loss; recovery reduces it. Both consume
-- the generic portion of this one root, so neither can spend the other's share.
create function private.unallocated_packaging_loss(p_brewery uuid, p_loss uuid)
returns numeric language sql stable set search_path = '' as $$
  select -root.bbl
    - coalesce((select sum(r.bbl) from public.volume_adjustment_reclassifications r
      where r.brewery_id = p_brewery and r.source_adjustment_id = root.id), 0)
    - coalesce((select sum(a.bbl) from public.volume_adjustments a
      where a.brewery_id = p_brewery and a.recovered_loss_id = root.id), 0)
  from public.volume_adjustments root
  where root.brewery_id = p_brewery and root.id = p_loss
    and root.bbl < 0 and root.reason = 'loss' and root.removal_class = 'loss'
    and root.reclassification_id is null and root.recovered_loss_id is null
$$;
revoke all on function private.unallocated_packaging_loss(uuid, uuid) from public, anon, authenticated, service_role;

-- The caller inserts a started run, recovers its source loss here, and closes
-- that run in the same transaction. Deferred integrity requires the final close.
create function private.recover_packaging_loss(p_brewery uuid, p_run uuid, p_loss uuid, p_bbl numeric, p_actor uuid)
returns void language plpgsql set search_path = '' as $$
declare
  v_root public.volume_adjustments; v_run public.packaging_runs;
  v_source public.vessel_occupancies; v_occ public.vessel_occupancies;
  v_completion boolean; v_on date; v_available numeric;
begin
  perform private.lock_cellar_workflow(p_brewery);
  if p_bbl is null or p_bbl in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
    or p_bbl <= 0 or p_bbl <> round(p_bbl, 8) then
    raise exception 'recovered BBL must be positive, finite, and have at most eight fractional digits';
  end if;
  select * into v_root from public.volume_adjustments
    where brewery_id = p_brewery and id = p_loss for update;
  if v_root.id is null or v_root.bbl >= 0 or v_root.reason <> 'loss' or v_root.removal_class is distinct from 'loss'
    or v_root.reclassification_id is not null or v_root.recovered_loss_id is not null then
    raise exception 'generic source loss not found';
  end if;
  select * into v_run from public.packaging_runs where brewery_id = p_brewery and id = p_run for update;
  if v_run.id is null or v_run.started_at is null or v_run.closed_at is not null or v_run.cancelled_at is not null then
    raise exception 'loss recovery requires a started open packaging run';
  end if;
  select * into v_source from public.vessel_occupancies
    where brewery_id = p_brewery and id = v_root.occupancy_id for update;
  select * into v_occ from public.vessel_occupancies
    where brewery_id = p_brewery and id = v_run.occupancy_id for update;
  select exists(select 1 from public.batches
    where brewery_id = p_brewery and id = v_source.batch_id and closed_at is not null
      and completion_adjustment_id = v_root.id) into v_completion;
  if v_source.ended_at is null or v_occ.id is null or v_occ.ended_at is null
    or (v_completion and (v_root.affects_occupancy or v_occ.batch_id <> v_source.batch_id))
    or (not v_completion and (not v_root.affects_occupancy or v_run.occupancy_id <> v_root.occupancy_id
      or v_root.at <> v_source.ended_at)) then
    raise exception 'loss does not belong to this ended packaging source';
  end if;
  v_available := private.unallocated_packaging_loss(p_brewery, p_loss);
  if p_bbl > v_available then raise exception 'additional packaging exceeds the remaining loss'; end if;
  select coalesce(v_root.occurred_on, (v_root.created_at at time zone b.timezone)::date)
    into v_on from public.breweries b where b.id = p_brewery;
  if exists (select 1 from public.report_filings
    where brewery_id = p_brewery and filed_at is not null and period_end >= v_on) then
    raise exception 'a report is filed for a period ending on or after %', v_on;
  end if;
  insert into public.volume_adjustments
    (brewery_id, occupancy_id, bbl, reason, removal_class, affects_occupancy,
      packaging_run_id, recovered_loss_id, at, occurred_on, note, created_by)
  values (p_brewery, v_root.occupancy_id, p_bbl, 'loss', 'loss', not v_completion,
    p_run, p_loss, v_root.at, v_on, 'loss recovered by additional packaging', p_actor);
end $$;
revoke all on function private.recover_packaging_loss(uuid, uuid, uuid, numeric, uuid)
  from public, anon, authenticated, service_role;

-- Extend the existing deferred graph, including OLD links so a privileged
-- repoint cannot leave a recovery attached to the wrong root, batch or run.
create or replace function private.enforce_completion_adjustment_graph() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_adjustment uuid; v_adjustments uuid[] := array[]::uuid[]; v_batch uuid;
  v_reclassification uuid; v_reclassifications uuid[] := array[]::uuid[];
  a public.volume_adjustments; source public.volume_adjustments; reverse_leg public.volume_adjustments; replacement public.volume_adjustments;
  b public.batches; r public.volume_adjustment_reclassifications; n int;
  run public.packaging_runs; source_occ public.vessel_occupancies; run_occ public.vessel_occupancies;
  v_completion boolean; v_on date; v_tz text; v_packaged numeric; v_packaged_on date;
begin
  if tg_table_name = 'volume_adjustments' then
    v_adjustments := array[old.id, new.id, old.recovered_loss_id, new.recovered_loss_id];
    v_reclassifications := array[old.reclassification_id, new.reclassification_id];
  elsif tg_table_name = 'batches' then
    v_adjustments := array[old.completion_adjustment_id, new.completion_adjustment_id];
  elsif tg_table_name = 'vessel_occupancies' then
    select coalesce(array_agg(distinct adjustment.id), array[]::uuid[]) into v_adjustments
      from public.volume_adjustments adjustment
      left join public.packaging_runs packaging on packaging.id = adjustment.packaging_run_id
      where adjustment.occupancy_id in (old.id, new.id) or packaging.occupancy_id in (old.id, new.id);
  elsif tg_table_name = 'volume_adjustment_reclassifications' then
    v_adjustments := array[old.source_adjustment_id, new.source_adjustment_id];
    v_reclassifications := array[old.id, new.id];
  elsif tg_table_name = 'packaging_runs' then
    select coalesce(array_agg(id), array[]::uuid[]) into v_adjustments
      from public.volume_adjustments where packaging_run_id in (old.id, new.id);
  elsif tg_table_name = 'packaging_run_outputs' then
    select coalesce(array_agg(id), array[]::uuid[]) into v_adjustments
      from public.volume_adjustments where packaging_run_id in (old.run_id, new.run_id);
  elsif tg_table_name = 'lots' then
    select coalesce(array_agg(id), array[]::uuid[]) into v_adjustments
      from public.volume_adjustments where packaging_run_id in (old.packaging_run_id, new.packaging_run_id);
  end if;

  -- Root mutations must revalidate all attached recoveries as well.
  select coalesce(array_agg(distinct id), array[]::uuid[]) into v_adjustments from (
    select unnest(v_adjustments) id
    union select id from public.volume_adjustments where recovered_loss_id = any(v_adjustments)
  ) affected;
  foreach v_adjustment in array v_adjustments loop
    if v_adjustment is null then continue; end if;
    select * into a from public.volume_adjustments where id = v_adjustment;
    select count(*) into n from public.batches where completion_adjustment_id = v_adjustment;
    if a.id is null then
      if n <> 0 then raise exception 'invalid batch completion adjustment graph'; end if;
      continue;
    end if;
    if a.recovered_loss_id is not null then
      select * into source from public.volume_adjustments where id = a.recovered_loss_id and brewery_id = a.brewery_id;
      select * into source_occ from public.vessel_occupancies where id = source.occupancy_id and brewery_id = a.brewery_id;
      select * into run from public.packaging_runs where id = a.packaging_run_id and brewery_id = a.brewery_id;
      select * into run_occ from public.vessel_occupancies where id = run.occupancy_id and brewery_id = a.brewery_id;
      select exists(select 1 from public.batches where brewery_id = a.brewery_id
        and id = source_occ.batch_id and closed_at is not null and completion_adjustment_id = source.id) into v_completion;
      select timezone, coalesce(source.occurred_on, (source.created_at at time zone timezone)::date)
        into v_tz, v_on from public.breweries where id = a.brewery_id;
      select l.packaged_on into v_packaged_on from public.lots l where l.brewery_id = a.brewery_id and l.packaging_run_id = run.id;
      select coalesce(sum(m.bbl), 0) into v_packaged from public.packaging_run_outputs output
        join public.inventory_movements m on m.id = output.movement_id and m.brewery_id = output.brewery_id
        where output.brewery_id = a.brewery_id and output.run_id = run.id and m.type = 'production_in' and m.bbl > 0;
      if n <> 0 or source.id is null or source.bbl >= 0 or source.reason <> 'loss' or source.removal_class is distinct from 'loss'
        or source.reclassification_id is not null or source.recovered_loss_id is not null
        or a.occupancy_id <> source.occupancy_id or a.at <> source.at or a.occurred_on is distinct from v_on
        or source_occ.ended_at is null or run_occ.id is null or run_occ.ended_at is null
        or run.id is null or run.started_at is null or run.closed_at is null or run.cancelled_at is not null
        or v_packaged_on is null or v_packaged_on < (run_occ.started_at at time zone v_tz)::date
        or v_packaged_on > (run_occ.ended_at at time zone v_tz)::date
        or v_packaged < a.bbl
        or (v_completion and (source.affects_occupancy or a.affects_occupancy or run_occ.batch_id <> source_occ.batch_id))
        or (not v_completion and (not source.affects_occupancy or not a.affects_occupancy
          or run.occupancy_id <> source.occupancy_id or source.at <> source_occ.ended_at))
        or private.unallocated_packaging_loss(a.brewery_id, source.id) < 0 then
        raise exception 'invalid packaging loss recovery graph';
      end if;
    else
      if a.bbl < 0 and a.reason = 'loss' and a.removal_class = 'loss' and a.reclassification_id is null
        and private.unallocated_packaging_loss(a.brewery_id, a.id) < 0 then
        raise exception 'loss allocations exceed the remaining loss';
      end if;
      if not a.affects_occupancy or n <> 0 or a.reclassification_id is not null then
        if a.reclassification_id is null then
          if n <> 1 then raise exception 'invalid batch completion adjustment graph'; end if;
          select * into b from public.batches where completion_adjustment_id = v_adjustment;
          if b.id is null or b.closed_at is null or b.brewery_id <> a.brewery_id
            or a.bbl >= 0 or a.reason <> 'loss' or a.removal_class <> 'loss'
            or a.tax_treatment is not null or a.dest_state is not null or a.affects_occupancy
            or not exists (select 1 from public.vessel_occupancies o
              where o.id = a.occupancy_id and o.brewery_id = b.brewery_id and o.batch_id = b.id)
          then raise exception 'invalid batch completion adjustment graph'; end if;
        elsif n <> 0 then
          raise exception 'invalid batch completion adjustment graph';
        end if;
      end if;
      select coalesce(array_agg(x.id), array[]::uuid[]) into v_reclassifications
        from (select unnest(v_reclassifications) id union select id from public.volume_adjustment_reclassifications where source_adjustment_id = a.id) x;
    end if;
  end loop;

  foreach v_reclassification in array v_reclassifications loop
    if v_reclassification is null then continue; end if;
    select * into r from public.volume_adjustment_reclassifications where id = v_reclassification;
    select count(*) into n from public.volume_adjustments where reclassification_id = v_reclassification;
    if r.id is null then
      if n <> 0 then raise exception 'invalid loss reclassification graph'; end if;
      continue;
    end if;
    select * into source from public.volume_adjustments where id = r.source_adjustment_id and brewery_id = r.brewery_id;
    select * into reverse_leg from public.volume_adjustments where reclassification_id = r.id and reclassification_leg = 'reverse';
    select * into replacement from public.volume_adjustments where reclassification_id = r.id and reclassification_leg = 'replacement';
    if n <> 2 or source.id is null or reverse_leg.id is null or replacement.id is null
      or source.reclassification_id is not null or source.recovered_loss_id is not null or source.bbl >= 0
      or source.reason <> 'loss' or source.removal_class <> 'loss' or source.tax_treatment is not null or source.dest_state is not null
      or private.unallocated_packaging_loss(r.brewery_id, source.id) < 0
      or reverse_leg.brewery_id <> r.brewery_id or replacement.brewery_id <> r.brewery_id
      or reverse_leg.occupancy_id <> source.occupancy_id or replacement.occupancy_id <> source.occupancy_id
      or reverse_leg.affects_occupancy or replacement.affects_occupancy
      or reverse_leg.bbl <> r.bbl or replacement.bbl <> -r.bbl
      or reverse_leg.reason <> 'loss' or reverse_leg.removal_class is distinct from 'loss'
      or reverse_leg.tax_treatment is not null or reverse_leg.dest_state is not null
      or replacement.reason <> 'loss' or replacement.removal_class <> r.target_class
      or replacement.tax_treatment is distinct from r.tax_treatment or replacement.dest_state is distinct from r.dest_state
    then raise exception 'invalid loss reclassification graph'; end if;
  end loop;

  if tg_table_name = 'batches' then
    foreach v_batch in array array[old.id, new.id] loop
      if v_batch is null then continue; end if;
      select * into b from public.batches where id = v_batch;
      if b.id is not null and b.completion_adjustment_id is not null then
        select * into a from public.volume_adjustments where id = b.completion_adjustment_id;
        if a.id is null or b.closed_at is null or a.brewery_id <> b.brewery_id
          or a.bbl >= 0 or a.reason <> 'loss' or a.removal_class <> 'loss'
          or a.tax_treatment is not null or a.dest_state is not null or a.affects_occupancy or a.recovered_loss_id is not null
          or not exists (select 1 from public.vessel_occupancies o
            where o.id = a.occupancy_id and o.brewery_id = b.brewery_id and o.batch_id = b.id)
        then raise exception 'invalid batch completion adjustment graph'; end if;
      end if;
    end loop;
  end if;
  return null;
end $$;

create constraint trigger packaging_runs_loss_recovery_graph
  after insert or update or delete on public.packaging_runs deferrable initially deferred
  for each row execute function private.enforce_completion_adjustment_graph();
create constraint trigger packaging_run_outputs_loss_recovery_graph
  after insert or update or delete on public.packaging_run_outputs deferrable initially deferred
  for each row execute function private.enforce_completion_adjustment_graph();
create constraint trigger lots_loss_recovery_graph
  after insert or update or delete on public.lots deferrable initially deferred
  for each row execute function private.enforce_completion_adjustment_graph();
-- Changing the stay's ending instant also changes explicit-loss eligibility.
drop trigger vessel_occupancies_completion_graph on public.vessel_occupancies;
create constraint trigger vessel_occupancies_completion_graph
  after update on public.vessel_occupancies deferrable initially deferred
  for each row execute function private.enforce_completion_adjustment_graph();

-- Loss review retains the original root amount as evidence and offers only its
-- unreclassified, unrecovered remainder for a new allocation.
create or replace function public.get_loss_review(p_brewery uuid, p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  perform private.assert_staff_read(p_brewery, array['admin','sales']::public.staff_role[]);
  if p_end < p_start then raise exception 'the period ends before it starts'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'adjustment_id', root.id, 'batch_id', batch.id, 'batch_no', batch.batch_no, 'closed_at', batch.closed_at,
    'kind', case when batch.completion_adjustment_id = root.id then 'completion' else 'transfer' end,
    'original_bbl', (-root.bbl)::text,
    'recovered_bbl', coalesce(recovered.bbl, 0)::text,
    'remaining_bbl', private.unallocated_packaging_loss(p_brewery, root.id)::text,
    'allocations', coalesce(allocated.rows, '[]'::jsonb)
  ) order by posted.d, root.created_at, root.id), '[]'::jsonb) into v_result
  from private.report_cellar_removals(p_brewery, p_start, p_end) posted
  join public.volume_adjustments root on root.id = posted.id and root.brewery_id = p_brewery
  join public.vessel_occupancies occupancy on occupancy.id = root.occupancy_id and occupancy.brewery_id = root.brewery_id
  join public.batches batch on batch.id = occupancy.batch_id and batch.brewery_id = root.brewery_id
  left join lateral (
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'bbl', r.bbl::text, 'classification', r.target_class,
      'destination_state', r.dest_state, 'tax_treatment', r.tax_treatment,
      'created_at', r.created_at, 'created_by', r.created_by
    ) order by r.created_at, r.id) rows
    from public.volume_adjustment_reclassifications r
    where r.brewery_id = root.brewery_id and r.source_adjustment_id = root.id
  ) allocated on true
  left join lateral (
    select sum(a.bbl) bbl from public.volume_adjustments a
    where a.brewery_id = root.brewery_id and a.recovered_loss_id = root.id
  ) recovered on true
  where root.bbl < 0 and root.reason = 'loss' and root.removal_class = 'loss'
    and root.reclassification_id is null and root.recovered_loss_id is null;
  return v_result;
end $$;

create or replace function public.reattribute_loss(
  p_brewery uuid, p_adjustment uuid, p_bbl numeric, p_classification public.cellar_removal_class,
  p_destination_state text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; v_root public.volume_adjustments; v_row public.volume_adjustment_reclassifications;
  v_tax public.tax_treatment; v_remaining numeric;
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
  insert into public.volume_adjustment_reclassifications(
    brewery_id, source_adjustment_id, bbl, target_class, tax_treatment, dest_state, created_by
  ) values (p_brewery, v_root.id, p_bbl, p_classification, v_tax, p_destination_state, v_actor)
  returning * into v_row;
  insert into public.volume_adjustments(
    brewery_id, occupancy_id, bbl, reason, removal_class, affects_occupancy,
    reclassification_id, reclassification_leg, created_by
  ) values (p_brewery, v_root.occupancy_id, p_bbl, 'loss', 'loss', false, v_row.id, 'reverse', v_actor);
  insert into public.volume_adjustments(
    brewery_id, occupancy_id, bbl, reason, removal_class, tax_treatment, dest_state, affects_occupancy,
    reclassification_id, reclassification_leg, created_by
  ) values (p_brewery, v_root.occupancy_id, -p_bbl, 'loss', p_classification, v_tax, p_destination_state, false,
    v_row.id, 'replacement', v_actor);
  return private.complete_command_request(p_request_id, jsonb_build_object(
    'id', v_row.id, 'adjustment_id', v_root.id, 'bbl', v_row.bbl::text,
    'classification', v_row.target_class, 'destination_state', v_row.dest_state,
    'tax_treatment', v_row.tax_treatment, 'created_at', v_row.created_at));
end $$;

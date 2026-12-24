-- Report figures name tanks awaiting packaging counts, the additional-packaging
-- list offers every real loss once, and tank writes skip needless loss checks.

-- An emptied tank's beer has left the tanks but is not yet packaged or lost. Say
-- so in the same reports file_compliance_report refuses, not as balanced figures.
do $migration$
declare
  definition text := pg_get_functiondef('private.generate_compliance_report(uuid,text,date,date)'::regprocedure);
  anchor text := 'into v_in_process, v_warnings from tanks;';
begin
  if array_length(string_to_array(definition,anchor),1) is distinct from 2 then
    raise exception 'unexpected compliance report';
  end if;
  execute replace(definition,anchor,anchor || $pending$

  select v_warnings || coalesce(array_agg(format('%s was emptied on %s with %s bbl awaiting packaging counts. Reconcile its packaging before filing.',
      v.name, o.packaging_pending_on, trim_scale(ov.bbl)) order by o.packaging_pending_on, v.name, o.id), '{}'::text[])
    into v_warnings
    from public.vessel_occupancies o
    join public.vessels v on v.id = o.vessel_id and v.brewery_id = o.brewery_id
    join public.occupancy_volumes ov on ov.occupancy_id = o.id
    where o.brewery_id = p_brewery and o.packaging_pending_on <= p_end;$pending$);
end $migration$;

-- Only reconciliation of a pending tank closes its linked run. A plan left on a
-- tank emptied another way cannot start, so it neither hides the tank's loss nor
-- is touched by recovering it; its brand still names the beer.
create or replace function public.list_late_packaging_sources(p_brewery uuid, p_batch uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
  -- Tank draws are recorded to 0.001 bbl, so a smaller remainder is rounding.
  c_epsilon constant numeric := 0.0005;
begin
  perform private.assert_staff_read(p_brewery,array['admin','brewer']::public.staff_role[]);
  with stays as materialized (
    select o.id, o.batch_id, b.batch_no, b.closed_at, b.completion_adjustment_id,
      o.packaging_pending_on, o.ended_at, v.name vessel_name, ov.bbl,
      (o.started_at at time zone br.timezone)::date started_on,
      (o.ended_at at time zone br.timezone)::date ended_on,
      brand.id brand_id, brand.name brand_name, r.id run_id, r.run_no
    from public.vessel_occupancies o
    join public.breweries br on br.id=o.brewery_id
    join public.batches b on b.id=o.batch_id
    join public.vessels v on v.id=o.vessel_id
    join public.occupancy_volumes ov on ov.occupancy_id=o.id
    left join lateral (select run.id, run.run_no, run.brand_id from public.packaging_runs run
      where run.occupancy_id=o.id and run.closed_at is null and run.cancelled_at is null
      order by run.run_no limit 1) r on true
    left join public.brands brand on brand.id=coalesce(b.intended_brand_id,r.brand_id)
    where o.brewery_id=p_brewery and o.ended_at is not null
      and case when p_batch is null then o.packaging_pending_on is not null else o.batch_id=p_batch end
  ), candidates as (
    select s.*, 'pending' kind, null::uuid loss_id, 0::numeric loss_bbl, s.bbl capacity
      from stays s where s.packaging_pending_on is not null
    union all
    select s.*, 'completion', s.completion_adjustment_id,
      case when s.completion_adjustment_id is null then
        (private.batch_volume_balance(p_brewery,s.batch_id)->>'residualBbl')::numeric
      else private.unallocated_packaging_loss(p_brewery,s.completion_adjustment_id) end,
      s.bbl + private.unfilled_draw(s.id,null)
      from stays s where s.closed_at is not null
    union all
    select s.*, 'transfer', a.id, private.unallocated_packaging_loss(p_brewery,a.id), -a.bbl
      from stays s join public.volume_adjustments a on a.occupancy_id=s.id
      where p_batch is not null and a.affects_occupancy and a.at=s.ended_at
        and a.bbl<0 and a.removal_class='loss' and a.reason='loss' and a.reclassification_id is null
        and s.packaging_pending_on is null
  ), eligible as (
    select *, case when kind='pending' then capacity else least(capacity,loss_bbl) end available
    from candidates
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'occupancyId',id,'batchId',batch_id,'batchNo',batch_no,'brandId',brand_id,'brandName',brand_name,
    'vesselName',vessel_name,'startedOn',started_on,'endedOn',ended_on,'kind',kind,
    'availableBbl',available,'lossId',loss_id,'lossBbl',loss_bbl,
    'runId',case when kind='pending' then run_id end,'runNo',case when kind='pending' then run_no end
  ) order by ended_at,vessel_name,id,kind,loss_id),'[]'::jsonb) into result from eligible
    where available > case when kind='pending' then 0 else c_epsilon end;
  return result;
end $$;

-- The loss graph reads a stay's batch and dates only, so check it when those are
-- written. Two indexed lookups replace an OR across tables, which scanned every loss.
do $migration$
declare
  definition text := pg_get_functiondef('private.enforce_completion_adjustment_graph()'::regprocedure);
  old_lookup text := $old$    select coalesce(array_agg(distinct adjustment.id), array[]::uuid[]) into v_adjustments
      from public.volume_adjustments adjustment
      left join public.packaging_runs packaging on packaging.id = adjustment.packaging_run_id
      where adjustment.occupancy_id in (old.id, new.id) or packaging.occupancy_id in (old.id, new.id);$old$;
begin
  if strpos(definition,old_lookup)=0 then raise exception 'unexpected loss graph'; end if;
  execute replace(definition,old_lookup,$new$    select coalesce(array_agg(affected.id), array[]::uuid[]) into v_adjustments from (
      select adjustment.id from public.volume_adjustments adjustment
        where adjustment.occupancy_id in (old.id, new.id)
      union
      select adjustment.id from public.packaging_runs packaging
        join public.volume_adjustments adjustment on adjustment.packaging_run_id = packaging.id
        where packaging.occupancy_id in (old.id, new.id)
    ) affected;$new$);
end $migration$;
drop trigger vessel_occupancies_completion_graph on public.vessel_occupancies;
create constraint trigger vessel_occupancies_completion_graph
  after update of batch_id, started_at, ended_at on public.vessel_occupancies deferrable initially deferred
  for each row execute function private.enforce_completion_adjustment_graph();

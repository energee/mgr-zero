-- Share the report's occupancy replay with packaging conservation checks.
-- Original turns are already in initial_bbl; corrections remain dated adjustments.
create function private.occupancy_volume_at(p_brewery uuid, p_occupancy uuid, p_as_of date, p_cutoff timestamptz)
returns numeric language sql stable set search_path = '' as $$
  select o.initial_bbl
    - coalesce((select sum(br.initial_bbl) from public.brew_records br
        where br.brewery_id = p_brewery and br.batch_id = o.batch_id
          and br.occupancy_id = o.id and br.corrects_id is null and br.brewed_on > p_as_of), 0)
    + coalesce((select sum(t.bbl) from public.transfers t where t.to_occupancy_id = o.id and t.at < p_cutoff), 0)
    - coalesce((select sum(t.bbl) from public.transfers t where t.from_occupancy_id = o.id and t.at < p_cutoff), 0)
    + coalesce((select sum(a.bbl) from public.volume_adjustments a
        where a.occupancy_id = o.id and a.affects_occupancy and a.at < p_cutoff
          and not exists (select 1 from public.brew_records br
            where br.brewery_id = p_brewery and br.batch_id = o.batch_id
              and br.volume_adjustment_id = a.id and br.brewed_on > p_as_of)), 0)
    - coalesce((select sum(pr.bbl_drawn) from public.packaging_runs pr
        join public.lots l on l.packaging_run_id = pr.id and l.brewery_id = pr.brewery_id
        where pr.occupancy_id = o.id and pr.closed_at is not null and l.packaged_on <= p_as_of), 0)
  from public.vessel_occupancies o where o.id = p_occupancy and o.brewery_id = p_brewery;
$$;
revoke all on function private.occupancy_volume_at(uuid, uuid, date, timestamptz) from public, anon, authenticated, service_role;

-- Call after applying the stored draw, under the existing cellar/occupancy locks.
-- Only ledger-change days need checking: balances are constant between them.
-- Check later days too, so a backdated draw cannot consume beer needed by an
-- existing later draw and then hide the deficit behind a subsequent top-up.
create function private.assert_packaging_volume_history(p_brewery uuid, p_occupancy uuid, p_on date)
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
    raise exception 'packaging would leave negative tank volume on %; check the packaged-on date and barrels drawn', v_negative_on;
  end if;
end $$;
revoke all on function private.assert_packaging_volume_history(uuid, uuid, date) from public, anon, authenticated, service_role;

-- Keep authorization, command replay and lock ordering in their existing owners.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean)'::regprocedure);
  v_old text := $old$and period_start<=p_brewed_on and period_end>=p_brewed_on$old$;
  v_new text := $new$and period_end>=p_brewed_on$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'record_brew_day filing dependency did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

do $migration$
declare
  v_definition text := pg_get_functiondef('public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text)'::regprocedure);
  v_old text := $old$  update public.packaging_runs set closed_at = now(), bbl_drawn = v_drawn
  where id = p_run returning * into v_run;$old$;
  v_new text := $new$  update public.packaging_runs set closed_at = now(), bbl_drawn = v_drawn
  where id = p_run returning * into v_run;
  perform private.assert_packaging_volume_history(p_brewery, v_occupancy.id, p_packaged_on);$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'close_packaging_run stored draw did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

do $migration$
declare
  v_definition text := pg_get_functiondef('public.correct_packaging_run_outputs(uuid,uuid,uuid,text,numeric,jsonb,uuid,uuid,uuid)'::regprocedure);
  v_old text := $old$  update public.packaging_runs set bbl_drawn=drawn where id=p_run returning * into run;$old$;
  -- A draw that shrinks or stays the same only puts beer back, so it cannot cause a
  -- deficit. Negative history written before this check existed must not block it.
  v_new text := $new$  update public.packaging_runs set bbl_drawn=drawn where id=p_run returning * into run;
  if drawn>correction.previous_bbl_drawn then
    perform private.assert_packaging_volume_history(p_brewery, occupancy.id, lot.packaged_on);
  end if;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'correct_packaging_run_outputs stored draw did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

-- Preserve the report's cutoff, active-occupancy selection and all other figures.
-- A negative individual tank must block filing even if another tank masks it.
do $migration$
declare
  v_definition text := pg_get_functiondef('private.generate_compliance_report(uuid,text,date,date)'::regprocedure);
  v_old text := $old$  select coalesce(sum(o.initial_bbl
    - coalesce((select sum(br.initial_bbl) from public.brew_records br
        where br.brewery_id = p_brewery and br.batch_id = o.batch_id
          and br.occupancy_id = o.id and br.corrects_id is null and br.brewed_on > v_as_of), 0)
    + coalesce((select sum(t.bbl) from public.transfers t where t.to_occupancy_id = o.id and t.at < v_cutoff), 0)
    - coalesce((select sum(t.bbl) from public.transfers t where t.from_occupancy_id = o.id and t.at < v_cutoff), 0)
    + coalesce((select sum(a.bbl) from public.volume_adjustments a
        where a.occupancy_id = o.id and a.affects_occupancy and a.at < v_cutoff
          and not exists (select 1 from public.brew_records br
            where br.brewery_id = p_brewery and br.batch_id = o.batch_id
              and br.volume_adjustment_id = a.id and br.brewed_on > v_as_of)), 0)
    - coalesce((select sum(pr.bbl_drawn) from public.packaging_runs pr
        join public.lots l on l.packaging_run_id = pr.id and l.brewery_id = pr.brewery_id
        where pr.occupancy_id = o.id and pr.closed_at is not null and l.packaged_on <= v_as_of), 0)
  ), 0) into v_in_process
  from public.vessel_occupancies o
  where o.brewery_id = p_brewery and o.started_at < v_cutoff
    and (o.ended_at is null or o.ended_at >= v_cutoff);$old$;
  v_new text := $new$  with tanks as materialized (
    select o.id, v.name, private.occupancy_volume_at(p_brewery, o.id, v_as_of, v_cutoff) as bbl
    from public.vessel_occupancies o
    join public.vessels v on v.id = o.vessel_id and v.brewery_id = o.brewery_id
    where o.brewery_id = p_brewery and o.started_at < v_cutoff
      and (o.ended_at is null or o.ended_at >= v_cutoff)
  )
  select coalesce(sum(bbl), 0), v_warnings || coalesce(
    array_agg(name || ' has negative tank volume on ' || v_as_of::text order by name, id)
      filter (where bbl < 0), '{}'::text[])
  into v_in_process, v_warnings from tanks;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'generate_compliance_report occupancy replay did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

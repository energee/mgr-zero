-- Tracing a widely used ingredient lot read the brewery's whole history many
-- times over, and ran past the time limit (#2709). Two reads change here. Both
-- return the same rows as before, and create or replace keeps their grants.

-- 1. Which finished lots one batch's beer reached. This walked the history of
-- every lot the brewery ever packaged, backwards, once per batch. It now walks
-- forwards from the batch's own tanks. The lots are the same:
-- private.lot_lineage follows a transfer only at or before the step after it,
-- and this follows one only at or after the step before it.
-- Replaces the version in 20261014100400.
create or replace function public.trace_batch_lots(p_brewery uuid, p_batch uuid)
returns setof public.lots language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  if not exists(select 1 from public.batches where id = p_batch and brewery_id = p_brewery) then
    raise exception using errcode = 'MG404', message = 'batch not found';
  end if;
  return query
  -- Every tank stay the beer reached, and when. union, not union all: beer
  -- moved back and forth between two tanks must not loop.
  with recursive reached(occupancy_id, since) as (
    select o.id, '-infinity'::timestamptz from public.vessel_occupancies o
    where o.brewery_id = p_brewery and o.batch_id = p_batch
    union
    select t.to_occupancy_id, t.at
    from reached join public.transfers t on t.from_occupancy_id = reached.occupancy_id
    where t.brewery_id = p_brewery and t.at >= reached.since
  )
  select l.* from public.lots l
  where l.brewery_id = p_brewery and l.packaging_run_id in (
    select r.id from reached join public.packaging_runs r on r.occupancy_id = reached.occupancy_id
    where r.brewery_id = p_brewery and r.closed_at >= reached.since
    union all
    -- A historical run names its batch and has no tank.
    select r.id from public.packaging_runs r
    where r.brewery_id = p_brewery and r.occupancy_id is null and r.batch_id = p_batch
  ) order by l.packaged_on, l.id;
end $$;

-- 2. What the named batches and runs consumed. The recall asks this once per
-- possible lot, and each time it read every consumption the brewery ever
-- recorded. It now starts from the named batches and runs. With neither named it
-- still reads all of them, or one material lot's.
-- Replaces the version in 20261220164235.
create or replace function private.material_trace_consumptions(p_brewery uuid, p_material_lot uuid, p_batches uuid[], p_runs uuid[])
returns table(id uuid, material_id uuid, lot_id uuid, qty numeric, at timestamptz, batch_id uuid, occupancy_id uuid, run_id uuid, stage text)
language sql stable security definer set search_path = '' as $$
  with candidates(movement_id) as (
    select m.id from public.material_movements m
    where p_batches is null and p_runs is null and m.brewery_id = p_brewery
      and (p_material_lot is null or m.lot_id = p_material_lot)
    union
    select a.movement_id from public.batch_additions a
    where a.brewery_id = p_brewery and a.batch_id = any(p_batches)
    union
    select c.movement_id from public.packaging_run_consumptions c
    where c.brewery_id = p_brewery and c.run_id = any(p_runs)
  )
  select m.id, m.material_id, m.lot_id, -m.qty,
    coalesce(b.brewed_on::timestamp at time zone (select timezone from public.breweries where id = p_brewery),
      a.at, m.created_at),
    a.batch_id, a.occupancy_id, c.run_id, coalesce(a.stage::text, 'Packaging')
  from candidates
  join public.material_movements m on m.id = candidates.movement_id
  left join public.batch_additions a on a.movement_id = m.id and a.brewery_id = m.brewery_id
  left join public.brew_records b on b.id = a.brew_record_id and b.brewery_id = a.brewery_id
  left join public.packaging_run_consumptions c on c.movement_id = m.id and c.brewery_id = m.brewery_id
  where m.brewery_id = p_brewery and m.type = 'consumption'
    and (p_material_lot is null or m.lot_id = p_material_lot)
    and not exists (select 1 from public.material_movements reversal
      where reversal.brewery_id = m.brewery_id and reversal.compensates_id = m.id);
$$;

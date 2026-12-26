-- Missing brew actuals are not evidence that any particular supplier lot was used.
-- Finished-lot warnings follow recorded member batches; material-lot warnings
-- are brewery-wide and never add inferred consumption, finished lots or recipients.
create or replace function public.trace_lot_sources(p_brewery uuid, p_lot uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  if not exists(select 1 from public.lots where id = p_lot and brewery_id = p_brewery) then
    raise exception using errcode = 'MG404', message = 'lot not found';
  end if;
  with lineage as materialized (select * from private.lot_lineage(p_brewery, p_lot)),
  batches as (
    select distinct b.id, b.batch_no, b.brewed_on
    from lineage join public.vessel_occupancies o on o.id = lineage.occupancy_id and o.brewery_id = p_brewery
    join public.batches b on b.id = o.batch_id and b.brewery_id = p_brewery
    union
    select b.id, b.batch_no, b.brewed_on
    from public.lots l join public.packaging_runs r on r.id = l.packaging_run_id and r.brewery_id = l.brewery_id
    join public.batches b on b.id = r.batch_id and b.brewery_id = p_brewery
    where l.id = p_lot and l.brewery_id = p_brewery and r.occupancy_id is null
  ), pending_turns as (
    select pending.id, pending.batch_id, batches.batch_no, pending.turn, pending.brewed_on
    from private.pending_brew_turns pending join batches on batches.id = pending.batch_id
    where pending.brewery_id = p_brewery
  ), transfers as (
    select distinct t.id, t.from_occupancy_id, t.to_occupancy_id, t.bbl, t.at,
      source.batch_id as from_batch_id, destination.batch_id as to_batch_id,
      source_vessel.name as from_vessel, destination_vessel.name as to_vessel
    from lineage join public.transfers t on t.id = lineage.transfer_id and t.brewery_id = p_brewery
    join public.vessel_occupancies source on source.id = t.from_occupancy_id and source.brewery_id = p_brewery
    join public.vessel_occupancies destination on destination.id = t.to_occupancy_id and destination.brewery_id = p_brewery
    join public.vessels source_vessel on source_vessel.id = source.vessel_id and source_vessel.brewery_id = p_brewery
    join public.vessels destination_vessel on destination_vessel.id = destination.vessel_id and destination_vessel.brewery_id = p_brewery
  ) select jsonb_build_object(
    'batches', coalesce((select jsonb_agg(to_jsonb(batches) order by batch_no, id) from batches), '[]'::jsonb),
    'pending_turns', coalesce((select jsonb_agg(to_jsonb(pending_turns) order by batch_no, turn, id) from pending_turns), '[]'::jsonb),
    'transfers', coalesce((select jsonb_agg(to_jsonb(transfers) order by at, id) from transfers), '[]'::jsonb)
  ) into result;
  return result;
end $$;
revoke all on function public.trace_lot_sources(uuid,uuid) from public, anon, service_role;
grant execute on function public.trace_lot_sources(uuid,uuid) to authenticated;

create or replace function public.trace_material_lot(p_brewery uuid, p_material_lot uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  if not exists (select 1 from public.material_lots where brewery_id = p_brewery and id = p_material_lot) then
    raise exception using errcode = 'MG404', message = 'material lot not found';
  end if;
  with material_lot as (
    select l.id, l.lot_code as code, m.name as material, m.base_uom as unit,
      v.name as vendor, l.received_on, l.best_by
    from public.material_lots l join public.materials m on m.id = l.material_id and m.brewery_id = l.brewery_id
    left join public.vendors v on v.id = l.vendor_id and v.brewery_id = l.brewery_id
    where l.brewery_id = p_brewery and l.id = p_material_lot
  ), pending_turns as (
    select pending.id, pending.batch_id, b.batch_no, pending.turn, pending.brewed_on
    from private.pending_brew_turns pending
    join public.batches b on b.id = pending.batch_id and b.brewery_id = pending.brewery_id
    where pending.brewery_id = p_brewery
  ), uses as materialized (
    select * from private.material_trace_consumptions(p_brewery, p_material_lot, null, null)
  ), batches as (
    select distinct b.id, b.batch_no, b.brewed_on, b.closed_at,
      (select v.name from public.vessel_occupancies current_occupancy
        join public.vessels v on v.id = current_occupancy.vessel_id and v.brewery_id = p_brewery
        where current_occupancy.brewery_id = p_brewery and current_occupancy.batch_id = b.id
          and current_occupancy.ended_at is null order by current_occupancy.id limit 1) as in_vessel
    from uses
    left join public.packaging_runs packaging on packaging.id = uses.run_id and packaging.brewery_id = p_brewery
    left join public.vessel_occupancies occupancy on occupancy.id = packaging.occupancy_id and occupancy.brewery_id = p_brewery
    join public.batches b on b.id = coalesce(uses.batch_id, occupancy.batch_id) and b.brewery_id = p_brewery
  ), candidate_lots as (
    select l.id from batches cross join lateral public.trace_batch_lots(p_brewery, batches.id) l
    union
    select l.id from uses join public.lots l on l.packaging_run_id = uses.run_id and l.brewery_id = p_brewery
  ), lots as (
    select l.id, l.code, l.packaged_on from candidate_lots candidate
    join public.lots l on l.id = candidate.id and l.brewery_id = p_brewery
    where exists (select 1 from private.lot_ingredients(p_brewery, l.id) ingredient
      where ingredient.lot_id = p_material_lot)
  ), runs as (
    select distinct r.id, r.run_no, r.closed_at from uses
    join public.packaging_runs r on r.id = uses.run_id and r.brewery_id = p_brewery
  ), order_ids as (
    select distinct movement.ref as id from public.inventory_movements movement
    where movement.brewery_id = p_brewery and movement.type = 'sale_removal'
      and movement.lot_id in (select id from lots) and movement.ref is not null
  ) select jsonb_build_object(
    'lot', (select to_jsonb(material_lot) from material_lot),
    'pending_turns', coalesce((select jsonb_agg(to_jsonb(pending_turns) order by batch_no, turn, id) from pending_turns), '[]'::jsonb),
    'on_hand', coalesce((select sum(qty) from public.material_movements where brewery_id = p_brewery and lot_id = p_material_lot), 0),
    'used', coalesce((select jsonb_agg(to_jsonb(uses) order by at, id) from uses), '[]'::jsonb),
    'batches', coalesce((select jsonb_agg(to_jsonb(batches) order by batch_no, id) from batches), '[]'::jsonb),
    'runs', coalesce((select jsonb_agg(to_jsonb(runs) order by run_no, id) from runs), '[]'::jsonb),
    'lots', coalesce((select jsonb_agg(to_jsonb(lots) order by packaged_on, id) from lots), '[]'::jsonb),
    'order_ids', coalesce((select jsonb_agg(id order by id) from order_ids), '[]'::jsonb),
    'unlinked_qty', coalesce((select sum(qty) from uses where batch_id is null and run_id is null), 0)
  ) into result;
  return result;
end $$;
revoke all on function public.trace_material_lot(uuid,uuid) from public, anon, service_role;
grant execute on function public.trace_material_lot(uuid,uuid) to authenticated;

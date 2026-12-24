-- Material-lot recall checked the ingredients of every finished lot the brewery
-- ever packaged, then kept the few that could hold the material. Materialized
-- candidates, checked by their own id, limit that check to those few. The result
-- is unchanged; the rest of the function is copied from 20261223074422.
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
  ), candidate_lots as materialized (
    select l.id from batches cross join lateral public.trace_batch_lots(p_brewery, batches.id) l
    union
    select l.id from uses join public.lots l on l.packaging_run_id = uses.run_id and l.brewery_id = p_brewery
  ), lots as (
    select l.id, l.code, l.packaged_on from candidate_lots candidate
    join public.lots l on l.id = candidate.id and l.brewery_id = p_brewery
    where exists (select 1 from private.lot_ingredients(p_brewery, candidate.id) ingredient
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

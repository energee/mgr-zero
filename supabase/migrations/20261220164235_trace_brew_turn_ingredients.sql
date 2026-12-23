-- A correction replaces the ingredients of the same brew turn, even after
-- shipment. Derive its day on read so existing corrections also trace without
-- changing the timestamps of the stock movements or their compensation.
create or replace function private.material_trace_consumptions(p_brewery uuid, p_material_lot uuid, p_batches uuid[], p_runs uuid[])
returns table (id uuid, material_id uuid, lot_id uuid, qty numeric, at timestamptz,
  batch_id uuid, occupancy_id uuid, run_id uuid, stage text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.material_id, m.lot_id, -m.qty,
    coalesce(b.brewed_on::timestamp at time zone (select timezone from public.breweries where id = p_brewery),
      a.at, m.created_at),
    a.batch_id, a.occupancy_id, c.run_id, coalesce(a.stage::text, 'Packaging')
  from public.material_movements m
  left join public.batch_additions a on a.movement_id = m.id and a.brewery_id = m.brewery_id
  left join public.brew_records b on b.id = a.brew_record_id and b.brewery_id = a.brewery_id
  left join public.packaging_run_consumptions c on c.movement_id = m.id and c.brewery_id = m.brewery_id
  where m.brewery_id = p_brewery and m.type = 'consumption'
    and (p_material_lot is null or m.lot_id = p_material_lot)
    and ((p_batches is null and p_runs is null) or a.batch_id = any(p_batches) or c.run_id = any(p_runs))
    and not exists (select 1 from public.material_movements reversal
      where reversal.brewery_id = m.brewery_id and reversal.compensates_id = m.id);
$$;

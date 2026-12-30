-- Format volumes have eight decimal places; a full tank of sixtels can
-- therefore exceed its baseline by a rounding residue. Keep the ledger exact.
create or replace function private.batch_volume_balance(p_brewery uuid, p_batch uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_initial numeric; v_in numeric; v_out numeric;
  v_physical numeric; v_packaged numeric; v_removals numeric;
  v_baseline numeric; v_attributed numeric; v_residual numeric;
begin
  select coalesce(sum(o.initial_bbl), 0) into v_initial
    from public.vessel_occupancies o where o.brewery_id = p_brewery and o.batch_id = p_batch;
  select coalesce(sum(t.bbl), 0) into v_in
    from public.transfers t
    join public.vessel_occupancies destination on destination.id = t.to_occupancy_id
    join public.vessel_occupancies source on source.id = t.from_occupancy_id
    where destination.brewery_id = p_brewery and destination.batch_id = p_batch and source.batch_id <> p_batch;
  select coalesce(sum(t.bbl), 0) into v_out
    from public.transfers t
    join public.vessel_occupancies source on source.id = t.from_occupancy_id
    join public.vessel_occupancies destination on destination.id = t.to_occupancy_id
    where source.brewery_id = p_brewery and source.batch_id = p_batch and destination.batch_id <> p_batch;
  select coalesce(sum(a.bbl), 0) into v_physical
    from public.volume_adjustments a join public.vessel_occupancies o on o.id = a.occupancy_id
    where o.brewery_id = p_brewery and o.batch_id = p_batch and a.affects_occupancy
      and a.removal_class is null and a.reason in ('gain','measurement');
  select coalesce(sum(m.bbl), 0) into v_packaged
    from public.packaging_runs r
    join public.vessel_occupancies o on o.id = r.occupancy_id
    join public.packaging_run_outputs output on output.run_id = r.id
    join public.inventory_movements m on m.id = output.movement_id and m.brewery_id = r.brewery_id
    where o.brewery_id = p_brewery and o.batch_id = p_batch and r.closed_at is not null
      and m.type = 'production_in' and m.bbl > 0;
  select coalesce(sum(a.bbl), 0) into v_removals
    from public.volume_adjustments a join public.vessel_occupancies o on o.id = a.occupancy_id
    where o.brewery_id = p_brewery and o.batch_id = p_batch and a.removal_class is not null;

  v_baseline := v_initial + v_in - v_out + v_physical;
  v_attributed := -v_removals;
  v_residual := v_baseline - v_packaged - v_attributed;
  -- Only a negative residue up to 0.0001 bbl is format rounding, not an overage.
  if v_residual < 0 and v_residual >= -0.0001 then v_residual := 0; end if;
  return jsonb_build_object(
    'baselineBbl', v_baseline, 'packagedBbl', v_packaged, 'attributedBbl', v_attributed,
    'residualBbl', v_residual);
end $$;

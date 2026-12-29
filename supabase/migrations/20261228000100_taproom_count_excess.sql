-- The ledger treats an excess as a match. Keep the physical number on the
-- original observation, not in the quantity used by corrections and variance.
alter table public.taproom_count_lines add column excess_counted numeric
  check (excess_counted is null or (corrects_line_id is null and qty_counted = qty_before
    and excess_counted > qty_before and excess_counted = trunc(excess_counted)
    and excess_counted < 'Infinity'::numeric));

-- A correction to another bucket keeps this note. Correcting this bucket
-- down to a shortage supersedes it without changing the original observation.
create or replace view private.taproom_effective_counts with (security_invoker = true) as
  select root.brewery_id,root.location_id,root.id root_id,coalesce(correction.id,root.id) effective_id,
    root.counted_on,root.observed_at,root.created_at,root.counted_by,
    coalesce(correction.prior_count_id,root.prior_count_id) prior_count_id,
    correction.created_at corrected_at,correction.counted_by corrected_by,correction.correction_reason,
    effective_line.id line_id,root_line.id root_line_id,effective_line.bin_id,effective_line.sku_id,effective_line.lot_id,
    effective_line.qty_before,effective_line.qty_counted,
    case when correction.id is not null and effective_line.qty_counted=root_line.qty_counted
      then root_line.movement_id else effective_line.movement_id end movement_id,
    case when correction.id is not null and effective_line.qty_counted=root_line.qty_counted
      then root_movement.bbl else effective_movement.bbl end bbl,
    case when correction.id is not null and effective_line.qty_counted=root_line.qty_counted
      then root_movement.type else effective_movement.type end movement_type,
    case when effective_line.qty_counted=root_line.qty_counted then root_line.excess_counted end excess_counted
  from public.taproom_counts root
  left join public.taproom_counts correction on correction.corrects_count_id=root.id and correction.brewery_id=root.brewery_id
  left join public.taproom_count_lines effective_line on effective_line.count_id=coalesce(correction.id,root.id) and effective_line.brewery_id=root.brewery_id
  left join public.taproom_count_lines root_line on root_line.id=coalesce(effective_line.corrects_line_id,effective_line.id) and root_line.brewery_id=root.brewery_id
  left join public.inventory_movements root_movement on root_movement.id=root_line.movement_id and root_movement.brewery_id=root.brewery_id
  left join public.inventory_movements effective_movement on effective_movement.id=effective_line.movement_id and effective_movement.brewery_id=root.brewery_id
  where root.corrects_count_id is null;

-- Preserve the original request for replay and the existing shortage-only movement path.
do $migration$
declare patch record; definition text;
begin
  for patch in select * from (values
    ('public.record_taproom_count(uuid,uuid,date,text,jsonb,uuid)',
     $old$    if v_qty > v_before then raise exception 'count exceeds recorded stock; ask Warehouse to investigate. Count correction is not yet available'; end if;
    if v_disposition='destroyed' and v_qty=v_before then$old$,
     $new$    if v_disposition='destroyed' and v_qty>=v_before then$new$),
    ('public.record_taproom_count(uuid,uuid,date,text,jsonb,uuid)',
     $old$qty_before, qty_counted, movement_id)
      values(p_brewery, v_count, p_location, v_bin, v_sku, v_lot, v_before, v_qty, v_movement);$old$,
     $new$qty_before, qty_counted, movement_id, excess_counted)
      values(p_brewery, v_count, p_location, v_bin, v_sku, v_lot, v_before, least(v_qty,v_before), v_movement,
        case when v_qty > v_before then v_qty end);$new$),
    ('private.get_taproom_count(uuid,uuid)',
     $old$'qty_counted',e.qty_counted,$old$,
     $new$'qty_counted',e.qty_counted,'excess_counted',e.excess_counted,$new$),
    ('public.list_taproom_counts(uuid,uuid)',
     $old$count(line_id) observations,$old$,
     $new$coalesce(sum(excess_counted-qty_before),0) excess_units,count(line_id) observations,$new$),
    ('public.list_taproom_counts(uuid,uuid)',
     $old$'observations',observations,$old$,
     $new$'excess_units',excess_units,'observations',observations,$new$)
  ) as patches(function_name, old_text, new_text)
  loop
    definition := pg_get_functiondef(patch.function_name::regprocedure);
    if array_length(string_to_array(definition, patch.old_text), 1) is distinct from 2 then
      raise exception 'unexpected definition of %', patch.function_name;
    end if;
    execute replace(definition, patch.old_text, patch.new_text);
  end loop;
end $migration$;

-- Only the latest worksheet per location is actionable. Older observations
-- remain on their receipts, including after a new count has no buckets.
create function public.get_taproom_excesses(p_brewery uuid)
returns table(line_id uuid, count_id uuid, location_id uuid, location_name text, bin_name text,
  brand_name text, sku_name text, lot_code text, recorded numeric, counted numeric, counted_on date)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery,array['admin','warehouse']::public.staff_role[]);
  return query
    with latest as (
      select distinct on (c.location_id) c.id from public.taproom_counts c
      where c.brewery_id=p_brewery and c.corrects_count_id is null
      order by c.location_id,c.counted_on desc
    )
    select e.root_line_id,e.root_id,e.location_id,loc.name,b.name,brand.name,s.name,l.code,
      e.qty_before,e.excess_counted,e.counted_on
    from latest join private.taproom_effective_counts e on e.root_id=latest.id
    join public.locations loc on loc.id=e.location_id and loc.brewery_id=e.brewery_id
    join public.bins b on b.id=e.bin_id and b.brewery_id=e.brewery_id
    join public.skus s on s.id=e.sku_id and s.brewery_id=e.brewery_id
    join public.brands brand on brand.id=s.brand_id and brand.brewery_id=e.brewery_id
    left join public.lots l on l.id=e.lot_id and l.brewery_id=e.brewery_id
    where e.brewery_id=p_brewery and e.excess_counted is not null and 'taproom'=any(loc.uses)
    order by e.counted_on,loc.name,b.name,brand.name,s.name,e.root_line_id;
end $$;
revoke all on function public.get_taproom_excesses(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_taproom_excesses(uuid) to authenticated;

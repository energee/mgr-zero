-- A kick removes the keg, and the weekly count covers only the taproom's beer
-- (docs/plans/square-taproom-stock.md, Phase 1a). This replaces the rule in
-- schema design §16.15 that only a count removes taproom beer.

-- 1. One place can be both a warehouse and a taproom, so a bin says whether it
-- holds the taproom's beer. With no bin marked, all stock there is the taproom's.
-- A flag, not a bin id on locations: a second foreign key between the two tables
-- would make every "bins with their location" read ambiguous, Search included.
alter table public.bins add column for_taproom boolean not null default false;
create unique index bins_one_for_taproom on public.bins (location_id) where for_taproom;
comment on column public.bins.for_taproom is
  'This bin holds the beer of the taproom at its location; with none marked, every bin there does. Weekly count reads only this bin, and a kick takes its keg from here first.';

-- Marks p_bin as the location's taproom bin in place of any other; null marks none.
create function public.set_taproom_bin(p_brewery uuid, p_location uuid, p_bin uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_taproom_bin', p_request_id,
    jsonb_build_object('location', p_location, 'bin', p_bin));
  if v_replay is not null then return v_replay; end if;
  if not exists (select 1 from public.locations where id = p_location and brewery_id = p_brewery and 'taproom' = any(uses)) then
    raise exception 'choose an owned taproom location';
  end if;
  -- Hold every bin here first, so a second admin waits instead of hitting the unique index.
  perform 1 from public.bins where location_id = p_location order by id for no key update;
  update public.bins set for_taproom = false where location_id = p_location and for_taproom;
  update public.bins set for_taproom = true where id = p_bin and location_id = p_location;
  if p_bin is not null and not found then raise exception 'choose a bin at this location'; end if;
  return private.complete_command_request(p_request_id, jsonb_build_object('location_id', p_location, 'taproom_bin_id', p_bin));
end $$;
revoke all on function public.set_taproom_bin(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_taproom_bin(uuid, uuid, uuid, uuid) to authenticated;

-- 2. An emptied keg of our own beer leaves stock as one taproom sale. Returns
-- its movement, or null when the location has no such keg free to take.
create function private.remove_kicked_keg(p_tap public.tap_intervals, p_actor uuid) returns uuid
language plpgsql set search_path = '' as $$
declare v_bin uuid; v_lot uuid; v_channel uuid; v_tax public.tax_treatment; v_movement uuid;
begin
  perform private.lock_ledger(p_tap.brewery_id, 'inventory_movements');
  with stock as (
    select bin_id, lot_id, sum(qty) qty from public.inventory_movements
    where brewery_id = p_tap.brewery_id and location_id = p_tap.location_id and sku_id = p_tap.sku_id
    group by bin_id, lot_id
  ), transfers as ( -- A picked transfer stays in this stock until it is received.
    select l.from_bin_id bin_id, sum(l.qty_picked) qty
    from public.stock_transfers t
    join public.stock_transfer_lines l on l.transfer_id = t.id and l.brewery_id = t.brewery_id
    where t.brewery_id = p_tap.brewery_id and t.from_location_id = p_tap.location_id
      and t.status in ('picked', 'in_transit') and l.sku_id = p_tap.sku_id
    group by l.from_bin_id
  ), orders as ( -- An order's pick names no bin, so it is held against the whole location. A
    -- confirmed order can hold picked lines too: a half-done pick, or a line added after it.
    -- Raising a picked line clears its count, but those kegs stay pulled: the order's last
    -- change keeps how many (private.adjust_order_lines_impl). Once the order is cancelled or
    -- shipped, or the line is gone, nothing needs its kegs: they are free, even before Put back.
    select sum(coalesce(l.qty_picked, (pulled.picks->>l.id::text)::numeric)) qty
    from public.orders o join public.order_lines l on l.order_id = o.id and l.brewery_id = o.brewery_id
    left join lateral (
      select e.payload->'staged_picks' picks from public.order_events e
      where e.order_id = o.id and e.event = 'lines_adjusted'
      order by e.created_at desc limit 1
    ) pulled on true
    where o.brewery_id = p_tap.brewery_id and o.from_location_id = p_tap.location_id
      and o.status in ('confirmed', 'picked') and l.sku_id = p_tap.sku_id
  )
  select s.bin_id, s.lot_id into v_bin, v_lot
  from stock s
  join public.bins bin on bin.id = s.bin_id
  left join public.lots lot on lot.id = s.lot_id and lot.brewery_id = p_tap.brewery_id
  where s.qty >= 1
    and (select sum(qty) from stock where bin_id = s.bin_id)
      - coalesce((select qty from transfers where bin_id = s.bin_id), 0) >= 1
    and (select sum(qty) from stock) - coalesce((select sum(qty) from transfers), 0)
      - coalesce((select qty from orders), 0) >= 1
  -- The taproom's own bin first, then the oldest beer; stock with no lot is older than any lot.
  order by bin.for_taproom desc, lot.packaged_on nulls first, s.lot_id, s.bin_id
  limit 1;
  if v_bin is null then return null; end if;
  select id, tax_treatment into v_channel, v_tax from public.sale_channels
    where brewery_id = p_tap.brewery_id and system_code = 'taproom';
  if v_channel is null then raise exception 'Admin must restore the Taproom sale channel before recording depletion'; end if;
  -- No ref: like a depletion typed on Record movement, a mistaken kick is undone with Reverse movement.
  insert into public.inventory_movements (brewery_id, location_id, bin_id, sku_id, lot_id, qty, type, sale_channel_id, tax_treatment, note, created_by)
    values (p_tap.brewery_id, p_tap.location_id, v_bin, p_tap.sku_id, v_lot, -1, 'depletion', v_channel, v_tax,
      'Kicked' || coalesce(', Tap ' || p_tap.tap_number, ''), p_actor)
    returning id into v_movement;
  return v_movement;
end $$;
revoke all on function private.remove_kicked_keg(public.tap_intervals, uuid) from public, anon, authenticated, service_role;

-- 3. A count or a correction may not take a beer below its own kegs on tap:
-- kicking those later would remove them again. p_count is the count or the
-- correction just written, which its movements carry as ref. One that removed
-- nothing passes, however little stock MGR had. Only the bins it counted are
-- judged, or today's taproom bin alone when it is one of them. Beer in any other
-- bin would hide that a keg on tap is missing.
create function private.assert_taps_stocked(p_brewery uuid, p_location uuid, p_count uuid) returns void
language plpgsql set search_path = '' as $$
declare v_short record;
begin
  with counted as (
    select distinct bin.id, bin.for_taproom from public.taproom_count_lines line
    join public.bins bin on bin.id = line.bin_id where line.count_id = p_count
  )
  select sku.name, taps.kegs, stock.qty into v_short
  from (
    select sku_id, count(*) kegs from public.tap_intervals
    where brewery_id = p_brewery and location_id = p_location and closed_at is null and sku_id is not null
    group by sku_id
  ) taps
  join (
    select m.sku_id, sum(m.qty) qty, sum(m.qty) filter (where m.ref = p_count) changed
    from public.inventory_movements m
    where m.brewery_id = p_brewery and m.location_id = p_location
      and m.bin_id in (select id from counted where for_taproom or not exists (select 1 from counted where for_taproom))
    group by m.sku_id
  ) stock on stock.sku_id = taps.sku_id
  join public.skus sku on sku.id = taps.sku_id and sku.brewery_id = p_brewery
  where stock.changed < 0 and stock.qty < taps.kegs
  order by sku.name limit 1;
  if found then
    raise exception '% of % on tap here, and this leaves % in stock. Kick any empty keg first, or count the kegs still on tap.',
      v_short.kegs || case when v_short.kegs = 1 then ' keg' else ' kegs' end,
      v_short.name || case when v_short.kegs = 1 then ' is' else ' are' end, pg_catalog.trim_scale(v_short.qty);
  end if;
end $$;
revoke all on function private.assert_taps_stocked(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 4. Each function below changes in one place, so its stored text is patched
-- instead of repeated here. close_tap returns the movement it wrote, for the
-- board's notice. The worksheet lists only the taproom bin. A count and a
-- correction check the taps. delete_bin keeps a marked bin while the place is a
-- taproom; after that nobody could move the mark, so it holds nothing back.
do $migration$
declare
  patch record; definition text;
begin
  for patch in select * from (values
    ('private.close_tap(uuid,uuid,numeric,text,uuid)',
     $old$  return to_jsonb(v_row);$old$,
     $new$  return to_jsonb(v_row) || jsonb_build_object('movement_id',
    case when p_closing_fill = 0 and v_row.sku_id is not null then private.remove_kicked_keg(v_row, p_actor) end);$new$),
    ('private.taproom_count_snapshot(uuid,uuid)',
     $old$    where brewery_id = p_brewery and location_id = p_location
  ), buckets$old$,
     $new$    where brewery_id = p_brewery and location_id = p_location
      and bin_id = coalesce((select id from public.bins where location_id = p_location and for_taproom), bin_id)
  ), buckets$new$),
    ('public.record_taproom_count(uuid,uuid,date,text,jsonb,uuid)',
     $old$  return private.complete_command_request(p_request_id, private.get_taproom_count(p_brewery, v_count));$old$,
     $new$  perform private.assert_taps_stocked(p_brewery, p_location, v_count);
  return private.complete_command_request(p_request_id, private.get_taproom_count(p_brewery, v_count));$new$),
    ('public.correct_taproom_count(uuid,uuid,jsonb,text,uuid)',
     $old$  return private.complete_command_request(p_request_id,private.get_taproom_count(p_brewery,root.id));$old$,
     $new$  perform private.assert_taps_stocked(p_brewery,root.location_id,correction);
  return private.complete_command_request(p_request_id,private.get_taproom_count(p_brewery,root.id));$new$),
    ('public.delete_bin(uuid,uuid,uuid)',
     $old$  delete from public.bins where id = p_bin;$old$,
     $new$  if v_row.for_taproom and exists (select 1 from public.locations where id = v_row.location_id and 'taproom' = any(uses)) then
    raise exception 'this is the location''s taproom bin; choose another taproom bin before removing it';
  end if;
  delete from public.bins where id = p_bin;$new$)
  ) as patches(function_name, old_text, new_text)
  loop
    definition := pg_get_functiondef(patch.function_name::regprocedure);
    if array_length(string_to_array(definition, patch.old_text), 1) is distinct from 2 then
      raise exception 'unexpected definition of %', patch.function_name;
    end if;
    execute replace(definition, patch.old_text, patch.new_text);
  end loop;
end $migration$;

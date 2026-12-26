-- Tapping our own keg moves it into the taproom bin, and a keg on tap is not
-- available to sell (docs/plans/square-taproom-stock.md, Phase 1b).

-- 1. The keg a tap or a kick uses: one that no tap, order or transfer holds. The
-- taproom bin first, then the oldest beer; stock with no lot is older than any lot.
-- Both columns are null when the location has none.
create function private.spare_keg(p_brewery uuid, p_location uuid, p_sku uuid, out bin_id uuid, out lot_id uuid)
language sql stable set search_path = '' as $$
  with stock as (
    select m.bin_id, m.lot_id, sum(m.qty) qty from public.inventory_movements m
    where m.brewery_id = p_brewery and m.location_id = p_location and m.sku_id = p_sku
    group by m.bin_id, m.lot_id
  ), held as ( -- With no bin, it is held somewhere at the location.
    -- A picked transfer stays in this stock until it is received.
    select l.from_bin_id bin_id, l.qty_picked qty
    from public.stock_transfers t
    join public.stock_transfer_lines l on l.transfer_id = t.id and l.brewery_id = t.brewery_id
    where t.brewery_id = p_brewery and t.from_location_id = p_location
      and t.status in ('picked', 'in_transit') and l.sku_id = p_sku
    union all
    -- An order's pick names no bin. A confirmed order can hold picked lines too: a
    -- half-done pick, or a line added after it. Raising a picked line clears its count,
    -- but those kegs stay pulled: the order's last change keeps how many
    -- (private.adjust_order_lines_impl). Once the order is cancelled or shipped, or the
    -- line is gone, nothing needs its kegs: they are free, even before Put back.
    select null, coalesce(l.qty_picked, (pulled.picks->>l.id::text)::numeric)
    from public.orders o join public.order_lines l on l.order_id = o.id and l.brewery_id = o.brewery_id
    left join lateral (
      select e.payload->'staged_picks' picks from public.order_events e
      where e.order_id = o.id and e.event = 'lines_adjusted'
      order by e.created_at desc limit 1
    ) pulled on true
    where o.brewery_id = p_brewery and o.from_location_id = p_location
      and o.status in ('confirmed', 'picked') and l.sku_id = p_sku
    union all
    -- Kegs on tap stand in the taproom bin when one is marked.
    select (select b.id from public.bins b where b.location_id = p_location and b.for_taproom), 1
    from public.tap_intervals i
    where i.brewery_id = p_brewery and i.location_id = p_location and i.sku_id = p_sku
      and i.closed_at is null and not i.not_in_inventory
  )
  select s.bin_id, s.lot_id
  from stock s
  join public.bins bin on bin.id = s.bin_id
  left join public.lots lot on lot.id = s.lot_id and lot.brewery_id = p_brewery
  where s.qty >= 1
    and (select sum(qty) from stock where stock.bin_id = s.bin_id)
      - coalesce((select sum(qty) from held where held.bin_id = s.bin_id), 0) >= 1
    and (select sum(qty) from stock) - coalesce((select sum(qty) from held), 0) >= 1
  order by bin.for_taproom desc, lot.packaged_on nulls first, s.lot_id, s.bin_id
  limit 1;
$$;
revoke all on function private.spare_keg(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 2. Move stock and a tap move finished goods the same way.
create function private.move_finished_goods(p_brewery uuid, p_location uuid, p_sku uuid, p_lot uuid, p_from_bin uuid, p_to_bin uuid, p_qty numeric, p_note text)
returns void language plpgsql set search_path = '' as $$
begin
  perform private.lock_ledger(p_brewery, 'inventory_movements');
  if p_qty <> round(p_qty,2) then raise exception 'FG quantities require at most two decimals'; end if;
  perform private.assert_bin_stock(p_brewery, p_from_bin, p_sku, null, null, null, p_lot, false, p_qty);
  insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, type, lot_id, note, created_by)
  values (p_brewery, p_sku, p_location, p_from_bin, -p_qty, 'location_transfer', p_lot, p_note, auth.uid()),
         (p_brewery, p_sku, p_location, p_to_bin,    p_qty, 'location_transfer', p_lot, p_note, auth.uid());
end $$;
revoke all on function private.move_finished_goods(uuid, uuid, uuid, uuid, uuid, uuid, numeric, text) from public, anon, authenticated, service_role;

-- 3. The keg going on tap. Moves a spare into the taproom bin unless one is
-- there already. With no bin marked, the keg stays where it is. False when the
-- location has no spare: the tap is then marked "not in taproom stock".
create function private.stock_tapped_keg(p_brewery uuid, p_location uuid, p_sku uuid, p_tap_number text)
returns boolean language plpgsql set search_path = '' as $$
declare v_spare record; v_taproom_bin uuid;
begin
  perform private.lock_ledger(p_brewery, 'inventory_movements');
  select * into v_spare from private.spare_keg(p_brewery, p_location, p_sku);
  if v_spare.bin_id is null then return false; end if;
  select id into v_taproom_bin from public.bins where location_id = p_location and for_taproom;
  if v_spare.bin_id <> v_taproom_bin then
    perform private.move_finished_goods(p_brewery, p_location, p_sku, v_spare.lot_id, v_spare.bin_id, v_taproom_bin, 1,
      'Tapped' || coalesce(', Tap ' || p_tap_number, ''));
  end if;
  return true;
end $$;
revoke all on function private.stock_tapped_keg(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- 4. A kick takes a spare keg too. Its own tap is closed by then, so only the other
-- taps still hold theirs.
create or replace function private.remove_kicked_keg(p_tap public.tap_intervals, p_actor uuid) returns uuid
language plpgsql set search_path = '' as $$
declare v_keg record; v_channel uuid; v_tax public.tax_treatment; v_movement uuid;
begin
  perform private.lock_ledger(p_tap.brewery_id, 'inventory_movements');
  select * into v_keg from private.spare_keg(p_tap.brewery_id, p_tap.location_id, p_tap.sku_id);
  if v_keg.bin_id is null then return null; end if;
  select id, tax_treatment into v_channel, v_tax from public.sale_channels
    where brewery_id = p_tap.brewery_id and system_code = 'taproom';
  if v_channel is null then raise exception 'Admin must restore the Taproom sale channel before recording depletion'; end if;
  -- No ref: like a depletion typed on Record movement, a mistaken kick is undone with Reverse movement.
  insert into public.inventory_movements (brewery_id, location_id, bin_id, sku_id, lot_id, qty, type, sale_channel_id, tax_treatment, note, created_by)
    values (p_tap.brewery_id, p_tap.location_id, v_keg.bin_id, p_tap.sku_id, v_keg.lot_id, -1, 'depletion', v_channel, v_tax,
      'Kicked' || coalesce(', Tap ' || p_tap.tap_number, ''), p_actor)
    returning id into v_movement;
  return v_movement;
end $$;

-- 5. An emptied keg leaves stock first, so its replacement is never given the empty one.
-- Any other keg comes off last: until then it holds its own keg, so a beer swapped for
-- itself gets another one. (A tap marked "not in taproom stock" holds none.)
create or replace function public.swap_keg(p_brewery uuid, p_interval uuid, p_closing_fill numeric, p_reason text, p_sku uuid, p_label text, p_nominal_bbl numeric, p_tap_number text, p_opening_fill numeric, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_tap public.tap_intervals; v_outgoing jsonb; v_incoming jsonb; v_sku uuid;
begin
  v_actor:=private.assert_staff(p_brewery,array['admin','warehouse','taproom']::public.staff_role[]);
  v_replay:=private.claim_command_request(p_brewery,'swap_keg',p_request_id,jsonb_build_array(p_interval,p_closing_fill,btrim(p_reason),p_sku,btrim(p_label),p_nominal_bbl,btrim(p_tap_number),p_opening_fill));
  if v_replay is not null then return v_replay; end if;
  select * into v_tap from public.tap_intervals where id=p_interval and brewery_id=p_brewery for update;
  if not found or v_tap.closed_at is not null or p_closing_fill=0 then
    v_outgoing:=private.close_tap(p_brewery,p_interval,p_closing_fill,p_reason,v_actor); -- refuses an unknown or closed tap
  end if;
  v_sku:=p_sku;
  if p_sku is null and p_label is null and p_nominal_bbl is null then v_sku:=v_tap.sku_id; end if;
  v_incoming:=private.open_tap(p_brewery,v_tap.location_id,v_sku,p_label,p_nominal_bbl,p_tap_number,p_opening_fill,v_actor);
  if v_outgoing is null then v_outgoing:=private.close_tap(p_brewery,p_interval,p_closing_fill,p_reason,v_actor); end if;
  return private.complete_command_request(p_request_id,jsonb_build_object('outgoing',v_outgoing,'incoming',v_incoming));
end $$;

-- 6. Every keg of ours on tap holds one keg of its beer, as far as its location has
-- any. Unlike spare_keg, this counts a tap marked "not in taproom stock" too: stock
-- recorded after it was tapped is most likely that keg, and must not be offered for sale.
create view public.tapped_stock with (security_invoker = true) as
select tap.brewery_id, tap.location_id, tap.sku_id, least(tap.kegs, stock.qty) as qty
from (
  select brewery_id, location_id, sku_id, count(*) as kegs from public.tap_intervals
  where closed_at is null and sku_id is not null group by brewery_id, location_id, sku_id
) tap
cross join lateral (
  select sum(m.qty) as qty from public.inventory_movements m
  where m.brewery_id = tap.brewery_id and m.location_id = tap.location_id and m.sku_id = tap.sku_id
) stock
where stock.qty > 0;
revoke all on public.tapped_stock from public, anon, authenticated, service_role;
grant select on public.tapped_stock to authenticated, service_role;

-- Available to sell: stock, less open orders, less kegs on tap. on_tap says how many
-- those are, so a screen can tell them from beer an order holds.
create or replace view public.atp with (security_invoker = true) as
select brewery_id, sku_id, sum(qty) as qty, sum(on_tap) as on_tap from (
  select brewery_id, sku_id, qty, 0 as on_tap from public.inventory_movements
  union all
  select brewery_id, sku_id, -qty, 0 from public.allocations where status = 'open'
  union all
  select brewery_id, sku_id, -qty, qty from public.tapped_stock
) stock
where brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer']::public.staff_role[]))
group by brewery_id, sku_id;

-- 7. One place changes in each of these, so their stored text is patched.
do $migration$
declare patch record; definition text;
begin
  for patch in select * from (values
    -- A tap is "not in taproom stock" when there was no spare keg for it.
    ('private.open_tap(uuid,uuid,uuid,text,numeric,text,numeric,uuid)',
     $old$    select coalesce(sum(qty),0)<=0 into v_untracked from public.inventory_movements where brewery_id=p_brewery and location_id=p_location and sku_id=p_sku;$old$,
     $new$    v_untracked:=not private.stock_tapped_keg(p_brewery,p_location,p_sku,btrim(p_tap_number));$new$),
    -- By here it has refused bins at two different locations, so one location is enough.
    ('public.move_stock_bin(uuid,uuid,uuid,uuid,public.keg_size,numeric,uuid,uuid,text,uuid,uuid,uuid)',
     $old$    perform private.lock_ledger(p_brewery, 'inventory_movements');
    if p_qty <> round(p_qty,2) then raise exception 'FG quantities require at most two decimals'; end if;
    perform private.assert_bin_stock(p_brewery, p_from_bin, p_sku, null, null, null, p_sku_lot, false, p_qty);
    insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, type, lot_id, note, created_by)
    values (p_brewery, p_sku, v_from.location_id, p_from_bin, -p_qty, 'location_transfer', p_sku_lot, p_note, auth.uid()),
           (p_brewery, p_sku, v_to.location_id,   p_to_bin,    p_qty, 'location_transfer', p_sku_lot, p_note, auth.uid());$old$,
     $new$    perform private.move_finished_goods(p_brewery, v_from.location_id, p_sku, p_sku_lot, p_from_bin, p_to_bin, p_qty, p_note);$new$),
    -- Two edits: customers are not offered a keg on tap either.
    ('public.portal_availability(uuid)',
     $old$  ), claims as ($old$,
     $new$  ), tapped as (
    select t.sku_id, sum(t.qty) as qty from public.tapped_stock t
    where t.brewery_id = (select brewery_id from caller) group by 1
  ), claims as ($new$),
    ('public.portal_availability(uuid)',
     $old$  left join claims cl on cl.sku_id = p.sku_id
  cross join lateral (select coalesce(a.qty, 0) - coalesce(cl.qty, 0) as qty) q$old$,
     $new$  left join claims cl on cl.sku_id = p.sku_id
  left join tapped t on t.sku_id = p.sku_id
  cross join lateral (select coalesce(a.qty, 0) - coalesce(cl.qty, 0) - coalesce(t.qty, 0) as qty) q$new$),
    -- Otherwise its kegs stay on a tap board nobody can open, and out of what can be sold.
    ('public.update_location(uuid,uuid,text,public.location_kind[],uuid)',
     $old$  if v_row.id is null then raise exception 'location not found'; end if;$old$,
     $new$  if v_row.id is null then raise exception 'location not found'; end if;
  -- After the update, because that waits for any keg being tapped here right now.
  if not 'taproom' = any(v_uses) and exists (select 1 from public.tap_intervals where brewery_id = p_brewery and location_id = p_id and closed_at is null) then
    raise exception 'take every keg off tap before this location stops being a taproom';
  end if;$new$)
  ) as patches(function_name, old_text, new_text)
  loop
    definition := pg_get_functiondef(patch.function_name::regprocedure);
    if array_length(string_to_array(definition, patch.old_text), 1) is distinct from 2 then
      raise exception 'unexpected definition of %', patch.function_name;
    end if;
    execute replace(definition, patch.old_text, patch.new_text);
  end loop;
end $migration$;

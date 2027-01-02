-- A bin count names every beer it refuses at once, and the Count sheet marks
-- the blocked ones before anyone counts (#2746).

-- Why a beer in a bin cannot be counted now, or null when it can: an unfinished
-- entry will still add or remove packages that are already on, or already off,
-- the shelf. Counting first and finishing that entry later would change stock twice.
create function private.beer_count_block(p_brewery uuid, p_bin uuid, p_sku uuid, p_brand uuid, p_name text)
returns text language plpgsql stable set search_path = '' as $$
begin
  -- Closing a started run adds its packages. Any package of its beer can still join the run, so match the beer.
  if exists (select 1 from public.packaging_runs run
    where run.brewery_id = p_brewery and run.started_at is not null and run.closed_at is null and run.cancelled_at is null
      and run.brand_id = p_brand) then
    return p_name || ' may be from a packaging run that is still open. Close the run first, or leave this beer blank.';
  end if;
  -- Reconciling an emptied tank adds its packages. The beer is the batch's brand, else its run's; with neither it could be any.
  if exists (select 1 from public.vessel_occupancies stay join public.batches batch on batch.id = stay.batch_id
    left join public.packaging_runs run on run.occupancy_id = stay.id and run.closed_at is null and run.cancelled_at is null
    where stay.brewery_id = p_brewery and stay.packaging_pending_on is not null
      and coalesce(batch.intended_brand_id, run.brand_id, p_brand) = p_brand) then
    return p_name || ' may be in a tank''s packaging that is not reconciled yet. Reconcile it first, or leave this beer blank.';
  end if;
  -- Receiving a transfer takes its beer out of one bin and adds it to the other. Any open transfer may have left
  -- already, unless its current stop is on a route that has not departed. Once picked, a line with no quantity moves nothing.
  if exists (select 1 from public.stock_transfers transfer join public.stock_transfer_lines moving on moving.transfer_id = transfer.id
    where transfer.brewery_id = p_brewery and transfer.status not in ('received', 'cancelled')
      and not exists (select 1 from public.deliveries stop join public.routes route on route.id = stop.route_id
        where stop.stock_transfer_id = transfer.id and stop.delivered_at is null and route.departed_at is null)
      and p_bin in (moving.from_bin_id, moving.to_bin_id) and moving.sku_id = p_sku and case when transfer.status in ('picked', 'in_transit') then coalesce(moving.qty_picked, 0) else moving.qty end > 0) then
    return p_name || ' is on a transfer that is not finished. Receive it if it arrived, cancel it if it came back, or leave this beer blank.';
  end if;
  -- Checking in or crediting a refused delivery adds its beer, to a bin chosen then.
  if exists (select 1 from public.refused_delivery_returns
    where brewery_id = p_brewery and sku_id = p_sku and outstanding_qty > 0) then
    return p_name || ' was refused at a delivery and its return is not recorded yet. Record it first, or leave this beer blank.';
  end if;
  return null;
end $$;
revoke all on function private.beer_count_block(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- bin_count_blocks: the beers in a bin that record_bin_count would refuse
-- because of an unfinished entry, and why. The Count sheet reads it when it opens.
create function public.bin_count_blocks(p_brewery uuid, p_bin uuid)
returns table (sku_id uuid, reason text) language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  return query
    select blocked.id, blocked.reason from (
      select sku.id, private.beer_count_block(p_brewery, p_bin, sku.id, sku.brand_id, sku.name) as reason
      from public.skus sku
      where sku.brewery_id = p_brewery and exists (
        select 1 from public.inventory_movements stock
        where stock.brewery_id = p_brewery and stock.bin_id = p_bin and stock.sku_id = sku.id
        group by stock.lot_id having sum(stock.qty) > 0)
    ) blocked where blocked.reason is not null;
end $$;
revoke all on function public.bin_count_blocks(uuid, uuid) from public, anon;
grant execute on function public.bin_count_blocks(uuid, uuid) to authenticated;

-- record_bin_count: one count of the beer in a warehouse bin. It posts an
-- adjustment for each line that differs, through record_inventory_movement, so
-- that function's rules (counted day, filed reports, lots) hold here unrepeated.
-- The taproom's beer belongs to Weekly count, which records a shortage as sold.
create or replace function public.record_bin_count(p_brewery uuid, p_bin uuid, p_counted_on date, p_lines jsonb, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_replay jsonb; v_bin public.bins; v_line record; v_now numeric; v_adjusted integer := 0;
  v_problem text; v_problems text[] := '{}'; v_stock_changed boolean := false;
begin
  perform private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'record_bin_count', p_request_id,
    jsonb_build_object('bin', p_bin, 'counted_on', p_counted_on, 'lines', p_lines));
  if v_replay is not null then return v_replay; end if;
  if jsonb_array_length(p_lines) = 0 then raise exception 'a count needs at least one beer'; end if;
  if (select count(*) <> count(distinct (value->>'sku_id', value->>'lot_id')) from jsonb_array_elements(p_lines)) then
    raise exception 'count each beer and lot once';
  end if;

  -- Cellar first, then the ledger, as every other writer does. The first holds
  -- packaging runs still, the second holds stock still, until this count saves.
  perform private.lock_cellar_workflow(p_brewery);
  perform private.lock_ledger(p_brewery, 'inventory_movements');
  select * into v_bin from public.bins where id = p_bin and brewery_id = p_brewery;
  if not found then raise exception 'bin not found'; end if;
  if exists (select 1 from public.locations where id = v_bin.location_id and 'taproom' = any(uses))
    and (v_bin.for_taproom or not exists (select 1 from public.bins where location_id = v_bin.location_id and for_taproom)) then
    raise exception 'This bin holds the taproom''s beer. Use Weekly count.';
  end if;

  for v_line in
    select line.*, sku.name, sku.active, sku.brand_id, row_number() over () as line_no
    from jsonb_to_recordset(p_lines) as line(sku_id uuid, lot_id uuid, qty_before numeric, qty numeric)
    left join public.skus sku on sku.id = line.sku_id and sku.brewery_id = p_brewery
  loop
    if v_line.name is null then raise exception 'SKU not found'; end if;
    if v_line.qty is null or v_line.qty < 0 or v_line.qty <> trunc(v_line.qty) then
      raise exception 'count whole packages, zero or more';
    end if;
    v_now := private.bin_stock_on_hand(p_brewery, p_bin, v_line.sku_id, null, null, null, v_line.lot_id);
    -- The first thing wrong with this beer. The count is refused once, after the loop, naming every beer's.
    if v_now is distinct from v_line.qty_before then
      v_stock_changed := true;
      v_problem := format('Stock changed while you counted: %s is now %s. Count each beer that changed again.',
        v_line.name, pg_catalog.trim_scale(v_now));
    -- Orders can ship part cases. A whole-package count of what is left would round it.
    elsif v_now <> trunc(v_now) then
      v_problem := format('MGR has %s of %s, and this sheet counts whole packages. Leave it blank and enter any difference with Record movement.',
        pg_catalog.trim_scale(v_now), v_line.name);
    else
      v_problem := private.beer_count_block(p_brewery, p_bin, v_line.sku_id, v_line.brand_id, v_line.name);
      -- The difference is measured from stock now, so it fits an earlier day only if nothing moved since.
      if v_problem is null and exists (select 1 from public.inventory_movements where brewery_id = p_brewery and bin_id = p_bin
        and sku_id = v_line.sku_id and lot_id is not distinct from v_line.lot_id and occurred_on > p_counted_on) then
        v_problem := format('%s moved after %s, so this count cannot be dated that day. Leave it blank and enter its difference with Record movement.', v_line.name, p_counted_on);
      end if;
      if v_problem is null and v_line.qty <> v_now and not v_line.active then
        v_problem := format('%s is retired, so its stock cannot change. Restore it in Catalog, or leave it blank.', v_line.name);
      end if;
    end if;
    -- Lots of one beer can share a problem. Say it once.
    if v_problem is not null and v_problem <> all (v_problems) then v_problems := v_problems || v_problem; end if;
    -- Once refused, nothing more is posted; the raise below undoes what already was.
    continue when v_line.qty = v_now or cardinality(v_problems) > 0;
    -- record_inventory_movement wants a different request id for each adjustment, so make one per line from this count's.
    perform public.record_inventory_movement(p_brewery, v_line.sku_id, v_bin.location_id, p_bin, v_line.qty - v_now, 'adjustment',
      null, null, 'Bin count', private.import_request_id(p_request_id, 'bin-count:' || v_line.line_no), v_line.lot_id, p_counted_on => p_counted_on);
    v_adjusted := v_adjusted + 1;
  end loop;
  if v_stock_changed then
    raise exception '%', array_to_string(v_problems, ' ') using errcode = 'MG409';
  elsif cardinality(v_problems) > 0 then
    raise exception '%', array_to_string(v_problems, ' ');
  end if;
  return private.complete_command_request(p_request_id, jsonb_build_object('counted', jsonb_array_length(p_lines), 'adjusted', v_adjusted));
end $$;

-- record_bin_count was its only caller.
drop function private.assert_beer_countable(uuid, uuid, uuid, uuid, text);

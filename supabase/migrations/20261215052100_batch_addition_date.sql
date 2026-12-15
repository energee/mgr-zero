-- record_batch_addition takes the day the material went in (p_on), so fruit or
-- a dry hop added last week can be recorded today with its real date.
-- p_on is the brewery-local day; null means now. A past day is stamped at the
-- end of that day, as a backdated cellar transfer is. The day cannot be in the
-- future or before the day the tank took the beer. An earlier day is also
-- refused inside a filed report's period, and on or before the day beer last
-- left the tank by transfer or packaging.
-- Only batch_additions.at carries the day. The consumption movement keeps the
-- moment it was recorded, because the stock ledger is append-only.
-- The body is otherwise the one in 20261104010440_brewery_ledger_locks.sql.
drop function public.record_batch_addition(uuid, uuid, uuid, public.ingredient_stage, uuid, numeric, text, uuid);

create function public.record_batch_addition(
  p_brewery uuid, p_occupancy uuid, p_material uuid, p_stage public.ingredient_stage,
  p_lot uuid, p_qty numeric, p_note text, p_request_id uuid, p_on date default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; v_occ public.vessel_occupancies; v_mat public.materials;
  v_bin record; v_movement uuid; v_row public.batch_additions;
  v_tz text; v_today date; v_at timestamptz := now();
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  -- strip_nulls: a request without p_on keeps the identity it had before p_on existed.
  v_replay := private.claim_command_request(p_brewery, 'record_batch_addition', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'occupancy', p_occupancy, 'material', p_material,
      'stage', p_stage, 'lot', p_lot, 'qty', p_qty, 'note', p_note)
      || jsonb_strip_nulls(jsonb_build_object('on', p_on)));
  if v_replay is not null then return v_replay; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'quantity must be positive'; end if;
  if p_qty <> round(p_qty, 4) then raise exception 'material quantities require at most four decimals'; end if;

  perform private.lock_cellar_workflow(p_brewery);
  -- The stock check below must see every other material writer's drain; they
  -- all check under this table lock, which the cellar advisory lock does not block.
  perform private.lock_ledger(p_brewery, 'material_movements');
  perform private.assert_open_occupancy(p_brewery, p_occupancy);
  select * into v_occ from public.vessel_occupancies where id = p_occupancy and brewery_id = p_brewery;

  select timezone into v_tz from public.breweries where id = p_brewery;
  v_today := (v_at at time zone v_tz)::date;
  if p_on > v_today then raise exception 'an addition cannot be dated in the future'; end if;
  if p_on < (v_occ.started_at at time zone v_tz)::date then
    raise exception 'an addition cannot be dated before the tank held this beer';
  end if;
  if p_on < v_today then
    -- As for a backdated transfer: a report filed through that day or later would no longer match.
    if exists (select 1 from public.report_filings
      where brewery_id = p_brewery and filed_at is not null and period_end >= p_on) then
      raise exception 'a report is filed for a period ending on or after %', p_on;
    end if;
    v_at := (p_on + 1)::timestamp at time zone v_tz - interval '1 microsecond';
    -- Lot trace gives beer that left the tank every ingredient dated up to its transfer or its
    -- run's close (private.lot_ingredients). An addition dated on or before that day would join
    -- beer that had already gone. Days are compared, not instants: a live transfer keeps its
    -- real time, which is earlier than the end of its day where this addition is stamped.
    if exists (select 1 from public.transfers
        where from_occupancy_id = p_occupancy and (at at time zone v_tz)::date >= p_on)
      or exists (select 1 from public.packaging_runs
        where occupancy_id = p_occupancy and (closed_at at time zone v_tz)::date >= p_on) then
      raise exception 'beer left that tank on or after %; date the addition after it', p_on;
    end if;
  end if;

  select * into v_mat from public.materials where id = p_material and brewery_id = p_brewery;
  if v_mat.id is null then raise exception 'material not found'; end if;
  -- enforce_material_lot on the movement also refuses this; the message here is the one the sheet shows.
  if v_mat.lot_tracked and p_lot is null then raise exception 'choose a lot: % is lot-tracked', v_mat.name; end if;

  -- The bin with the most of this material (and lot) on hand; refuse to drain
  -- more than it holds so a typo never drives a bin negative.
  select location_id, bin_id, qty into v_bin from public.material_lot_bin_on_hand
  where brewery_id = p_brewery and material_id = p_material and (p_lot is null or lot_id = p_lot)
  order by qty desc limit 1;
  if v_bin.bin_id is null or v_bin.qty < p_qty then
    raise exception 'only % % of % on hand', coalesce(v_bin.qty, 0), v_mat.base_uom, v_mat.name;
  end if;

  insert into public.material_movements (brewery_id, material_id, location_id, bin_id, lot_id, qty, type, note, created_by)
  values (p_brewery, p_material, v_bin.location_id, v_bin.bin_id, p_lot, -p_qty, 'consumption', p_note, v_actor)
  returning id into v_movement;
  insert into public.batch_additions (brewery_id, batch_id, occupancy_id, stage, at, movement_id)
  values (p_brewery, v_occ.batch_id, p_occupancy, p_stage, v_at, v_movement) returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.record_batch_addition(uuid, uuid, uuid, public.ingredient_stage, uuid, numeric, text, uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.record_batch_addition(uuid, uuid, uuid, public.ingredient_stage, uuid, numeric, text, uuid, date) to authenticated;

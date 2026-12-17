-- A purchase price may carry a fraction of a cent (docs/plans/label-orders.md).
-- Labels are bought at 8.25 cents each, and purchase_order_lines.unit_cost_cents
-- and materials.purchase_unit_cost_cents were int, so the price could not be
-- stored. Both widen to numeric, still in cents, as
-- material_movements.unit_cost_cents did in 20260924180000_receipt_cost_precision.sql.
-- receipt_lines.purchase_unit_cost_cents is already numeric; contract prices
-- (material_contracts.unit_cost_cents) stay int.
--
-- Bounded: as int, each column refused a fraction, NaN, Infinity and anything
-- past 2147483647. Each column's existing check (>= 0) is replaced under the
-- same name by one that keeps that range and allows at most four decimals,
-- the rule a typed receipt cost follows. So a receipt that inherits a line
-- price always gets one a typed cost could be. NULL stays allowed.
--
-- What else changes, and only that:
-- - material_unit_costs reads materials.purchase_unit_cost_cents and
--   recipe_version_costs reads material_unit_costs (pg_depend lists no other
--   view), so both are dropped and recreated unchanged from
--   20261128120000_material_unit_costs.sql, with their grants.
-- - private.insert_purchase_order_lines, which create_purchase_order and
--   update_purchase_order both call, cast the line price to int; it now casts
--   to numeric. The two public functions do not read the price themselves.
-- - upsert_material takes the typed price as numeric. A changed parameter type
--   is a new signature, so the int one is dropped and the new one granted as
--   20261128100000_material_price.sql granted it.
-- - receive_purchase_order and correct_purchase_receipt refused a typed cost
--   that was not whole cents. A receipt must take any price an order line can
--   hold, so they now refuse one with more than four decimals instead.

drop view public.recipe_version_costs;
drop view public.material_unit_costs;

alter table public.purchase_order_lines alter column unit_cost_cents type numeric;
alter table public.materials alter column purchase_unit_cost_cents type numeric;

-- See "Bounded" in the header. The upper bound also refuses NaN and Infinity,
-- which Postgres sorts above every number.
alter table public.purchase_order_lines drop constraint purchase_order_lines_unit_cost_cents_check,
  add constraint purchase_order_lines_unit_cost_cents_check
    check (unit_cost_cents >= 0 and unit_cost_cents <= 2147483647 and unit_cost_cents = round(unit_cost_cents, 4));
alter table public.materials drop constraint materials_purchase_unit_cost_cents_check,
  add constraint materials_purchase_unit_cost_cents_check
    check (purchase_unit_cost_cents >= 0 and purchase_unit_cost_cents <= 2147483647 and purchase_unit_cost_cents = round(purchase_unit_cost_cents, 4));

create view public.material_unit_costs with (security_invoker = true) as
  select m.brewery_id, m.id as material_id,
    coalesce(c.unit_cost_cents, m.purchase_unit_cost_cents / m.purchase_uom_factor) as unit_cost_cents,
    c.unit_cost_cents is not null as from_receipt
  from public.materials m
  left join public.material_last_cost c on c.material_id = m.id;

create view public.recipe_version_costs with (security_invoker = true) as
  select ri.recipe_version_id, ri.brewery_id,
    case when bool_and(u.unit_cost_cents is not null)
      then round(sum(ri.per_bbl_qty * u.unit_cost_cents))::bigint end as cost_cents_per_bbl,
    coalesce(array_agg(distinct ri.material_id) filter (where u.unit_cost_cents is null), '{}'::uuid[]) as uncosted_material_ids,
    coalesce(array_agg(distinct ri.material_id) filter (where u.unit_cost_cents is not null and not u.from_receipt), '{}'::uuid[]) as unreceived_material_ids
  from public.recipe_ingredients ri
  join public.material_unit_costs u on u.material_id = ri.material_id
  group by ri.recipe_version_id, ri.brewery_id;

revoke all on public.material_unit_costs, public.recipe_version_costs from public, anon, authenticated;
grant select on public.material_unit_costs, public.recipe_version_costs to authenticated;
grant all on public.material_unit_costs, public.recipe_version_costs to postgres, service_role;

CREATE OR REPLACE FUNCTION private.insert_purchase_order_lines(p_brewery uuid, p_po uuid, p_vendor uuid, p_lines jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare l jsonb; v_contract_price int;
begin
  if jsonb_array_length(p_lines) = 0 then raise exception 'a purchase order needs at least one line'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    -- The composite FK only proves the brewery; a contract drawn down here must be this vendor's, for this material.
    v_contract_price := null;
    if l->>'contract_id' is not null then
      select unit_cost_cents into v_contract_price from public.material_contracts
        where id = (l->>'contract_id')::uuid and brewery_id = p_brewery and vendor_id = p_vendor and material_id = (l->>'material_id')::uuid;
      if not found then raise exception 'contract % is not this vendor''s contract for that material', l->>'contract_id'; end if;
    end if;
    insert into public.purchase_order_lines (brewery_id, po_id, material_id, qty_ordered, unit_cost_cents, contract_id, expected_lot_code)
    values (p_brewery, p_po, (l->>'material_id')::uuid, (l->>'qty_ordered')::numeric,
      coalesce((l->>'unit_cost_cents')::numeric, v_contract_price), (l->>'contract_id')::uuid, l->>'expected_lot_code');
  end loop;
end $function$;

drop function public.upsert_material(uuid,uuid,text,public.material_category,public.uom,public.uom,numeric,boolean,uuid,numeric,boolean,numeric,numeric,uuid,text,integer);

CREATE FUNCTION public.upsert_material(p_brewery uuid, p_material uuid, p_name text, p_category public.material_category, p_base_uom public.uom, p_purchase_uom public.uom, p_purchase_uom_factor numeric, p_lot_tracked boolean, p_default_vendor uuid, p_reorder_point numeric, p_active boolean, p_extract_potential numeric, p_alpha_acid numeric, p_request_id uuid, p_pack_name text DEFAULT NULL::text, p_purchase_unit_cost_cents numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_replay jsonb; v_row public.materials; v_uses text; v_purchase_uses text;
begin
  perform private.assert_staff(p_brewery, array['admin','warehouse','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'upsert_material', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'material', p_material, 'name', p_name, 'category', p_category,
      'base_uom', p_base_uom, 'purchase_uom', p_purchase_uom, 'purchase_uom_factor', p_purchase_uom_factor,
      'lot_tracked', p_lot_tracked, 'default_vendor', p_default_vendor, 'reorder_point', p_reorder_point, 'active', p_active,
      'extract_potential', p_extract_potential, 'alpha_acid', p_alpha_acid)
      -- Only a call that sends a pack word adds it, so a call without one keeps the payload it had before pack
      -- words existed (20261110192920) and a retry that spans that migration still replays.
      || case when p_pack_name is null then '{}'::jsonb else jsonb_build_object('pack_name', p_pack_name) end
      -- The price joins the payload the same way, so a retry that spans this migration still replays.
      || case when p_purchase_unit_cost_cents is null then '{}'::jsonb else jsonb_build_object('purchase_unit_cost_cents', p_purchase_unit_cost_cents) end);
  if v_replay is not null then return v_replay; end if;
  if p_material is null then
    insert into public.materials (brewery_id, name, category, base_uom, purchase_uom, purchase_uom_factor, lot_tracked, default_vendor_id, reorder_point, active, extract_potential, alpha_acid, pack_name, purchase_unit_cost_cents)
    values (p_brewery, p_name, p_category, p_base_uom, p_purchase_uom, coalesce(p_purchase_uom_factor, 1),
            coalesce(p_lot_tracked, false), p_default_vendor, p_reorder_point, coalesce(p_active, true), p_extract_potential, p_alpha_acid, p_pack_name, p_purchase_unit_cost_cents)
    returning * into v_row;
  else
    select * into v_row from public.materials where id = p_material and brewery_id = p_brewery for update;
    if v_row.id is null then raise exception 'material not found'; end if;
    if (v_row.base_uom, v_row.purchase_uom, v_row.purchase_uom_factor) is distinct from (p_base_uom, p_purchase_uom, coalesce(p_purchase_uom_factor, v_row.purchase_uom_factor)) then
      -- One row per use that locks a unit, named as the refusal names it; purchase_units marks the uses
      -- counted in purchase units (the header has the whole table). v_uses lists every use the material
      -- has, v_purchase_uses only those counted in purchase units; each is null when there is none.
      select string_agg(u.what, ', ' order by u.ord), string_agg(u.what, ', ' order by u.ord) filter (where u.purchase_units)
        into v_uses, v_purchase_uses
      from (values
        (1, 'a purchase order',                true,  exists (select 1 from public.purchase_order_lines where brewery_id = p_brewery and material_id = p_material)),
        (2, 'a contract',                      true,  exists (select 1 from public.material_contracts where brewery_id = p_brewery and material_id = p_material)),
        (3, 'a recipe',                        false, exists (select 1 from public.recipe_ingredients where brewery_id = p_brewery and material_id = p_material)),
        (4, 'stock movements',                 false, exists (select 1 from public.material_movements where brewery_id = p_brewery and material_id = p_material)),
        (5, 'a format''s packaging materials', false, exists (select 1 from public.format_bom where brewery_id = p_brewery and material_id = p_material)),
        (6, 'a transfer',                      false, exists (select 1 from public.stock_transfer_lines where brewery_id = p_brewery and material_id = p_material)),
        (7, 'a brew prep pull',                false, exists (select 1 from public.brew_pulls where brewery_id = p_brewery and material_id = p_material))
      ) as u(ord, what, purchase_units, used)
      where u.used;
      if v_row.base_uom is distinct from p_base_uom and v_uses is not null then
        raise exception 'material is in use by %: its base unit cannot change', v_uses;
      end if;
      if (v_row.purchase_uom, v_row.purchase_uom_factor) is distinct from (p_purchase_uom, coalesce(p_purchase_uom_factor, v_row.purchase_uom_factor))
         and v_purchase_uses is not null then
        raise exception 'material is in use by %: its purchase unit and base units per purchase unit cannot change', v_purchase_uses;
      end if;
    end if;
    if not v_row.lot_tracked and p_lot_tracked
       -- per bin: unlotted amounts in different bins must not cancel out
       and exists (select 1 from public.material_movements
                   where brewery_id = p_brewery and material_id = p_material and lot_id is null
                   group by bin_id having sum(qty) <> 0) then
      raise exception 'material has stock without a lot: count it to zero before turning on lot tracking';
    end if;
    update public.materials set name = p_name, category = p_category, base_uom = p_base_uom, purchase_uom = p_purchase_uom,
      purchase_uom_factor = coalesce(p_purchase_uom_factor, purchase_uom_factor), lot_tracked = coalesce(p_lot_tracked, lot_tracked),
      default_vendor_id = p_default_vendor, reorder_point = coalesce(p_reorder_point, reorder_point), active = coalesce(p_active, active),
      extract_potential = coalesce(p_extract_potential, extract_potential),
      alpha_acid = coalesce(p_alpha_acid, alpha_acid),
      pack_name = coalesce(p_pack_name, pack_name),
      purchase_unit_cost_cents = coalesce(p_purchase_unit_cost_cents, purchase_unit_cost_cents)
    where id = p_material returning * into v_row;
  end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $function$;

revoke all on function public.upsert_material(uuid,uuid,text,public.material_category,public.uom,public.uom,numeric,boolean,uuid,numeric,boolean,numeric,numeric,uuid,text,numeric) from public, anon, authenticated;
grant execute on function public.upsert_material(uuid,uuid,text,public.material_category,public.uom,public.uom,numeric,boolean,uuid,numeric,boolean,numeric,numeric,uuid,text,numeric) to authenticated;

CREATE OR REPLACE FUNCTION public.receive_purchase_order(p_brewery uuid, p_po uuid, p_location uuid, p_bin uuid, p_received_on date, p_lines jsonb, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid; v_replay jsonb; v_po public.purchase_orders; v_receipt_id uuid; v_received_on date; l jsonb;
  v_line public.purchase_order_lines; v_mat public.materials; v_counted numeric; v_expected numeric;
  v_lot uuid; v_movement uuid; v_cost numeric;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'receive_purchase_order', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'po', p_po, 'location', p_location, 'bin', p_bin, 'received_on', p_received_on, 'lines', p_lines));
  if v_replay is not null then return v_replay; end if;
  v_po := private.lock_purchase_order(p_brewery, p_po, array['sent','partially_received']::public.po_status[]);
  if jsonb_array_length(p_lines) = 0 then raise exception 'a receipt needs at least one counted line'; end if;
  insert into public.receipts (brewery_id, po_id, received_on, received_by, location_id, bin_id)
  values (p_brewery, p_po, coalesce(p_received_on, private.brewery_today(p_brewery)), v_actor, p_location, p_bin)
    returning id, received_on into v_receipt_id, v_received_on;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into v_line from public.purchase_order_lines where id = (l->>'po_line_id')::uuid and po_id = p_po;
    if v_line.id is null then raise exception 'line % is not on this purchase order', l->>'po_line_id'; end if;
    v_cost := (l->>'unit_cost_cents')::numeric;
    if v_cost is not null and (v_cost::text in ('NaN','Infinity','-Infinity') or v_cost<0 or v_cost>2147483647 or v_cost<>round(v_cost,4)) then
      raise exception 'unit cost must be cents from 0 to 2147483647 with at most four decimals';
    end if;
    v_cost := coalesce(v_cost,v_line.unit_cost_cents);
    select * into v_mat from public.materials where id = v_line.material_id;
    v_counted := (l->>'qty_counted')::numeric;
    if v_counted is null or v_counted::text in ('NaN','Infinity','-Infinity') or v_counted<0 or v_counted<>round(v_counted,4) then
      raise exception 'counted quantities must be finite, nonnegative, and have at most four decimals';
    end if;
    if v_counted*v_mat.purchase_uom_factor<>round(v_counted*v_mat.purchase_uom_factor,4) then
      raise exception 'counted quantity is too precise for the base unit';
    end if;
    select qty_open into v_expected from public.po_open_balances where po_line_id = v_line.id;
    v_lot := null; v_movement := null;
    if v_mat.lot_tracked and v_counted > 0 then  -- #453: a zero count needs no lot
      if nullif(trim(l->>'lot_code'), '') is null then raise exception '% is lot-tracked: a lot code is required', v_mat.name; end if;
      insert into public.material_lots (brewery_id, material_id, lot_code, vendor_id, received_on, best_by, crop_year)
      values (p_brewery, v_mat.id, trim(l->>'lot_code'), v_po.vendor_id, v_received_on, (l->>'best_by')::date, (l->>'crop_year')::smallint)
      -- ponytail: exact (trimmed) lot-code match; case/punctuation normalization needs a generated column carrying the unique
      -- A later receipt of the same lot fills a missing best-by or crop year and never clears one.
      on conflict (material_id, lot_code) do update set best_by = coalesce(excluded.best_by, public.material_lots.best_by),
        crop_year = coalesce(public.material_lots.crop_year, excluded.crop_year)
      returning id into v_lot;
    end if;
    if v_counted > 0 then
      -- Cost per base unit, unrounded (#495): the purchase-unit price over the factor.
      insert into public.material_movements (brewery_id, material_id, location_id, bin_id, lot_id, qty, type, unit_cost_cents, created_by)
      values (p_brewery, v_mat.id, p_location, p_bin, v_lot, v_counted * v_mat.purchase_uom_factor, 'receipt',
              v_cost / v_mat.purchase_uom_factor, v_actor)
      returning id into v_movement;
    end if;
    insert into public.receipt_lines (brewery_id, receipt_id, po_line_id, qty_expected, qty_counted, lot_id, movement_id,
      material_id, material_name, base_uom, purchase_uom, purchase_uom_factor, purchase_unit_cost_cents,
      lot_code, lot_received_on, lot_best_by, cost_recorded_at, cost_order_id)
    select p_brewery, v_receipt_id, v_line.id, v_expected, v_counted, v_lot, v_movement,
      v_mat.id, v_mat.name, v_mat.base_uom, v_mat.purchase_uom, v_mat.purchase_uom_factor, v_cost,
      ml.lot_code, ml.received_on, ml.best_by, now(), v_receipt_id
    from (select 1) singleton left join public.material_lots ml on ml.id=v_lot;
  end loop;
  select * into v_po from public.purchase_orders where id = p_po;
  return private.complete_command_request(p_request_id, jsonb_build_object('receipt_id', v_receipt_id, 'po_id', p_po, 'status', v_po.status));
end $function$;

CREATE OR REPLACE FUNCTION public.correct_purchase_receipt(p_brewery uuid, p_receipt uuid, p_reason text, p_lines jsonb, p_request_id uuid, p_location uuid DEFAULT NULL::uuid, p_bin uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid; v_replay jsonb; v_payload jsonb; v_original public.receipts; v_po public.purchase_orders;
  v_old public.receipt_lines; v_source public.material_movements; v_material public.materials;
  v_lot public.material_lots; v_new_receipt uuid; v_movement uuid; v_chain uuid[];
  v_input jsonb; v_qty numeric; v_factor numeric; v_cost numeric; v_expected numeric;
  v_location uuid; v_bin uuid; v_material_id uuid; v_lot_id uuid; v_best_by date;
  v_code text; v_status public.po_status; v_reason text := trim(p_reason); v_po_id uuid;
begin
  v_actor := private.assert_staff(p_brewery,array['admin','warehouse']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery',p_brewery,'receipt',p_receipt,'reason',p_reason,'lines',p_lines);
  if p_location is not null or p_bin is not null then
    v_payload := v_payload || jsonb_build_object('location',p_location,'bin',p_bin);
  end if;
  v_replay := private.claim_command_request(p_brewery,'correct_purchase_receipt',p_request_id,v_payload);
  if v_replay is not null then return v_replay; end if;
  if nullif(v_reason,'') is null then raise exception 'a correction reason is required'; end if;
  select po_id into v_po_id from public.receipts where id=p_receipt and brewery_id=p_brewery;
  if v_po_id is null then raise exception 'receipt not found'; end if;
  v_po := private.lock_purchase_order(p_brewery,v_po_id,array['sent','partially_received','received']::public.po_status[]);
  -- One locked read after the PO lock (lock order unchanged) supplies the receipt.
  select * into v_original from public.receipts where id=p_receipt for update;
  if exists (select 1 from public.receipts where corrects_receipt_id=p_receipt) then
    raise exception 'receipt already corrected; reload its latest revision';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)=0 then
    raise exception 'a correction must include every original receipt line';
  end if;
  if (select count(*) <> count(distinct (l->>'po_line_id')::uuid) from jsonb_array_elements(p_lines) l)
    or jsonb_array_length(p_lines) <> (select count(*) from public.receipt_lines where receipt_id=p_receipt)
    or exists (select 1 from jsonb_array_elements(p_lines) l where not exists (
      select 1 from public.receipt_lines where receipt_id=p_receipt and po_line_id=(l->>'po_line_id')::uuid
    )) then raise exception 'a correction must name each original receipt line exactly once'; end if;

  -- ponytail: table locks serialize receipt corrections with receiving and
  -- material writers; use bucket locks only if correction throughput requires it.
  perform private.lock_tables_or_busy(array[
    'public.material_lots in share row exclusive mode',
    'public.material_movements in share row exclusive mode'
  ],'material stock is busy; reload and retry the receipt correction');
  with recursive ancestors as (
    select id,corrects_receipt_id from public.receipts where id=p_receipt
    union all
    select r.id,r.corrects_receipt_id from public.receipts r join ancestors a on r.id=a.corrects_receipt_id
  ) select array_agg(id) into v_chain from ancestors;

  -- Resolve historical location only from the receipt's own stock facts.
  select m.location_id,m.bin_id into v_location,v_bin
    from public.receipt_lines rl join public.material_movements m on m.id=rl.movement_id
    where rl.receipt_id=p_receipt order by rl.id limit 1;
  v_location := coalesce(v_original.location_id,v_location);
  v_bin := coalesce(v_original.bin_id,v_bin);
  v_location := coalesce(p_location,v_location);
  v_bin := coalesce(p_bin,v_bin);
  if v_location is null or v_bin is null then
    raise exception 'historical receipt has no frozen receiving location; correction is unavailable';
  end if;
  if not exists(select 1 from public.bins where id=v_bin and location_id=v_location and brewery_id=p_brewery) then
    raise exception 'choose a receiving bin in this brewery location';
  end if;
  insert into public.receipts(brewery_id,po_id,received_on,received_by,corrects_receipt_id,correction_reason,location_id,bin_id)
    values(p_brewery,v_po.id,v_original.received_on,v_actor,p_receipt,v_reason,v_location,v_bin)
    returning id into v_new_receipt;

  for v_input in select * from jsonb_array_elements(p_lines) loop
    select * into strict v_old from public.receipt_lines
      where receipt_id=p_receipt and po_line_id=(v_input->>'po_line_id')::uuid;
    select * into v_source from public.material_movements where id=v_old.movement_id;
    select coalesce(v_old.material_id,material_id) into v_material_id
      from public.purchase_order_lines where id=v_old.po_line_id;
    select * into v_material from public.materials where id=v_material_id and brewery_id=p_brewery;
    v_qty := (v_input->>'qty_counted')::numeric;
    if v_qty is null or v_qty::text in ('NaN','Infinity','-Infinity') or v_qty<0 or v_qty<>round(v_qty,4) then
      raise exception 'counted quantities must be finite, nonnegative, and have at most four decimals';
    end if;
    v_factor := v_old.purchase_uom_factor;
    if v_factor is null and v_old.qty_counted>0 and v_source.qty>0 then
      v_factor := round(v_source.qty/v_old.qty_counted,6);
      if v_factor*v_old.qty_counted<>v_source.qty then
        raise exception 'historical receipt conversion is ambiguous; correction is unavailable';
      end if;
    end if;
    if v_factor is null or v_factor<=0 then
      raise exception 'historical receipt has no frozen purchase-unit conversion; correction is unavailable';
    end if;
    if v_qty*v_factor<>round(v_qty*v_factor,4) then
      raise exception 'corrected quantity is too precise for the frozen base unit';
    end if;
    v_cost := (v_input->>'unit_cost_cents')::numeric;
    if v_cost is not null and (v_cost::text in ('NaN','Infinity','-Infinity') or v_cost<0 or v_cost>2147483647 or v_cost<>round(v_cost,4)) then
      raise exception 'unit cost must be cents from 0 to 2147483647 with at most four decimals';
    end if;
    v_cost := coalesce(v_cost,v_old.purchase_unit_cost_cents,v_source.unit_cost_cents*v_factor);
    v_lot_id := null;
    if v_material.lot_tracked and v_qty>0 then
      v_code := nullif(trim(v_input->>'lot_code'),'');
      v_best_by := (v_input->>'best_by')::date;
      if v_code is null then raise exception '% requires the actual lot code',v_material.name; end if;
      select * into v_lot from public.material_lots where material_id=v_material_id and lot_code=v_code;
      if v_lot.id is not null then
        if v_lot.best_by is distinct from v_best_by then
          if exists (select 1 from public.receipt_lines rl where rl.lot_id=v_lot.id and not (rl.receipt_id=any(v_chain)))
            or exists (select 1 from public.material_movements m where m.brewery_id=p_brewery and m.material_id=v_material_id and m.lot_id=v_lot.id and
              (m.qty<0 and m.compensates_id is null or m.type<>'receipt' and m.compensates_id is null))
            or not exists (select 1 from public.receipt_lines rl where rl.lot_id=v_lot.id and rl.receipt_id=any(v_chain)) then
            raise exception 'shared or used lot has different best-by facts; select the actual matching lot';
          end if;
          update public.material_lots set best_by=v_best_by where id=v_lot.id;
        end if;
        v_lot_id := v_lot.id;
      else
        insert into public.material_lots(brewery_id,material_id,lot_code,vendor_id,received_on,best_by)
          values(p_brewery,v_material_id,v_code,v_po.vendor_id,v_original.received_on,v_best_by)
          returning id into v_lot_id;
      end if;
    elsif not v_material.lot_tracked and nullif(trim(v_input->>'lot_code'),'') is not null then
      raise exception 'untracked material cannot name a lot';
    end if;
    -- Moving away from a used shared lot would also rewrite its provenance.
    if v_old.lot_id is not null and v_old.lot_id is distinct from v_lot_id and exists (
      select 1 from public.material_movements m where m.brewery_id=p_brewery and m.material_id=v_material_id and m.lot_id=v_old.lot_id and m.qty<0 and m.compensates_id is null
    ) then raise exception 'original lot has downstream use; its receipt facts cannot be corrected'; end if;

    if v_source.id is not null then
      insert into public.material_movements(brewery_id,material_id,location_id,bin_id,lot_id,qty,type,unit_cost_cents,compensates_id,note,created_by)
        values(p_brewery,v_source.material_id,v_source.location_id,v_source.bin_id,v_source.lot_id,-v_source.qty,
          'adjustment',v_source.unit_cost_cents,v_source.id,v_reason,v_actor);
    end if;
    v_movement := null;
    if v_qty>0 then
      insert into public.material_movements(brewery_id,material_id,location_id,bin_id,lot_id,qty,type,unit_cost_cents,note,created_by)
        values(p_brewery,v_material_id,v_location,v_bin,v_lot_id,v_qty*v_factor,'receipt',v_cost/v_factor,v_reason,v_actor)
        returning id into v_movement;
    end if;
    if exists (select 1 from public.material_movements m where m.brewery_id=p_brewery and m.material_id=v_material_id
        and ((m.location_id=v_location and m.bin_id=v_bin)
          or (m.location_id=v_source.location_id and m.bin_id=v_source.bin_id))
        and (m.lot_id is not distinct from v_source.lot_id or m.lot_id is not distinct from v_lot_id)
      group by m.location_id,m.bin_id,m.lot_id having sum(m.qty)<0) then
      raise exception 'receipt correction would leave negative material stock';
    end if;
    select greatest(qty_ordered-qty_received,0) into v_expected
      from public.po_open_balances where po_line_id=v_old.po_line_id;
    insert into public.receipt_lines(brewery_id,receipt_id,po_line_id,qty_expected,qty_counted,lot_id,movement_id,
      material_id,material_name,base_uom,purchase_uom,purchase_uom_factor,purchase_unit_cost_cents,
      lot_code,lot_received_on,lot_best_by,cost_recorded_at,cost_order_id)
    select p_brewery,v_new_receipt,v_old.po_line_id,v_expected,v_qty,v_lot_id,v_movement,
      v_material_id,coalesce(v_old.material_name,v_material.name),coalesce(v_old.base_uom,v_material.base_uom),
      coalesce(v_old.purchase_uom,v_material.purchase_uom),v_factor,v_cost,
      ml.lot_code,ml.received_on,ml.best_by,
      coalesce(v_old.cost_recorded_at,v_source.created_at,v_original.created_at),coalesce(v_old.cost_order_id,v_original.id)
    from (select 1) singleton left join public.material_lots ml on ml.id=v_lot_id;
  end loop;
  v_status := private.po_receipt_status(v_po.id);
  update public.purchase_orders set status=v_status where id=v_po.id;
  return private.complete_command_request(p_request_id,jsonb_build_object('receipt_id',v_new_receipt,'po_id',v_po.id,'status',v_status));
end $function$;

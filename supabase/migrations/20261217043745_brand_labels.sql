-- Label items (docs/plans/label-orders.md). A brewery names one label
-- vendor and one label price, typed in whole cents per 1,000 labels. Each brand
-- gets its own label material, "Label · <brand name>", the first time it has a
-- can on an open packaging run while a label vendor is set. Label items already
-- made stay when the vendor is cleared or changed.
--
-- What changes, and only that:
-- - breweries gains label_vendor_id, label_price_per_1000_cents and the
--   optional quantity break (label_break_qty, label_break_price_per_1000_cents,
--   both or neither); brands gains label_material_id. Both foreign keys use
--   the composite form breweries.portal_fulfillment_location_id uses
--   (00001_baseline.sql).
-- - private.ensure_brand_label makes or returns a brand's label material.
-- - private.replace_packaging_run_outputs calls it for each can output.
-- - set_brewery_operating_defaults gains the label values, p_set_label and
--   the two break values; a new label price reaches label items still at the
--   old one, and a new label vendor reaches label items still at the old
--   vendor.
-- - public.sku_packaging_materials: a SKU's format_bom rows plus its label.
--   packaging_material_plan, material_requirements (gaining label), close and
--   output-correction cost read it; lock_packaging_materials also locks brands;
--   draft_purchase_order_from_requirements skips a label with reason label.
-- - public.label_needs: per packaging date and labelled beer, the labels
--   needed and how many are left to order.
-- - public.draft_label_order: one packaging date's labels as a draft order to
--   the label vendor, at the label price or the quantity break.
-- - public.track_brand_labels: a beer's label item on request, for a beer
--   that is never on the packaging schedule.
-- - get_packaging_material_plan gives a label no short, so the schedule sheet,
--   like the run list, leaves label shortages to the Labels list.

alter table public.breweries
  add column label_vendor_id uuid,
  add column label_price_per_1000_cents integer check (label_price_per_1000_cents >= 0),
  add column label_break_qty integer check (label_break_qty > 0),
  add column label_break_price_per_1000_cents integer check (label_break_price_per_1000_cents >= 0),
  add check ((label_break_qty is null) = (label_break_price_per_1000_cents is null)),
  add foreign key (label_vendor_id, id) references public.vendors (id, brewery_id);
alter table public.brands
  add column label_material_id uuid unique,
  add foreign key (label_material_id, brewery_id) references public.materials (id, brewery_id);

-- Returns the brand's label material, even after the label vendor is cleared,
-- and makes one on first use. Without a label vendor it makes none: it returns
-- null and writes nothing. The price per label is the price per 1,000 over
-- 1000.0 (integer division would drop 8.25 to 8); a whole-cent setting gives at
-- most three decimals, inside the four-decimal rule on
-- materials.purchase_unit_cost_cents. The brand row is locked so two callers
-- cannot both make one.
create function private.ensure_brand_label(p_brewery uuid, p_brand uuid) returns uuid
language plpgsql set search_path = '' as $$
declare v_vendor uuid; v_price integer; v_brand public.brands; v_label uuid; v_name text;
begin
  select * into v_brand from public.brands where id = p_brand and brewery_id = p_brewery for no key update;
  if v_brand.id is null then raise exception 'brand not found'; end if;
  if v_brand.label_material_id is not null then return v_brand.label_material_id; end if;
  select label_vendor_id, label_price_per_1000_cents into v_vendor, v_price
  from public.breweries where id = p_brewery;
  if v_vendor is null then return null; end if;
  -- The name is display only (a label order prints the brand's own name), so a
  -- taken name, such as a renamed brand's old label, must never stop a run
  -- from being scheduled: add the start of the brand's id instead.
  v_name := 'Label · ' || v_brand.name;
  if exists (select 1 from public.materials where brewery_id = p_brewery and name = v_name) then
    v_name := v_name || ' · ' || left(p_brand::text, 8);
  end if;
  insert into public.materials (brewery_id, name, category, base_uom, purchase_uom, purchase_uom_factor,
    default_vendor_id, purchase_unit_cost_cents)
  values (p_brewery, v_name, 'packaging', 'each', 'each', 1, v_vendor, v_price / 1000.0)
  returning id into v_label;
  update public.brands set label_material_id = v_label where id = p_brand;
  return v_label;
end $$;
revoke all on function private.ensure_brand_label(uuid, uuid) from public, anon, authenticated, service_role;

-- Copied from: 20261026130001_packaging_plan_whole_kegs.sql; only the label
-- call for a can output is new. The signature is the same, so create or
-- replace keeps its grants.
create or replace function private.replace_packaging_run_outputs(
  p_brewery uuid, p_run uuid, p_brand uuid, p_outputs jsonb
) returns void language plpgsql set search_path = '' as $$
declare v_line jsonb; v_sku_brand uuid; v_package_type public.package_type; v_qty numeric;
begin
  if p_outputs is null then return; end if;
  perform private.assert_one_line_per_sku(p_outputs);
  delete from public.packaging_run_outputs where run_id = p_run;
  for v_line in select * from jsonb_array_elements(p_outputs) loop
    select s.brand_id, f.package_type into v_sku_brand, v_package_type
    from public.skus s join public.formats f on f.id = s.format_id and f.brewery_id = s.brewery_id
    where s.id = (v_line->>'sku_id')::uuid and s.brewery_id = p_brewery;
    if v_sku_brand is null then raise exception 'sku not found'; end if;
    if v_sku_brand <> p_brand then
      raise exception 'sku % is not a package of this run''s brand', v_line->>'sku_id';
    end if;
    v_qty := (v_line->>'qty_planned')::numeric;
    if v_package_type = 'keg' and (v_qty::text in ('NaN', 'Infinity', '-Infinity') or v_qty <> trunc(v_qty)) then
      raise exception 'Enter a whole number of kegs.';
    end if;
    if v_package_type = 'can' then
      perform private.ensure_brand_label(p_brewery, p_brand);
    end if;
    insert into public.packaging_run_outputs (brewery_id, run_id, sku_id, qty_planned)
    values (p_brewery, p_run, (v_line->>'sku_id')::uuid, v_qty);
  end loop;
end $$;

-- Copied from: 20261017143500_projected_packaging_demand.sql; the five label
-- parameters are new. The label values (vendor, price and the quantity break)
-- are written together and only when p_set_label is true, so a null vendor can
-- mean "None" and two null break values remove the break; a call without
-- p_set_label keeps all four, and its idempotency payload is the one it had
-- before. A break needs both its values and a price below the label price.
-- Setting the vendor where there was none labels every brand already on an
-- open can run. Saving a different label price moves every label item still
-- at the old price (the same price / 1000.0 ensure_brand_label wrote) to the
-- new one; an item at any other price, such as a hand-typed one, stays. A
-- null old or new price (first price, or the vendor cleared) moves nothing.
-- Saving a different vendor in place of another moves every label item whose
-- default vendor is still the old one to the new one; an item at any other
-- vendor stays, and clearing or first setting the vendor moves none. Saving
-- the label takes the cellar lock schedule_packaging_run,
-- update_packaging_run and track_brand_labels take, so a label item made at
-- the same moment either sees the new vendor and price or is seen by the
-- backfill and the price and vendor moves.
drop function public.set_brewery_operating_defaults(uuid,integer,uuid,integer);
create function public.set_brewery_operating_defaults(
  p_brewery uuid, p_reading_due_hours integer, p_request_id uuid, p_days_to_package integer default null,
  p_label_vendor uuid default null, p_label_price_per_1000_cents integer default null, p_set_label boolean default false,
  p_label_break_qty integer default null, p_label_break_price_per_1000_cents integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_old_vendor uuid; v_old_price integer;
begin
  perform public.assert_chat_admin(p_brewery);
  v_replay := private.claim_command_request(p_brewery, 'set_brewery_operating_defaults', p_request_id,
    jsonb_build_object('hours', p_reading_due_hours)
      || case when p_days_to_package is not null then jsonb_build_object('days_to_package', p_days_to_package) else '{}'::jsonb end
      || case when p_set_label then jsonb_build_object('label_vendor', p_label_vendor,
           'label_price_per_1000_cents', p_label_price_per_1000_cents, 'label_break_qty', p_label_break_qty,
           'label_break_price_per_1000_cents', p_label_break_price_per_1000_cents) else '{}'::jsonb end);
  if v_replay is not null then return v_replay; end if;
  if p_set_label and p_label_vendor is not null and p_label_price_per_1000_cents is null then
    raise exception 'type the label price per 1,000 to set a label vendor';
  end if;
  if p_set_label and (p_label_break_qty is null) <> (p_label_break_price_per_1000_cents is null) then
    raise exception 'type both the break quantity and its price, or neither';
  end if;
  if p_set_label and p_label_break_qty is not null and (p_label_price_per_1000_cents is null
      or p_label_break_price_per_1000_cents >= p_label_price_per_1000_cents) then
    raise exception 'type a break price below the label price';
  end if;
  if p_set_label then
    perform private.lock_cellar_workflow(p_brewery);
  end if;
  select label_vendor_id, label_price_per_1000_cents into v_old_vendor, v_old_price
  from public.breweries where id = p_brewery for no key update;
  update public.breweries set fermentation_reading_due_hours = p_reading_due_hours,
    days_to_package = coalesce(p_days_to_package, days_to_package),
    label_vendor_id = case when p_set_label then p_label_vendor else label_vendor_id end,
    label_price_per_1000_cents = case when p_set_label then p_label_price_per_1000_cents else label_price_per_1000_cents end,
    label_break_qty = case when p_set_label then p_label_break_qty else label_break_qty end,
    label_break_price_per_1000_cents = case when p_set_label then p_label_break_price_per_1000_cents else label_break_price_per_1000_cents end
  where id = p_brewery;
  if p_set_label and v_old_price <> p_label_price_per_1000_cents then
    update public.materials m set purchase_unit_cost_cents = p_label_price_per_1000_cents / 1000.0
    from public.brands b
    where b.brewery_id = p_brewery and b.label_material_id = m.id
      and m.brewery_id = p_brewery and m.purchase_unit_cost_cents = v_old_price / 1000.0;
  end if;
  if p_set_label and v_old_vendor <> p_label_vendor then
    update public.materials m set default_vendor_id = p_label_vendor
    from public.brands b
    where b.brewery_id = p_brewery and b.label_material_id = m.id
      and m.brewery_id = p_brewery and m.default_vendor_id = v_old_vendor;
  end if;
  if p_set_label and p_label_vendor is not null and v_old_vendor is null then
    perform private.ensure_brand_label(p_brewery, open_can.brand_id)
    from (select distinct r.brand_id
          from public.packaging_runs r
          join public.packaging_run_outputs o on o.run_id = r.id
          join public.skus s on s.id = o.sku_id and s.brewery_id = r.brewery_id
          join public.formats f on f.id = s.format_id and f.brewery_id = s.brewery_id
          where r.brewery_id = p_brewery and r.closed_at is null and r.cancelled_at is null
            and f.package_type = 'can') open_can;
  end if;
  return private.complete_command_request(p_request_id, '{"ok":true}');
end $$;
revoke all on function public.set_brewery_operating_defaults(uuid,integer,uuid,integer,uuid,integer,boolean,integer,integer) from public, anon, authenticated, service_role;
grant execute on function public.set_brewery_operating_defaults(uuid,integer,uuid,integer,uuid,integer,boolean,integer,integer) to authenticated;

-- One view for what a SKU consumes. A can SKU of a brand with a label
-- material uses one label per can: the format's units_per_case (24 a Case, 4
-- a Four Pack). A can format with no units_per_case gets no label row. Every
-- reader that works out what a run needs reads this view; repack and the
-- format editor keep format_bom, because a label is not part of a format.
create view public.sku_packaging_materials with (security_invoker = true) as
  select s.brewery_id, s.id as sku_id, b.material_id, b.qty_per_unit
  from public.skus s join public.format_bom b on b.format_id = s.format_id
  union all
  select s.brewery_id, s.id, br.label_material_id, f.units_per_case
  from public.skus s
  join public.formats f on f.id = s.format_id
  join public.brands br on br.id = s.brand_id
  where f.package_type = 'can' and f.units_per_case is not null
    and br.label_material_id is not null;
revoke all on public.sku_packaging_materials from public, anon, authenticated;
grant select on public.sku_packaging_materials to authenticated;
grant all on public.sku_packaging_materials to postgres, service_role;

-- Copied from: 20260928100000_packaging_actuals.sql; only the join from
-- format_bom to sku_packaging_materials changed. The signature is the same,
-- so create or replace keeps its grants.
create or replace function public.packaging_material_plan(p_brewery uuid,p_outputs jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare planned jsonb;
begin
  if current_user='authenticated' and not public.is_staff_of(p_brewery) then raise exception 'permission denied' using errcode='42501'; end if;
  if (select count(*)<>count(distinct (e->>'sku_id')::uuid) from jsonb_array_elements(p_outputs) e) then raise exception 'one planned line per SKU'; end if;
  if exists(select 1 from jsonb_array_elements(p_outputs) e left join public.skus s on s.id=(e->>'sku_id')::uuid and s.brewery_id=p_brewery
    where s.id is null or (e->>'qty_planned')::numeric is null or (e->>'qty_planned')::numeric<0 or (e->>'qty_planned')::numeric::text in ('NaN','Infinity','-Infinity')) then raise exception 'invalid packaging plan output'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('materialId',material_id,'name',name,'unit',base_uom,'lotTracked',lot_tracked,'qty',qty,'bom',bom) order by material_id),'[]'::jsonb) into planned
  from (
    select m.id material_id,m.name,m.base_uom,m.lot_tracked,
      sum(case when m.base_uom='each' then ceil((e->>'qty_planned')::numeric*b.qty_per_unit) else (e->>'qty_planned')::numeric*b.qty_per_unit end) qty,
      jsonb_agg(jsonb_build_object('skuId',s.id,'formatId',s.format_id,'qtyPlanned',(e->>'qty_planned')::numeric,'qtyPerUnit',b.qty_per_unit) order by s.id) bom
    from jsonb_array_elements(p_outputs) e join public.skus s on s.id=(e->>'sku_id')::uuid and s.brewery_id=p_brewery
    join public.sku_packaging_materials b on b.sku_id=s.id and b.brewery_id=p_brewery
    join public.materials m on m.id=b.material_id and m.brewery_id=p_brewery group by m.id
  ) requirements;
  return planned;
end $$;

-- Copied from: 20260928100000_packaging_actuals.sql; only a label's row
-- changed: it keeps its on hand and on order but gets no short, since the
-- Labels list on the Packaging page owns that need (as the run list's
-- shortages leave labels out). The signature is the same, so create or replace
-- keeps its grants.
create or replace function public.get_packaging_material_plan(p_brewery uuid,p_outputs jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare planned jsonb; requirements jsonb;
begin
  perform private.assert_staff_read(p_brewery,array['admin','sales','brewer','warehouse']::public.staff_role[]);
  planned := public.packaging_material_plan(p_brewery,p_outputs);
  select coalesce(jsonb_agg(p||jsonb_build_object('onHand',coalesce(oh.qty,0),'onOrder',coalesce(oo.qty,0))
    ||case when exists(select 1 from public.brands b where b.label_material_id=(p->>'materialId')::uuid) then '{}'::jsonb
      else jsonb_build_object('short',(p->>'qty')::numeric-coalesce(oh.qty,0)-coalesce(oo.qty,0)) end),'[]'::jsonb) into requirements
  from jsonb_array_elements(planned) p left join public.material_on_hand oh on oh.material_id=(p->>'materialId')::uuid
  left join public.material_on_order oo on oo.material_id=(p->>'materialId')::uuid;
  return jsonb_build_object('planned',requirements,'revision',encode(extensions.digest(planned::text,'sha256'),'hex'));
end $$;

-- Copied from: 20261023150000_lock_retry_not_nowait.sql; brands joins the
-- share-mode tables, so a label pointer cannot change during a close.
create or replace function private.lock_packaging_materials() returns void language plpgsql set search_path='' as $$
begin
  perform private.lock_tables_or_busy(array[
    'public.materials,public.skus in exclusive mode',
    'public.format_bom,public.material_lots,public.brands in share mode',
    'public.inventory_movements,public.material_movements in share row exclusive mode'
  ],'Packaging materials are busy. Retry unchanged.');
end $$;

-- Close and output-correction cost: the package's materials now come from
-- sku_packaging_materials, with two rules so a label never erases a can lot's
-- cost. A label is costed only when the run's material record used some
-- (qty_used > 0); a label used costs its source cost, else its typed price per
-- base unit (the material_unit_costs rule). Other materials keep today's rule:
-- one with no source cost leaves the output uncosted. Both functions were last
-- edited by text replacement (20261215052300_historical_volume.sql,
-- 20261215052303_volume_precision.sql), so this replaces only the cost
-- statement's material subquery, the same way, and keeps the rest as live.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text)'::regprocedure);
  v_old text := $old$         from public.format_bom bom
         left join lateral (
           select actual.lot_id from public.packaging_material_actuals actual
           where actual.record_id=v_record and actual.material_id=bom.material_id
           order by actual.qty_used desc,actual.lot_id limit 1
         ) actual_source on true
         cross join lateral (
           select private.material_source_cost(p_brewery,bom.material_id,actual_source.lot_id) as unit_cost_cents
         ) cost
         where bom.brewery_id=p_brewery and bom.format_id=sku.format_id)$old$;
  v_new text := $new$         from public.sku_packaging_materials bom
         left join lateral (
           select actual.lot_id from public.packaging_material_actuals actual
           where actual.record_id=v_record and actual.material_id=bom.material_id
           order by actual.qty_used desc,actual.lot_id limit 1
         ) actual_source on true
         cross join lateral (
           select exists(select 1 from public.brands brand where brand.label_material_id=bom.material_id) as is_label
         ) kind
         cross join lateral (
           select case when kind.is_label
             then coalesce(private.material_source_cost(p_brewery,bom.material_id,actual_source.lot_id),
               (select m.purchase_unit_cost_cents/m.purchase_uom_factor from public.materials m where m.id=bom.material_id))
             else private.material_source_cost(p_brewery,bom.material_id,actual_source.lot_id) end as unit_cost_cents
         ) cost
         where bom.brewery_id=p_brewery and bom.sku_id=sku.id
           and (not kind.is_label or exists(select 1 from public.packaging_material_actuals used
             where used.record_id=v_record and used.material_id=bom.material_id and used.qty_used>0)))$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'close_packaging_run cost did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

do $migration$
declare
  v_definition text := pg_get_functiondef('public.correct_packaging_run_outputs(uuid,uuid,uuid,text,numeric,jsonb,uuid,uuid,uuid)'::regprocedure);
  v_old text := $old$         from public.format_bom bom
         left join lateral (select a.lot_id from public.packaging_material_actuals a
           where a.record_id=current_material_record and a.material_id=bom.material_id order by a.qty_used desc,a.lot_id limit 1) actual_source on true
         cross join lateral (select private.material_source_cost(p_brewery,bom.material_id,actual_source.lot_id) as unit_cost_cents) cost
         where bom.brewery_id=p_brewery and bom.format_id=s.format_id)$old$;
  v_new text := $new$         from public.sku_packaging_materials bom
         left join lateral (select a.lot_id from public.packaging_material_actuals a
           where a.record_id=current_material_record and a.material_id=bom.material_id order by a.qty_used desc,a.lot_id limit 1) actual_source on true
         cross join lateral (select exists(select 1 from public.brands brand where brand.label_material_id=bom.material_id) as is_label) kind
         cross join lateral (select case when kind.is_label
             then coalesce(private.material_source_cost(p_brewery,bom.material_id,actual_source.lot_id),
               (select m.purchase_unit_cost_cents/m.purchase_uom_factor from public.materials m where m.id=bom.material_id))
             else private.material_source_cost(p_brewery,bom.material_id,actual_source.lot_id) end as unit_cost_cents) cost
         where bom.brewery_id=p_brewery and bom.sku_id=s.id
           and (not kind.is_label or exists(select 1 from public.packaging_material_actuals used
             where used.record_id=current_material_record and used.material_id=bom.material_id and used.qty_used>0)))$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'correct_packaging_run_outputs cost did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

-- material_requirements as of 20261216030259_brewery_local_cutoffs.sql; the
-- req part reads sku_packaging_materials instead of format_bom, so a can run
-- needs its brand's label, and the last column, label, says the material is
-- some brand's label, which Planning never drafts.
create or replace view public.material_requirements with (security_invoker = true) as
  with sku_units as (
    select r.brewery_id, o.sku_id, o.qty_planned as units, r.planned_on as needed_by, false as projected
    from public.packaging_runs r join public.packaging_run_outputs o on o.run_id = r.id
    where r.closed_at is null and r.cancelled_at is null
    union all
    select b.brewery_id, b.sku_id, b.units, b.needed_by, true from public.projected_batch_packaging_units b
    union all
    select d.brewery_id, d.sku_id, d.units, d.needed_by, true from public.order_packaging_shortfall_rows() d
  ), req as (
    select b.brewery_id, ri.material_id, sum(ri.per_bbl_qty * b.planned_bbl) as required,
      min(b.planned_on) as needed_by, 0::numeric as projected
    from public.batches b join public.recipe_ingredients ri on ri.recipe_version_id = b.recipe_version_id
    where b.brewed_on is null and b.cancelled_at is null group by 1, 2
    union all
    select q.brewery_id, q.material_id, sum(q.qty), min(q.needed_by), coalesce(sum(q.qty) filter (where q.projected), 0)
    from (
      select u.brewery_id, bom.material_id, u.needed_by, u.projected,
        case when pm.base_uom = 'each' then ceil(u.units * bom.qty_per_unit) else u.units * bom.qty_per_unit end as qty
      from sku_units u
      join public.sku_packaging_materials bom on bom.sku_id = u.sku_id
      join public.materials pm on pm.id = bom.material_id
    ) q group by 1, 2
  ), gap as (
    select req.brewery_id, req.material_id, sum(req.required) as required, min(req.needed_by) as needed_by,
      coalesce(oh.qty, 0) as on_hand, coalesce(oo.qty, 0) as on_order,
      sum(req.required) - coalesce(oh.qty, 0) - coalesce(oo.qty, 0) as short,
      sum(req.projected) as projected
    from req
    left join public.material_on_hand oh on oh.material_id = req.material_id
    left join public.material_on_order oo on oo.material_id = req.material_id
    group by 1, 2, oh.qty, oo.qty
  )
  select gap.brewery_id, gap.material_id, gap.required, gap.needed_by, gap.on_hand, gap.on_order, gap.short,
    m.name as material_name, m.base_uom, m.purchase_uom, m.purchase_uom_factor,
    ceil(greatest(gap.short, 0) / m.purchase_uom_factor) as purchase_units_short,
    coalesce(c.vendor_id, m.default_vendor_id) as vendor_id, v.name as vendor_name, v.lead_time_days,
    public.add_business_days(gap.needed_by, -v.lead_time_days) as buy_by,
    coalesce(public.add_business_days(gap.needed_by, -v.lead_time_days) < (now() at time zone br.timezone)::date, false) as out_of_reach,
    c.contract_id, c.qty_available as contract_qty_available, c.unit_cost_cents as contract_unit_cost_cents,
    gap.projected,
    exists (select 1 from public.brands brand where brand.label_material_id = gap.material_id) as label
  from gap join public.materials m on m.id = gap.material_id
  join public.breweries br on br.id = gap.brewery_id
  left join lateral (
    select cb.contract_id, cb.vendor_id, cb.qty_available, mc.unit_cost_cents
    from public.contract_balances cb join public.material_contracts mc on mc.id = cb.contract_id
    where cb.material_id = gap.material_id and cb.qty_available > 0
      and (mc.starts_on is null or mc.starts_on <= (now() at time zone br.timezone)::date)
      and (mc.ends_on is null or mc.ends_on >= (now() at time zone br.timezone)::date)
    order by mc.ends_on nulls last limit 1
  ) c on true
  left join public.vendors v on v.id = coalesce(c.vendor_id, m.default_vendor_id);


-- Copied from: 00001_baseline.sql (its only definition); a label is skipped
-- with reason label, before the vendor and buy-by checks: labels are ordered
-- from the packaging schedule. The signature is the same, so create or
-- replace keeps its grants.
create or replace function public.draft_purchase_order_from_requirements(p_brewery uuid, p_materials uuid[], p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; r record; v_po uuid; v_last_vendor uuid; v_pos jsonb := '[]'; v_skipped jsonb := '[]';
  v_units numeric; v_contracted numeric;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'draft_purchase_order_from_requirements', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'materials', to_jsonb(p_materials)));
  if v_replay is not null then return v_replay; end if;
  for r in
    select * from public.material_requirements mr
    where mr.brewery_id = p_brewery and mr.material_id = any(p_materials) and mr.short > 0
    order by mr.vendor_id, mr.material_id
  loop
    if r.label then
      v_skipped := v_skipped || jsonb_build_object('materialId', r.material_id, 'reason', 'label');
      continue;
    end if;
    if r.vendor_id is null then
      v_skipped := v_skipped || jsonb_build_object('materialId', r.material_id, 'reason', 'no_vendor');
      continue;
    end if;
    if r.out_of_reach then
      v_skipped := v_skipped || jsonb_build_object('materialId', r.material_id, 'reason', 'out_of_reach');
      continue;
    end if;
    if r.vendor_id is distinct from v_last_vendor then   -- rows arrive grouped by vendor
      insert into public.purchase_orders (brewery_id, vendor_id, note, created_by)
      values (p_brewery, r.vendor_id, 'Drafted from Planning', v_actor) returning id into v_po;
      v_pos := v_pos || to_jsonb(v_po);
      v_last_vendor := r.vendor_id;
    end if;
    v_units := r.purchase_units_short;
    v_contracted := 0;
    if r.contract_id is not null then
      v_contracted := greatest(least(v_units, floor(r.contract_qty_available)), 0);
      if v_contracted > 0 then
        insert into public.purchase_order_lines (brewery_id, po_id, material_id, qty_ordered, unit_cost_cents, contract_id)
        values (p_brewery, v_po, r.material_id, v_contracted, r.contract_unit_cost_cents, r.contract_id);
      end if;
    end if;
    if v_units - v_contracted > 0 then
      insert into public.purchase_order_lines (brewery_id, po_id, material_id, qty_ordered)
      values (p_brewery, v_po, r.material_id, v_units - v_contracted);
    end if;
  end loop;
  return private.complete_command_request(p_request_id, jsonb_build_object('purchaseOrderIds', v_pos, 'skipped', v_skipped));
end $$;

-- What each packaging date needs in labels, one row per date and labelled
-- beer with a can on an open run that day.
-- - qty_needed is the labels the date's runs plan, from
--   packaging_run_requirements (packaging_material_plan). It is null, never
--   zero, when a can format on the date has no units_per_case: the count is
--   then unknown, and a sum that skipped it would understate.
-- - qty_through adds the earlier dates, so stock and sent orders cover the
--   earliest date first. It is null on an unknown date and every later date
--   of the beer, since the unknown run may use the stock first.
-- - least() and greatest() skip nulls, so qty_to_order is set to null
--   outright when qty_through is, which covers every unknown qty_needed.
-- - A draft for the date shows (qty_drafted, draft_po_id) but lowers nothing
--   until it is sent; open_po_id is the oldest sent order still owing the label.
-- - order_by counts the label vendor's lead time back in business days. There
--   is no late column: the Labels list compares order_by with the brewery's
--   own date.
create view public.label_needs with (security_invoker = true) as
  with run_labels as (
    select r.id as run_id, r.brewery_id, r.planned_on, br.id as brand_id, br.label_material_id as material_id,
      bool_or(f.units_per_case is null) as unknown_count
    from public.packaging_runs r
    join public.brands br on br.id = r.brand_id
    join public.packaging_run_outputs o on o.run_id = r.id
    join public.skus s on s.id = o.sku_id
    join public.formats f on f.id = s.format_id
    where r.closed_at is null and r.cancelled_at is null
      and f.package_type = 'can' and br.label_material_id is not null
    group by r.id, br.id
  ), dates as (
    select l.brewery_id, l.planned_on, l.material_id, l.brand_id,
      case when bool_or(l.unknown_count) then null else sum(req.required) end as qty_needed
    from run_labels l
    left join public.packaging_run_requirements req on req.run_id = l.run_id and req.material_id = l.material_id
    group by 1, 2, 3, 4
  ), through as (
    select d.*, case when bool_and(d.qty_needed is not null) over w then sum(d.qty_needed) over w end as qty_through
    from dates d
    window w as (partition by d.brewery_id, d.material_id order by d.planned_on)
  )
  select t.brewery_id, t.planned_on, t.material_id, t.brand_id, t.qty_needed, t.qty_through,
    coalesce(oh.qty, 0) as on_hand, coalesce(oo.qty, 0) as on_order,
    case when t.qty_through is not null
      then greatest(0, least(t.qty_needed, t.qty_through - coalesce(oh.qty, 0) - coalesce(oo.qty, 0))) end as qty_to_order,
    coalesce(draft.qty, 0) as qty_drafted, draft.po_id as draft_po_id, open_po.po_id as open_po_id,
    public.add_business_days(t.planned_on, -v.lead_time_days) as order_by
  from through t
  join public.breweries b on b.id = t.brewery_id
  left join public.vendors v on v.id = b.label_vendor_id
  left join public.material_on_hand oh on oh.material_id = t.material_id
  left join public.material_on_order oo on oo.material_id = t.material_id
  left join lateral (
    select (array_agg(po.id order by po.po_no))[1] as po_id, sum(l.qty_ordered * m.purchase_uom_factor) as qty
    from public.purchase_orders po
    join public.purchase_order_lines l on l.po_id = po.id
    join public.materials m on m.id = l.material_id
    where po.vendor_id = b.label_vendor_id and po.status = 'draft'
      and po.expected_on = t.planned_on and l.material_id = t.material_id
  ) draft on true
  left join lateral (
    select po.id as po_id
    from public.purchase_orders po join public.po_open_balances ob on ob.po_id = po.id
    where po.status in ('sent', 'partially_received') and ob.material_id = t.material_id and ob.qty_open > 0
    order by po.po_no limit 1
  ) open_po on true;
revoke all on public.label_needs from public, anon, authenticated;
grant select on public.label_needs to authenticated;
grant all on public.label_needs to postgres, service_role;

-- One packaging date's labels as a draft order to the label vendor, one line
-- per beer with labels left to order (late or not), expected on the date. It
-- is not draft_purchase_order_from_requirements, which reads totals per
-- material, skips late lines and sets no expected date. A line's price is the
-- label's own price per label, or, when the brewery has a quantity break and
-- the lines drafted here total at least label_break_qty labels, the break price
-- per 1,000 over 1000.0. The break total is taken inside the one insert that
-- writes the lines, so the two cannot disagree; with no line written the call
-- is refused and the header rolls back. Lines are written in labels, so a label
-- whose purchase unit is not one label (purchase_uom_factor <> 1) is refused by
-- name rather than ordered wrong. Lines are written in the beer's name order,
-- ties by material id; an order's lines read back in the order written (seq),
-- so the order's page and email list the beers by name. The brewery row is
-- locked (no key update, so foreign-key checks to the brewery do not wait), so
-- two calls for one date cannot both draft.
create function public.draft_label_order(p_brewery uuid, p_planned_on date, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; v_vendor uuid; v_break_qty integer; v_break_price integer;
  v_po uuid; v_lines integer; v_pack text;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'draft_label_order', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'planned_on', p_planned_on));
  if v_replay is not null then return v_replay; end if;
  select label_vendor_id, label_break_qty, label_break_price_per_1000_cents into v_vendor, v_break_qty, v_break_price
  from public.breweries where id = p_brewery for no key update;
  if v_vendor is null then raise exception 'no label vendor set'; end if;
  if exists (select 1 from public.label_needs n
             where n.brewery_id = p_brewery and n.planned_on = p_planned_on and n.draft_po_id is not null) then
    raise exception 'a label order is already drafted for that date';
  end if;
  insert into public.purchase_orders (brewery_id, vendor_id, expected_on, note, created_by)
  values (p_brewery, v_vendor, p_planned_on, 'Label order for packaging ' || to_char(p_planned_on, 'FMMonth FMDD, YYYY'), v_actor)
  returning id into v_po;
  insert into public.purchase_order_lines (brewery_id, po_id, material_id, qty_ordered, unit_cost_cents)
  select p_brewery, v_po, n.material_id, n.qty_to_order,
    case when sum(n.qty_to_order) over () >= v_break_qty then v_break_price / 1000.0 else m.purchase_unit_cost_cents end
  from public.label_needs n join public.materials m on m.id = n.material_id
  join public.brands br on br.id = n.brand_id
  where n.brewery_id = p_brewery and n.planned_on = p_planned_on and n.qty_to_order > 0
  order by br.name, n.material_id;
  get diagnostics v_lines = row_count;
  if v_lines = 0 then raise exception 'nothing to order for that date'; end if;
  select m.name into v_pack
  from public.purchase_order_lines l join public.materials m on m.id = l.material_id
  where l.po_id = v_po and m.purchase_uom_factor <> 1 order by m.name limit 1;
  if v_pack is not null then raise exception '% is bought in packs; a label order needs it bought each', v_pack; end if;
  return private.complete_command_request(p_request_id, jsonb_build_object('purchaseOrderId', v_po));
end $$;
revoke all on function public.draft_label_order(uuid, date, uuid) from public, anon, authenticated, service_role;
grant execute on function public.draft_label_order(uuid, date, uuid) to authenticated;

-- Track labels on a beer's Catalog page: makes the brand's label item through
-- private.ensure_brand_label, for a beer that is never scheduled (bought in
-- bulk), so its label can be ordered and counted. A brand that already has one
-- gets its id back and nothing is written, even after the label vendor is
-- cleared; otherwise the call is refused while the brewery has no label vendor.
-- The roles are draft_label_order's. It takes the cellar lock Settings takes
-- to save the label, so the item is made at the saved vendor and price. Returns
-- jsonb so a replayed request id returns the stored result.
create function public.track_brand_labels(p_brewery uuid, p_brand uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_label uuid;
begin
  perform private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'track_brand_labels', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'brand', p_brand));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_cellar_workflow(p_brewery);
  v_label := private.ensure_brand_label(p_brewery, p_brand);
  if v_label is null then raise exception 'pick a label vendor in Settings first'; end if;
  return private.complete_command_request(p_request_id, jsonb_build_object('materialId', v_label));
end $$;
revoke all on function public.track_brand_labels(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.track_brand_labels(uuid, uuid, uuid) to authenticated;

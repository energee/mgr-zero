-- Label items (docs/plans/label-orders.md, Phase 3). A brewery names one label
-- vendor and one label price, typed in whole cents per 1,000 labels. Each brand
-- gets its own label material, "Label · <brand name>", the first time it has a
-- can on an open packaging run while a label vendor is set. Label items already
-- made stay when the vendor is cleared or changed.
--
-- What changes, and only that:
-- - breweries gains label_vendor_id and label_price_per_1000_cents; brands
--   gains label_material_id. Both foreign keys use the composite form
--   breweries.portal_fulfillment_location_id uses (00001_baseline.sql).
-- - private.ensure_brand_label makes or returns a brand's label material.
-- - private.replace_packaging_run_outputs calls it for each can output.
-- - set_brewery_operating_defaults gains the two label values and p_set_label.

alter table public.breweries
  add column label_vendor_id uuid,
  add column label_price_per_1000_cents integer check (label_price_per_1000_cents >= 0),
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
  select * into v_brand from public.brands where id = p_brand and brewery_id = p_brewery for update;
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

-- Copied from: 20261017143500_projected_packaging_demand.sql; the three label
-- parameters are new. The label values are written together and only when
-- p_set_label is true, so a null vendor can mean "None"; a call without
-- p_set_label keeps both, and its idempotency payload is the one it had before.
-- Setting the vendor where there was none labels every brand already on an
-- open can run. Saving the label takes the cellar lock schedule_packaging_run
-- and update_packaging_run take, so a run planned at the same moment either
-- sees the new vendor or is seen by the backfill.
drop function public.set_brewery_operating_defaults(uuid,integer,uuid,integer);
create function public.set_brewery_operating_defaults(
  p_brewery uuid, p_reading_due_hours integer, p_request_id uuid, p_days_to_package integer default null,
  p_label_vendor uuid default null, p_label_price_per_1000_cents integer default null, p_set_label boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_had_vendor boolean;
begin
  perform public.assert_chat_admin(p_brewery);
  v_replay := private.claim_command_request(p_brewery, 'set_brewery_operating_defaults', p_request_id,
    jsonb_build_object('hours', p_reading_due_hours)
      || case when p_days_to_package is not null then jsonb_build_object('days_to_package', p_days_to_package) else '{}'::jsonb end
      || case when p_set_label then jsonb_build_object('label_vendor', p_label_vendor,
           'label_price_per_1000_cents', p_label_price_per_1000_cents) else '{}'::jsonb end);
  if v_replay is not null then return v_replay; end if;
  if p_set_label and p_label_vendor is not null and p_label_price_per_1000_cents is null then
    raise exception 'type the label price per 1,000 to set a label vendor';
  end if;
  if p_set_label then
    perform private.lock_cellar_workflow(p_brewery);
  end if;
  select label_vendor_id is not null into v_had_vendor from public.breweries where id = p_brewery for update;
  update public.breweries set fermentation_reading_due_hours = p_reading_due_hours,
    days_to_package = coalesce(p_days_to_package, days_to_package),
    label_vendor_id = case when p_set_label then p_label_vendor else label_vendor_id end,
    label_price_per_1000_cents = case when p_set_label then p_label_price_per_1000_cents else label_price_per_1000_cents end
  where id = p_brewery;
  if p_set_label and p_label_vendor is not null and not v_had_vendor then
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
revoke all on function public.set_brewery_operating_defaults(uuid,integer,uuid,integer,uuid,integer,boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_brewery_operating_defaults(uuid,integer,uuid,integer,uuid,integer,boolean) to authenticated;

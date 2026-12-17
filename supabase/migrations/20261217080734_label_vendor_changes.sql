-- Keep label settings and draft creation mutually exclusive on the brewery
-- row. A vendor change must not strand a draft, including a mixed-material
-- draft or one whose vendor/date no longer matches the packaging schedule.
-- Clearing removes inherited material vendors, not their last typed cost;
-- setting a vendor again restores inherited vendors without changing overrides.
create or replace function public.set_brewery_operating_defaults(
  p_brewery uuid, p_reading_due_hours integer, p_request_id uuid, p_days_to_package integer default null,
  p_label_vendor uuid default null, p_label_price_per_1000_cents integer default null, p_set_label boolean default false,
  p_label_break_qty integer default null, p_label_break_price_per_1000_cents integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_old_vendor uuid; v_old_price integer; v_draft_no bigint;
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
  -- Separate from the lock statement: a draft that committed while this call
  -- waited for the brewery lock must be visible to this check.
  if p_set_label and v_old_vendor is distinct from p_label_vendor then
    select po.po_no into v_draft_no
    from public.purchase_orders po
    where po.brewery_id = p_brewery and po.status = 'draft'
      and exists (
        select 1 from public.purchase_order_lines l
        join public.brands b on b.label_material_id = l.material_id and b.brewery_id = l.brewery_id
        where l.po_id = po.id and l.brewery_id = p_brewery
      )
    order by po.po_no, po.id limit 1;
    if found then
      raise exception 'resolve draft PO-% before changing the label vendor',
        lpad(v_draft_no::text, greatest(4, length(v_draft_no::text)), '0') using errcode = 'MG409';
    end if;
  end if;
  update public.breweries set fermentation_reading_due_hours = p_reading_due_hours,
    days_to_package = coalesce(p_days_to_package, days_to_package),
    label_vendor_id = case when p_set_label then p_label_vendor else label_vendor_id end,
    label_price_per_1000_cents = case when p_set_label then p_label_price_per_1000_cents else label_price_per_1000_cents end,
    label_break_qty = case when p_set_label then p_label_break_qty else label_break_qty end,
    label_break_price_per_1000_cents = case when p_set_label then p_label_break_price_per_1000_cents else label_break_price_per_1000_cents end
  where id = p_brewery;
  if p_set_label and p_label_vendor is not null and v_old_price <> p_label_price_per_1000_cents then
    update public.materials m set purchase_unit_cost_cents = p_label_price_per_1000_cents / 1000.0
    from public.brands b
    where b.brewery_id = p_brewery and b.label_material_id = m.id
      and m.brewery_id = p_brewery and m.purchase_unit_cost_cents = v_old_price / 1000.0;
  end if;
  if p_set_label and v_old_vendor is distinct from p_label_vendor then
    update public.materials m set default_vendor_id = p_label_vendor
    from public.brands b
    where b.brewery_id = p_brewery and b.label_material_id = m.id
      and m.brewery_id = p_brewery and m.default_vendor_id is not distinct from v_old_vendor;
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

-- Planning drew one contract per material, the one ending first, even when less
-- than one purchase unit was left on it. The rest of the order then had no
-- contract and no price. Now a contract needs a whole unit left to pick the
-- vendor, and the draft goes on to that vendor's next contracts.
-- This edits the live view instead of restating it, so any newer change to
-- material_requirements is kept.
do $migration$
declare
  definition text := pg_get_viewdef('public.material_requirements'::regclass, true);
  any_left text := 'cb.qty_available > 0::numeric';
begin
  if strpos(definition, any_left) = 0 then
    raise exception 'material_requirements contract patch did not match';
  end if;
  execute 'create or replace view public.material_requirements with (security_invoker = true) as '
    || replace(definition, any_left, 'cb.qty_available >= 1::numeric');
end $migration$;

-- draft_purchase_order_from_requirements as of 20261217043745_brand_labels.sql,
-- with a loop over contracts, and an expected date by New PO's rule: today plus
-- the vendor's lead time in business days, blank without a lead time.
create or replace function public.draft_purchase_order_from_requirements(p_brewery uuid, p_materials uuid[], p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid; v_replay jsonb; r record; c record; v_po uuid; v_last_vendor uuid; v_pos jsonb := '[]'; v_skipped jsonb := '[]';
  v_today date; v_units numeric; v_drawn numeric;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'draft_purchase_order_from_requirements', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'materials', to_jsonb(p_materials)));
  if v_replay is not null then return v_replay; end if;
  v_today := private.brewery_today(p_brewery);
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
      insert into public.purchase_orders (brewery_id, vendor_id, expected_on, note, created_by)
      values (p_brewery, r.vendor_id, public.add_business_days(v_today, r.lead_time_days), 'Drafted from Planning', v_actor)
      returning id into v_po;
      v_pos := v_pos || to_jsonb(v_po);
      v_last_vendor := r.vendor_id;
    end if;
    v_units := r.purchase_units_short;   -- whole purchase units still to order
    -- One line for each of the vendor's contracts in force, soonest to end first, in whole units.
    for c in
      select cb.contract_id, mc.unit_cost_cents, floor(cb.qty_available) as units
      from public.contract_balances cb join public.material_contracts mc on mc.id = cb.contract_id
      where cb.brewery_id = p_brewery and cb.vendor_id = r.vendor_id and cb.material_id = r.material_id and cb.qty_available >= 1
        and (mc.starts_on is null or mc.starts_on <= v_today) and (mc.ends_on is null or mc.ends_on >= v_today)
      order by mc.ends_on nulls last, mc.created_at, mc.id
    loop
      exit when v_units <= 0;
      v_drawn := least(v_units, c.units);
      insert into public.purchase_order_lines (brewery_id, po_id, material_id, qty_ordered, unit_cost_cents, contract_id)
      values (p_brewery, v_po, r.material_id, v_drawn, c.unit_cost_cents, c.contract_id);
      v_units := v_units - v_drawn;
    end loop;
    -- What no contract covers is ordered without a contract or a price.
    if v_units > 0 then
      insert into public.purchase_order_lines (brewery_id, po_id, material_id, qty_ordered)
      values (p_brewery, v_po, r.material_id, v_units);
    end if;
  end loop;
  return private.complete_command_request(p_request_id, jsonb_build_object('purchaseOrderIds', v_pos, 'skipped', v_skipped));
end $$;

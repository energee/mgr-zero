-- A vendor's lead time now counts business days (Monday to Friday, no holiday
-- calendar) instead of calendar days. This adds the one rule,
-- public.add_business_days, and makes material_requirements use it for buy_by
-- and out_of_reach. tests/business-day-cases.ts pins the rule for
-- this function and its TypeScript twin.

-- No loop over p_days: vendors.lead_time_days may be any int. A weekend start
-- first moves to the Monday after going forward, or the Friday before going
-- back, so a buy_by plus the lead time never lands after needed_by. Whole
-- weeks are then added by arithmetic, and the remainder (0 to 4) steps forward
-- from that week's Monday.
create function public.add_business_days(p_from date, p_days int) returns date
language sql immutable strict set search_path = '' as $$
  with start as (
    select case
      when extract(isodow from p_from) <= 5 then p_from
      when p_days > 0 then p_from + (8 - extract(isodow from p_from)::int)
      else p_from - (extract(isodow from p_from)::int - 5)
    end as d
  ), offset_from_monday as (
    -- 0 = Monday; n counts business days from that week's Monday.
    select d - (extract(isodow from d)::int - 1) as monday, extract(isodow from d)::int - 1 + p_days as n
    from start
  )
  select case when p_days = 0 then p_from
    -- floor division: Postgres / and % truncate toward zero, which is wrong for negative n.
    else monday + 7 * floor(n / 5.0)::int + (n - 5 * floor(n / 5.0)::int) end
  from offset_from_monday;
$$;
revoke all on function public.add_business_days(date, int) from public, anon;
grant execute on function public.add_business_days(date, int) to authenticated, service_role;

-- material_requirements as of 20261017143500_projected_packaging_demand.sql,
-- with buy_by and out_of_reach counting the lead time in business days.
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
      join public.skus s on s.id = u.sku_id
      join public.format_bom bom on bom.format_id = s.format_id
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
    coalesce(public.add_business_days(gap.needed_by, -v.lead_time_days) < current_date, false) as out_of_reach,
    c.contract_id, c.qty_available as contract_qty_available, c.unit_cost_cents as contract_unit_cost_cents,
    gap.projected
  from gap join public.materials m on m.id = gap.material_id
  left join lateral (
    select cb.contract_id, cb.vendor_id, cb.qty_available, mc.unit_cost_cents
    from public.contract_balances cb join public.material_contracts mc on mc.id = cb.contract_id
    where cb.material_id = gap.material_id and cb.qty_available > 0
      and (mc.starts_on is null or mc.starts_on <= current_date) and (mc.ends_on is null or mc.ends_on >= current_date)
    order by mc.ends_on nulls last limit 1
  ) c on true
  left join public.vendors v on v.id = coalesce(c.vendor_id, m.default_vendor_id);

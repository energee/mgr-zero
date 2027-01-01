-- Replace material_requirements from 20261224090100_pending_brew_demand.sql.
-- Keep demand by day so supply covers earlier work before dating a shortage.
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
      b.planned_on as needed_by, 0::numeric as projected
    from public.batches b join public.recipe_ingredients ri on ri.recipe_version_id = b.recipe_version_id
    where b.brewed_on is null and b.cancelled_at is null group by 1, 2, 4
    union all
    -- Already-brewed ingredients pending use supply before any dated work.
    select r.brewery_id, ri.material_id, sum(ri.per_bbl_qty * r.initial_bbl), null::date, 0::numeric
    from public.brew_records r join public.recipe_ingredients ri on ri.recipe_version_id = r.recipe_version_id
    where r.ingredients_pending and ri.stage in ('mash', 'boil', 'whirlpool')
      and not exists (select 1 from public.brew_records later where later.corrects_id = r.id)
    group by 1, 2
    union all
    select q.brewery_id, q.material_id, sum(q.qty), q.needed_by, coalesce(sum(q.qty) filter (where q.projected), 0)
    from (
      select u.brewery_id, bom.material_id, u.needed_by, u.projected,
        case when pm.base_uom = 'each' then ceil(u.units * bom.qty_per_unit) else u.units * bom.qty_per_unit end as qty
      from sku_units u
      join public.sku_packaging_materials bom on bom.sku_id = u.sku_id
      join public.materials pm on pm.id = bom.material_id
    ) q group by 1, 2, 4
  ), running as (
    select req.*, sum(req.required) over (
      partition by req.brewery_id, req.material_id order by req.needed_by nulls first
    ) as through
    from req
  ), gap as (
    select req.brewery_id, req.material_id, sum(req.required) as required,
      coalesce(
        min(req.needed_by) filter (where req.through > coalesce(oh.qty, 0) + coalesce(oo.qty, 0)),
        case when sum(req.required) <= coalesce(oh.qty, 0) + coalesce(oo.qty, 0) then min(req.needed_by) end
      ) as needed_by,
      coalesce(oh.qty, 0) as on_hand, coalesce(oo.qty, 0) as on_order,
      sum(req.required) - coalesce(oh.qty, 0) - coalesce(oo.qty, 0) as short,
      sum(req.projected) as projected
    from running req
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

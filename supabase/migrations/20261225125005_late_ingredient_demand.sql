-- The day a batch is brewed, its dry hops and other later ingredients are still
-- on the shelf. Planning dropped them that day, so the next batch looked covered
-- by hops this one will use. An open brewed batch now keeps them required until
-- they are recorded as added or the batch is completed.
-- material_requirements as of 20261224090100_pending_brew_demand.sql, with
-- brewed_batches and one more part in req.
create or replace view public.material_requirements with (security_invoker = true) as
  with sku_units as (
    select r.brewery_id, o.sku_id, o.qty_planned as units, r.planned_on as needed_by, false as projected
    from public.packaging_runs r join public.packaging_run_outputs o on o.run_id = r.id
    where r.closed_at is null and r.cancelled_at is null
    union all
    select b.brewery_id, b.sku_id, b.units, b.needed_by, true from public.projected_batch_packaging_units b
    union all
    select d.brewery_id, d.sku_id, d.units, d.needed_by, true from public.order_packaging_shortfall_rows() d
  ), brewed_batches as (
    -- Actual barrels: every turn's current knockout, plus beer moved into the
    -- batch's tanks, less beer moved out of them. Moves between its own tanks
    -- cancel out, and a batch started by a split has only the moves. Losses and
    -- packaged beer stay in, because a batch in two tanks can still owe one of
    -- them its dry hops after the other is packaged.
    select b.id, b.brewery_id, b.recipe_version_id,
      coalesce((select sum(r.initial_bbl) from public.brew_records r where r.batch_id = b.id
        and not exists (select 1 from public.brew_records later where later.corrects_id = r.id)), 0)
      + coalesce((select sum(t.bbl) from public.transfers t
        join public.vessel_occupancies o on o.id = t.to_occupancy_id where o.batch_id = b.id), 0)
      - coalesce((select sum(t.bbl) from public.transfers t
        join public.vessel_occupancies o on o.id = t.from_occupancy_id where o.batch_id = b.id), 0) as bbl
    from public.batches b where b.brewed_on is not null and b.closed_at is null
  ), req as (
    select b.brewery_id, ri.material_id, sum(ri.per_bbl_qty * b.planned_bbl) as required,
      min(b.planned_on) as needed_by, 0::numeric as projected
    from public.batches b join public.recipe_ingredients ri on ri.recipe_version_id = b.recipe_version_id
    where b.brewed_on is null and b.cancelled_at is null group by 1, 2
    union all
    -- A turn with ingredients pending: what its brew day used, at its own
    -- knockout, until a later revision replaces it. No date: the brew is past,
    -- and a past date would put the material's next need out of reach.
    select r.brewery_id, ri.material_id, sum(ri.per_bbl_qty * r.initial_bbl), null::date, 0::numeric
    from public.brew_records r join public.recipe_ingredients ri on ri.recipe_version_id = r.recipe_version_id
    where r.ingredients_pending and ri.stage in ('mash', 'boil', 'whirlpool')
      and not exists (select 1 from public.brew_records later where later.corrects_id = r.id)
    group by 1, 2
    union all
    -- What an open brewed batch still has to add: its recipe's stages after
    -- whirlpool, less its additions in those stages that no correction reversed.
    -- Rounded, because a per-barrel rate stored to six decimals can ask for
    -- 1.00001 of the one that went in. No date, as for a pending turn.
    select late.brewery_id, late.material_id, sum(late.qty), null::date, 0::numeric
    from (
      select b.brewery_id, ri.material_id, round(sum(ri.per_bbl_qty) * b.bbl - coalesce((
        select sum(-m.qty) from public.batch_additions a join public.material_movements m on m.id = a.movement_id
        where a.batch_id = b.id and m.material_id = ri.material_id and a.stage not in ('mash', 'boil', 'whirlpool')
          and not exists (select 1 from public.material_movements reversal where reversal.compensates_id = m.id)
      ), 0), 3) as qty
      from brewed_batches b join public.recipe_ingredients ri on ri.recipe_version_id = b.recipe_version_id
      where ri.stage not in ('mash', 'boil', 'whirlpool')
      group by b.id, b.brewery_id, b.bbl, ri.material_id
    ) late where late.qty > 0 group by 1, 2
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

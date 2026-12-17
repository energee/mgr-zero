-- Preserve label_needs' existing columns for the draft RPC. A delivery can
-- cover its expected date or a later run, never an earlier one.
create or replace view public.label_needs with (security_invoker = true) as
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
    case when not bool_or(l.unknown_count) then sum(req.required) end as qty_needed
  from run_labels l
  left join public.packaging_run_requirements req on req.run_id = l.run_id and req.material_id = l.material_id
  group by 1, 2, 3, 4
), deliveries as not materialized (
  select ob.brewery_id, ob.material_id, po.id, po.po_no, po.expected_on,
    sum(ob.qty_open * m.purchase_uom_factor) as qty
  from public.po_open_balances ob
  join public.purchase_orders po on po.id = ob.po_id
  join public.materials m on m.id = ob.material_id
  where po.status in ('sent', 'partially_received') and ob.qty_open > 0
  group by ob.brewery_id, ob.material_id, po.id
), supply as (
  select d.*, b.label_vendor_id, (now() at time zone b.timezone)::date as today,
    public.add_business_days(d.planned_on, -v.lead_time_days) as order_by,
    case when bool_and(d.qty_needed is not null) over w then sum(d.qty_needed) over w end as qty_through,
    coalesce(oh.qty, 0) as on_hand, coalesce(incoming.qty, 0) as on_order
  from dates d
  join public.breweries b on b.id = d.brewery_id and b.label_vendor_id is not null
  left join public.vendors v on v.id = b.label_vendor_id
  left join public.material_on_hand oh on oh.material_id = d.material_id
  left join lateral (
    select sum(p.qty) as qty from deliveries p
    where p.material_id = d.material_id and p.expected_on <= d.planned_on
  ) incoming on true
  window w as (partition by d.brewery_id, d.material_id order by d.planned_on)
), allocated as (
  -- Earlier runs consumed their demand minus the largest cumulative deficit
  -- seen before today. That deficit must be ordered on its own date; a later
  -- delivery cannot be spent paying it back.
  select s.*, qty_through - qty_needed - greatest(0, max(qty_through - on_hand - on_order) over (
    partition by brewery_id, material_id order by planned_on rows between unbounded preceding and 1 preceding
  )) as used_before
  from supply s
), balances as (
  select a.*, on_hand + on_order - used_before as available from allocated a
)
select t.brewery_id, t.planned_on, t.material_id, t.brand_id, t.qty_needed, t.qty_through,
  t.on_hand, t.on_order,
  case when t.available is not null then greatest(0, t.qty_needed - t.available) end as qty_to_order,
  coalesce(draft.qty, 0) as qty_drafted, draft.po_id as draft_po_id, contributing.id as open_po_id,
  t.order_by, t.available, warning.id as warning_po_id, warning.expected_on as warning_expected_on,
  coalesce(t.order_by <= t.today, false) as due, coalesce(t.order_by < t.today, false) as late
from balances t
left join lateral (
  -- Keep the date's draft visible even after every scheduled beer changes.
  select po.id as po_id, sum(l.qty_ordered * m.purchase_uom_factor) filter (where l.material_id = t.material_id) as qty
  from public.purchase_orders po
  join public.purchase_order_lines l on l.po_id = po.id
  join public.brands br on br.label_material_id = l.material_id
  join public.materials m on m.id = l.material_id
  where po.vendor_id = t.label_vendor_id and po.status = 'draft' and po.expected_on = t.planned_on
  group by po.id order by po.po_no limit 1
) draft on true
left join lateral (
  select p.id from (
    select d.*, sum(d.qty) over (order by d.expected_on, d.po_no) as delivered
    from deliveries d where d.material_id = t.material_id and d.expected_on <= t.planned_on
  ) p
  where t.used_before + t.qty_needed > t.on_hand and p.delivered > t.used_before - t.on_hand
  order by p.expected_on, p.po_no limit 1
) contributing on true
left join lateral (
  select p.id, p.expected_on from deliveries p
  where p.material_id = t.material_id and t.available < t.qty_needed
    and (p.expected_on > t.planned_on or p.expected_on is null)
  order by p.expected_on, p.po_no limit 1
) warning on true;

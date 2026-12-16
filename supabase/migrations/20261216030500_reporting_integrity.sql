-- Allocate each package class's printed removal budget separately from stock
-- adjustments. Round the balance after adjustments, then after removals, so a
-- positive removal cannot acquire a negative rounding penny from an adjustment.
-- Cellar removals have their own budget because they are not finished-goods Out.
-- Existing function privileges and filed snapshots are unchanged.
create or replace function private.generate_compliance_report(p_brewery uuid, p_jurisdiction text, p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lines jsonb; v_warnings text[]; v_removals jsonb; v_cellar_removals jsonb; v_by_state jsonb;
  v_packaged numeric; v_in_process numeric; v_state_transactions jsonb; v_unassigned boolean;
  v_cutoff timestamptz; v_today date; v_as_of date;
begin
  if p_end < p_start then raise exception 'the period ends before it starts'; end if;
  with r as materialized (select * from private.report_movements(p_brewery, p_end)),
  cellar as materialized (select * from private.report_cellar_removals(p_brewery, p_start, p_end)),
  facts as materialized (select * from private.destination_state_facts(p_brewery, p_start, p_end)),
  per_class as (
    select c.class,
      coalesce(sum(bbl) filter (where d < p_start), 0) as b,
      coalesce(sum(bbl) filter (where d >= p_start and side = 'in'), 0) as i,
      coalesce(-sum(bbl) filter (where d >= p_start and side = 'out'), 0) as o,
      coalesce(-sum(bbl) filter (where d >= p_start and side = 'out' and type = 'adjustment'), 0) as a,
      coalesce(sum(bbl), 0) as e
    from unnest(enum_range(null::public.package_type)) as c(class) left join r on r.class = c.class group by c.class),
  removal_totals as (
    select class::text as scope,
      case when type in ('sale_removal', 'depletion') then tax_treatment::text else type::text end as k, -sum(bbl) as v
    from r where d >= p_start and side = 'out' and type <> 'adjustment' group by 1, 2
    having sum(bbl) <> 0
    union all
    select 'cellar', case when removal_class = 'taproom' then tax_treatment else removal_class end, -sum(bbl)
    from cellar group by 2 having sum(bbl) <> 0),
  target as (
    select class::text as scope, round(b + i - a, 2) - round(b + i - o, 2) as printed_removals from per_class
    union all
    select 'cellar', round(coalesce(-sum(bbl), 0), 2) from cellar),
  -- Largest remainder within each budget preserves both the printed balance
  -- and the sign of every positive finished-goods removal class.
  ranked as (
    select scope, k, floor(v * 100) as base,
      row_number() over (partition by scope order by v * 100 - floor(v * 100) desc, k) as rn
    from removal_totals where k is not null),
  leftover as (
    select t.scope, round(t.printed_removals * 100) - sum(r.base) as cents, count(*) as n
    from target t join ranked r on r.scope = t.scope group by t.scope, t.printed_removals),
  shares as (
    select scope, floor(cents / n) as each_class, cents - floor(cents / n) * n as extra from leftover),
  allocated as (
    select k, sum((base + each_class + case when rn <= extra then 1 else 0 end) / 100) as v
    from ranked join shares using (scope) group by k)
  select
    (select jsonb_agg(jsonb_build_object('class', class, 'begin', round(b, 2), 'in', round(b + i, 2) - round(b, 2),
      'out', round(b + i, 2) - round(b + i - o, 2), 'end', round(b + i - o, 2)) order by class) from per_class),
    coalesce((select array_agg(class::text || ' does not balance' order by class) from per_class where b + i - o <> e), '{}')
      || coalesce((select array_agg(distinct 'unclassified movement type ' || type::text) from r where d >= p_start and side is null), '{}'),
    (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from allocated where v <> 0),
    (select coalesce(jsonb_object_agg(cellar_class, bbl), '{}'::jsonb) from (
      select removal_class as cellar_class, -sum(bbl) as bbl from cellar group by 1) c),
    (select coalesce(jsonb_object_agg(state, round(v, 2)), '{}'::jsonb) from (
      select state, sum(volume_bbl) as v from facts where kind = 'sale_removal' and tax_treatment = 'taxable' group by 1) t),
    (select coalesce(sum(bbl), 0) from r where d >= p_start and type = 'production_in'),
    (select coalesce(jsonb_agg(jsonb_build_object('state', state, 'kind', kind, 'eventDate', event_date,
      'sourceId', source_id, 'originalSourceId', original_source_id, 'volumeBbl', volume_bbl,
      'salesCents', sales_cents, 'sourceStatus', source_status) order by state, event_date, kind, source_id), '[]'::jsonb) from facts),
    exists (select 1 from facts where state = 'Unassigned')
    into v_lines, v_warnings, v_removals, v_cellar_removals, v_by_state, v_packaged, v_state_transactions, v_unassigned;

  select (now() at time zone timezone)::date into v_today
    from public.breweries where id = p_brewery;
  v_as_of := least(p_end, v_today);
  select case when p_end < v_today then (p_end + 1)::timestamp at time zone timezone
    else now() end into v_cutoff from public.breweries where id = p_brewery;
  with tanks as materialized (
    select o.id, v.name, private.occupancy_volume_at(p_brewery, o.id, v_as_of, v_cutoff) as bbl
    from public.vessel_occupancies o
    join public.vessels v on v.id = o.vessel_id and v.brewery_id = o.brewery_id
    where o.brewery_id = p_brewery and o.started_at < v_cutoff
      and (o.ended_at is null or o.ended_at >= v_cutoff)
  )
  select coalesce(sum(bbl), 0), v_warnings || coalesce(
    array_agg(name || ' has negative tank volume on ' || v_as_of::text order by name, id)
      filter (where bbl < 0), '{}'::text[])
  into v_in_process, v_warnings from tanks;

  return jsonb_build_object(
    'figures', jsonb_build_object(
      'jurisdiction', p_jurisdiction, 'periodStart', p_start, 'periodEnd', p_end,
      'stateTransactions', v_state_transactions,
      'lines', v_lines, 'removals', v_removals, 'cellarRemovals', v_cellar_removals, 'byState', v_by_state,
      'packaged', round(v_packaged, 2), 'inProcess', round(v_in_process, 2),
      'balances', cardinality(v_warnings) = 0)
      || case when p_end < v_today then jsonb_build_object('inProcessAsOf', p_end) else '{}'::jsonb end,
    'warnings', to_jsonb(v_warnings
      || case when v_unassigned then array['Some supporting facts have no recorded destination. Review Unassigned; MGR does not infer a state.'] else '{}' end));
end $$;

-- The period/books bounds limit counted facts, not their source metadata.
-- Resolve a return's frozen destination from the original ledger row even when
-- that shipment predates books_opened_on, without counting that shipment again.
create or replace function private.destination_state_facts(p_brewery uuid, p_start date, p_end date)
returns table(state text, kind text, event_date date, source_id uuid, original_source_id uuid,
  volume_bbl numeric, sales_cents bigint, source_status text, tax_treatment text)
language sql stable security definer set search_path = '' as $$
  with r as materialized (select * from private.report_movements(p_brewery, p_end)),
  shipped_state as (
    select ref as order_id, sku_id, case when count(distinct dest_state) = 1 then min(dest_state) end as state,
      bool_or(dest_country is not null) as has_country
    from public.inventory_movements
    where brewery_id = p_brewery and type = 'sale_removal' and ref is not null
    group by ref, sku_id)
  select coalesce(m.dest_state, original.dest_state, 'Unassigned'), m.type::text, m.d, m.id, m.original_id,
    -m.bbl, 0::bigint, 'posted'::text, m.tax_treatment::text
  from r m left join public.inventory_movements original on original.id = m.original_id and original.brewery_id = p_brewery
  where m.d >= p_start
    and (m.dest_state is not null or m.type in ('return_in', 'adjustment') or original.dest_state is not null)
    and original.dest_country is null
  union all
  select a.dest_state, 'cellar_' || a.removal_class, a.d, a.id, null::uuid, -a.bbl, 0::bigint, 'posted'::text, a.tax_treatment
  from private.report_cellar_removals(p_brewery, p_start, p_end) a
  where a.dest_state is not null
  union all
  select coalesce(destination.state, 'Unassigned'), i.kind::text, i.issued_on,
    line.id, line.credited_invoice_line_id, 0::numeric,
    case when i.qbo_remote_state = 'live' then line.amount_cents::bigint else 0::bigint end,
    i.qbo_remote_state::text, null::text
  from public.invoice_lines line join public.invoices i on i.id = line.invoice_id and i.brewery_id = line.brewery_id
  left join public.invoice_lines original_line on original_line.id = line.credited_invoice_line_id and original_line.brewery_id = line.brewery_id
  left join public.invoices original_invoice on original_invoice.id = original_line.invoice_id and original_invoice.brewery_id = line.brewery_id
  left join public.shipments shipment on shipment.id = coalesce(i.shipment_id, original_invoice.shipment_id) and shipment.brewery_id = i.brewery_id
  left join shipped_state destination on destination.order_id = shipment.order_id and destination.sku_id = line.sku_id
  where i.brewery_id = p_brewery and i.issued_on between p_start and p_end and line.kind = 'sku'
    and not coalesce(destination.has_country, false);
$$;

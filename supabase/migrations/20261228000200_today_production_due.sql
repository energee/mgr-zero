-- Keep get_late_work_items unchanged for the running app and rollbacks: it cannot
-- render brew_due. Only the new Today and Work reader calls this function.
-- security-definer: justified — like get_today_items, it reads with its own rights and
-- returns only rows whose brewery and roles match the caller's membership.
create function public.get_due_work_items(p_brewery uuid, p_now timestamptz)
returns setof private.today_candidates language sql stable security definer set search_path = '' as $$
  select c.* from (
    -- A run whose tank was released is already listed as pending packaging.
    select r.brewery_id, 'packaging_overdue' as reason, 'packaging_run' as subject_type, r.id::text as subject_id,
      md5(concat_ws('|', r.planned_on, r.started_at)) as source_version,
      private.doc_no('RUN', r.run_no) || ' · ' || br.name as safe_label,
      'planned ' || to_char(r.planned_on, 'Mon FMDD, YYYY')
        || case when r.started_at is null then ' · not started' else ' · started, not closed' end as detail,
      r.planned_on::timestamp at time zone b.timezone as due_at,
      '/packaging/' || r.id as href, array['admin','brewer']::text[] as recipient_roles,
      null::uuid as assigned_user_id, null::text as customer_name, null::integer as amount_cents
    from public.packaging_runs r
    join public.breweries b on b.id = r.brewery_id
    join public.brands br on br.id = r.brand_id
    left join public.vessel_occupancies vo on vo.id = r.occupancy_id
    where r.closed_at is null and r.cancelled_at is null and vo.packaging_pending_on is null
      and r.planned_on <= (p_now at time zone b.timezone)::date
    union all
    select batch.brewery_id, 'brew_due', 'batch', batch.id::text,
      md5(concat_ws('|', batch.planned_on, batch.intended_brand_id)),
      private.doc_no('B', batch.batch_no) || ' · ' || coalesce(br.name, 'No brand yet'),
      'planned ' || to_char(batch.planned_on, 'Mon FMDD, YYYY'),
      batch.planned_on::timestamp at time zone b.timezone,
      '/batches/' || batch.id, array['admin','brewer']::text[], null, null, null
    from public.batches batch
    join public.breweries b on b.id = batch.brewery_id
    left join public.brands br on br.id = batch.intended_brand_id
    where batch.brewed_on is null and batch.closed_at is null and batch.cancelled_at is null
      and batch.planned_on <= (p_now at time zone b.timezone)::date
    union all
    -- confirm_delivery raises this invoice, so the shipment needs a stop. A shipment
    -- already on a route is Deliveries' work; one that shipped nothing owes no invoice.
    select s.brewery_id, 'shipped_not_invoiced', 'order', o.id::text, s.id::text,
      private.doc_no('ORD', o.order_no),
      'shipped, not invoiced · shipped ' || to_char(s.shipped_at at time zone b.timezone, 'Mon FMDD, YYYY') || ' · no route yet',
      null, '/routes/new?add=' || s.id, array['admin','sales','warehouse']::text[], null,
      cust.name, private.order_amount_cents(o)
    from public.shipments s
    join public.breweries b on b.id = s.brewery_id
    join public.orders o on o.id = s.order_id
    left join public.customers cust on cust.id = o.customer_id
    where s.invoice_timing = 'on_delivery' and o.kind = 'wholesale'
      and not exists (select 1 from public.deliveries d where d.shipment_id = s.id)
      and not exists (select 1 from public.invoices i where i.shipment_id = s.id)
      and exists (select 1 from public.order_lines l where l.order_id = o.id and l.qty_shipped > 0)
  ) c
  join public.brewery_users bu on bu.brewery_id = c.brewery_id and bu.user_id = auth.uid()
  where c.brewery_id = p_brewery
    and private.request_scope_allows(p_brewery)
    and ('admin' = any(bu.roles) or bu.roles::text[] && c.recipient_roles)
  order by c.due_at nulls last, c.safe_label
$$;
revoke all on function public.get_due_work_items(uuid, timestamptz) from public, anon;
grant execute on function public.get_due_work_items(uuid, timestamptz) to authenticated, service_role;

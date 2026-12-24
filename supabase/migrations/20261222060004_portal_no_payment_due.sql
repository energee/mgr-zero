-- Preserve the buyer-only projection and derive no-charge status without
-- exposing payment ledger facts or QuickBooks push history.
drop view public.portal_invoices;
drop function public.portal_invoice_rows();

create function public.portal_invoice_rows()
returns table (
  id uuid, brewery_id uuid, customer_id uuid, shipment_id uuid, invoice_no bigint,
  kind public.invoice_kind, issued_on date, due_on date, paid_at timestamptz,
  qbo_remote_state public.qbo_remote_state, qbo_total_cents integer, qbo_tax_cents integer,
  qbo_balance_cents integer, qbo_accountant_drift boolean, written_off_at timestamptz,
  created_at timestamptz, invoice_lines jsonb, settled_without_payment boolean,
  no_payment_due boolean
)
language sql stable security definer set search_path = '' as $$
  select i.id, i.brewery_id, i.customer_id, i.shipment_id, i.invoice_no, i.kind, i.issued_on,
         i.due_on, i.paid_at, i.qbo_remote_state, i.qbo_total_cents, i.qbo_tax_cents,
         i.qbo_balance_cents, i.qbo_accountant_drift, i.written_off_at, i.created_at,
         coalesce((select jsonb_agg(jsonb_build_object(
                     'id', l.id, 'kind', l.kind, 'sku_id', l.sku_id, 'description', l.description,
                     'qty', l.qty, 'unit_price_cents', l.unit_price_cents, 'amount_cents', l.amount_cents,
                     'skus', case when s.id is null then null else jsonb_build_object('name', s.name,
                       'brands', jsonb_build_object('name', b.name, 'alias', b.alias),
                       'formats', jsonb_build_object('name', f.name)) end
                   ))
                   from public.invoice_lines l left join public.skus s on s.id = l.sku_id
                   left join public.brands b on b.id = s.brand_id
                   left join public.formats f on f.id = s.format_id
                   where l.invoice_id = i.id), '[]'::jsonb),
         case when i.kind = 'invoice' and i.paid_at is not null
           and i.qbo_invoice_id is null and i.qbo_sync_status <> 'not_synced'
           and i.qbo_remote_state = 'live' and i.written_off_at is null
           and not exists (select 1 from public.qbo_pushes p
             where p.invoice_id = i.id and p.brewery_id = i.brewery_id and p.status in ('pending', 'pushed'))
         then exists (select 1 from public.invoice_totals t
           where t.invoice_id = i.id and t.brewery_id = i.brewery_id
             and t.local_paid_cents = 0 and t.local_credit_cents > 0
             and t.local_credit_cents >= greatest(t.subtotal_cents, 0))
         else false end,
         case when i.kind = 'invoice' and i.paid_at is null
           and i.qbo_invoice_id is null and i.qbo_remote_state = 'live'
           and i.written_off_at is null and i.qbo_balance_cents is distinct from 0
           and not exists (select 1 from public.qbo_pushes p
             where p.invoice_id = i.id and p.brewery_id = i.brewery_id and p.status in ('pending', 'pushed'))
         then exists (select 1 from public.invoice_totals t
           where t.invoice_id = i.id and t.brewery_id = i.brewery_id
             and coalesce(t.qbo_total_cents, t.subtotal_cents) <= 0
             and t.local_paid_cents = 0 and t.local_credit_cents = 0)
         else false end
  from public.invoices i
  where i.customer_id in (select public.my_customer_ids());
$$;
comment on function public.portal_invoice_rows() is
  'Buyer invoice projection with derived credit-only settlement and no-payment-due status; never expose ledger rows, credit links, QBO sync bookkeeping or write-off attribution';
revoke all on function public.portal_invoice_rows() from public, anon, authenticated, service_role;
grant execute on function public.portal_invoice_rows() to authenticated;

create view public.portal_invoices with (security_invoker = true) as
  select * from public.portal_invoice_rows();
grant select on public.portal_invoices to authenticated;

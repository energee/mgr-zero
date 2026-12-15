-- A refund triggers reconciliation only while it contributes to this balance.
create or replace view public.keg_deposit_balances with (security_invoker = true) as
  select i.brewery_id, i.customer_id, l.keg_pool_id, l.keg_size,
         sum(l.qty)::int as kegs_on_deposit, sum(l.amount_cents)::int as deposit_cents,
         bool_or(l.kind = 'keg_deposit_refund') as refunded
  from public.invoice_lines l
  join public.invoices i on i.id = l.invoice_id
  left join public.invoice_lines src on src.id = l.credited_invoice_line_id
  left join public.invoices si on si.id = src.invoice_id
  where l.kind in ('keg_deposit','keg_deposit_refund')
    and i.qbo_remote_state = 'live' and i.written_off_at is null
    and (si.id is null or (si.qbo_remote_state = 'live' and si.written_off_at is null))
  group by 1,2,3,4;

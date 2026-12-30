-- Two ways QuickBooks could bill or credit a customer wrongly (#2716, #2717).

-- PostgREST computed field, and the one rule for a credit memo that may not go to QuickBooks
-- because QuickBooks does not bill the sale it credits. start_qbo_push, get_invoice and
-- list_invoices({ status: "unsent" }) all read it.
--   'paid':   the sale has an unvoided payment recorded in MGR.
--   'closed': the sale was written off in MGR, or voided or deleted in QuickBooks.
--   null:     nothing about the sale stops the push, this is an invoice, which credits no sale, or
--             the memo has a pending push. QuickBooks may already hold that one, so staff must see
--             and retry it whatever happened to the sale. invoice_push_facts answers this for
--             Warehouse too, which reads invoices but not qbo_pushes.
create function public.credited_sale_block(public.invoices)
returns text language sql stable security invoker set search_path = '' as $$
  select case
    when $1.kind = 'invoice' then null
    when exists (select 1 from public.invoice_push_facts($1.brewery_id, array[$1.id]) push where push.has_pending_push) then null
    when exists (
      select 1 from public.invoice_lines credit
      join public.invoice_lines original
        on original.id = credit.credited_invoice_line_id and original.brewery_id = credit.brewery_id
      join public.invoice_payments p on p.invoice_id = original.invoice_id and p.brewery_id = original.brewery_id
      where credit.invoice_id = $1.id and credit.brewery_id = $1.brewery_id
        and not exists (select 1 from public.invoice_payment_voids v
          where v.payment_id = p.id and v.brewery_id = p.brewery_id)) then 'paid'
    when exists (
      select 1 from public.invoice_lines credit
      join public.invoice_lines original
        on original.id = credit.credited_invoice_line_id and original.brewery_id = credit.brewery_id
      join public.invoices sale on sale.id = original.invoice_id and sale.brewery_id = original.brewery_id
      where credit.invoice_id = $1.id and credit.brewery_id = $1.brewery_id
        and (sale.written_off_at is not null or sale.qbo_remote_state <> 'live')) then 'closed'
  end;
$$;
revoke all on function public.credited_sale_block(public.invoices) from public, anon, authenticated, service_role;
grant execute on function public.credited_sale_block(public.invoices) to authenticated;

-- Now only this document's own payments; credited_sale_block covers the sale a credit memo credits.
-- The list filters on both. One must not call the other: Postgres would plan the inner function again
-- for every row, which made the filter about 27 times slower on 8,000 documents.
create or replace function public.invoice_has_mgr_payment(public.invoices)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
      select 1 from public.invoice_payments p
      where p.brewery_id = $1.brewery_id and p.invoice_id = $1.id
        and not exists (select 1 from public.invoice_payment_voids v
          where v.payment_id = p.id and v.brewery_id = p.brewery_id));
$$;

-- Two changes to start_qbo_push. Everything else in it stays as installed.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  lock_note text := $old$    -- Lock before checking: record_invoice_payment holds the sale's row for update, so this waits
    -- for a payment in flight and the check below then sees it.$old$;
  paid_check text := $old$    if exists (
        select 1 from public.invoice_lines credit
        join public.invoice_lines original on original.id=credit.credited_invoice_line_id and original.brewery_id=credit.brewery_id
        join public.invoice_payments p on p.invoice_id=original.invoice_id and p.brewery_id=original.brewery_id
        where credit.invoice_id=p_invoice and credit.brewery_id=p_brewery
          and not exists (select 1 from public.invoice_payment_voids v where v.payment_id=p.id and v.brewery_id=p.brewery_id))
      then raise exception 'payments for the credited sale are recorded in MGR, so this credit is not sent to QuickBooks'; end if;$old$;
  always_post text := $old$jsonb_build_object('mayPost',true)$old$;
begin
  if strpos(definition, lock_note) = 0 or strpos(definition, paid_check) = 0 or strpos(definition, always_post) = 0 then
    raise exception 'start_qbo_push credit checks or result changed';
  end if;
  definition := replace(definition, lock_note, $new$    -- Lock before checking: a payment, a write-off and a sync hold the sale's row for update, so this
    -- waits for one in flight and the check below then sees it.$new$);
  definition := replace(definition, paid_check, $new$    case public.credited_sale_block(v_inv)
      when 'paid' then raise exception 'payments for the credited sale are recorded in MGR, so this credit is not sent to QuickBooks';
      when 'closed' then raise exception 'the credited sale was written off, voided or deleted, so this credit is not sent to QuickBooks';
      else null;
    end case;$new$);
  execute replace(definition, always_post, $new$jsonb_build_object('mayPost',
    -- Without mayPost the caller looks for the document in QuickBooks before sending one. A company
    -- change clears qbo_invoice_id but keeps qbo_pushes, so after a return to an earlier company
    -- only the history says that company was already sent this document.
    v_inv.qbo_invoice_id is not null or not exists (select 1 from public.qbo_pushes sent
      where sent.brewery_id=p_brewery and sent.invoice_id=p_invoice and sent.realm_id=v_conn.realm_id and sent.status='pushed'))$new$);
end $migration$;

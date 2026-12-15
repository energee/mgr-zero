-- Credit changes defer to QuickBooks while a push could still succeed. Once
-- rejected, the local ledger owns settlement again. Leave unrelated invoices alone.
do $migration$
declare
  definition text := pg_get_functiondef('public.finish_qbo_push(uuid,uuid,uuid,text,text,text,jsonb,uuid)'::regprocedure);
  failure text := $old$update public.invoices set qbo_sync_status='push_failed',qbo_sync_error=left(p_error,500)
      where id=v_push.invoice_id and brewery_id=p_brewery;$old$;
begin
  if strpos(definition, failure) = 0 then raise exception 'finish_qbo_push rejection changed'; end if;
  execute replace(definition, failure, failure || $new$
    if exists (
      select 1 from public.invoice_lines original
      join public.invoice_lines credit on credit.credited_invoice_line_id = original.id
      where original.invoice_id = v_push.invoice_id and original.brewery_id = p_brewery
    ) then
      perform private.refresh_credited_invoice(v_push.invoice_id);
    end if;$new$);
end $migration$;

-- Repair prior rejected pushes with linked credits under the same local-only guards.
do $migration$
declare invoice_id_to_refresh uuid;
begin
  for invoice_id_to_refresh in
    select distinct i.id from public.invoices i
    join public.invoice_lines original on original.invoice_id = i.id
    join public.invoice_lines credit on credit.credited_invoice_line_id = original.id
    where i.qbo_sync_status = 'push_failed'
    order by i.id
  loop
    perform private.refresh_credited_invoice(invoice_id_to_refresh);
  end loop;
end $migration$;

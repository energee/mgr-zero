-- A physical return's own ref is a credit memo or delivery, not an order.
-- Prefer its original shipment's order. A manual-invoice return has no
-- shipment, so use its credit memo instead. Only source labels change.
do $$
declare
  definition text := pg_get_functiondef('private.destination_state_facts(uuid,date,date)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ('coalesce(source.ref, original.ref)', 'coalesce(original.ref, source.ref)'),
    ($old$private.doc_no('ORD', o.order_no), c.name$old$,
     $new$coalesce(private.doc_no('ORD', o.order_no),
      private.doc_no(case when movement_invoice.kind = 'credit_memo' then 'CM' else 'INV' end, movement_invoice.invoice_no)),
    coalesce(c.name, movement_customer.name)$new$),
    ($old$left join public.inventory_movements source on source.id = m.id and source.brewery_id = p_brewery$old$,
     $new$left join public.inventory_movements source on source.id = m.id and source.brewery_id = p_brewery
  left join public.invoices movement_invoice on movement_invoice.id = source.ref and movement_invoice.brewery_id = p_brewery
  left join public.customers movement_customer on movement_customer.id = movement_invoice.customer_id and movement_customer.brewery_id = p_brewery$new$)
  ) as edits(old_text, new_text) loop
    if strpos(definition, patch.old_text) = 0 then raise exception 'state fact return label anchor not found'; end if;
    definition := replace(definition, patch.old_text, patch.new_text);
  end loop;
  execute definition;
end $$;

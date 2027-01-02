-- #2814: a keg event's note names its document by number, never by database id.
-- Shipped events already read ORD-0074. A deposit refund that checks empties in
-- now reads "deposit refund CM-0031", and a stock transfer's empty kegs read
-- "empty kegs TRF-0012" (full ones read "full kegs TRF-0012" since #2705).

-- Patch the newest definitions in place, and stop if either has moved on.
create function pg_temp.patch_function(target regprocedure, old_text text, new_text text) returns void
language plpgsql as $patch$
declare definition text := pg_get_functiondef(target);
begin
  if strpos(definition, old_text) = 0 then raise exception '% did not match the expected definition', target; end if;
  execute replace(definition, old_text, new_text);
end $patch$;

select pg_temp.patch_function('public.return_shipment(uuid,jsonb,uuid,text,uuid,uuid,boolean,uuid)',
  $old$v_outstanding numeric; v_beer boolean; v_customer uuid;$old$,
  $new$v_outstanding numeric; v_beer boolean; v_customer uuid; v_memo_no text;$new$);
select pg_temp.patch_function('public.return_shipment(uuid,jsonb,uuid,text,uuid,uuid,boolean,uuid)',
  $old$    select customer_id into v_customer from public.invoices where id=p_invoice;$old$,
  $new$    select customer_id into v_customer from public.invoices where id=p_invoice;
    select private.doc_no('CM',invoice_no) into v_memo_no from public.invoices where id=(v_result->>'credit_memo_id')::uuid;$new$);
select pg_temp.patch_function('public.return_shipment(uuid,jsonb,uuid,text,uuid,uuid,boolean,uuid)',
  $old$'deposit refund '||(v_result->>'credit_memo_id')$old$,
  $new$'deposit refund '||v_memo_no$new$);

select pg_temp.patch_function('private.receive_stock_transfer_impl(uuid,jsonb)',
$old$v_qty::int, 'transferred_out', 'transfer ' || t.id, auth.uid()),$old$,
$new$v_qty::int, 'transferred_out', 'empty kegs ' || private.doc_no('TRF', t.transfer_no), auth.uid()),$new$);
select pg_temp.patch_function('private.receive_stock_transfer_impl(uuid,jsonb)',
$old$v_qty::int, 'transferred_in',  'transfer ' || t.id, auth.uid());$old$,
$new$v_qty::int, 'transferred_in',  'empty kegs ' || private.doc_no('TRF', t.transfer_no), auth.uid());$new$);

-- Rewrite the notes MGR already wrote. Only the note changes, never a count,
-- date or reason, and a note a person typed does not match.
update public.keg_events e
   set note = 'deposit refund ' || private.doc_no('CM', i.invoice_no)
  from public.invoices i
 where i.brewery_id = e.brewery_id and e.reason = 'returned' and e.note = 'deposit refund ' || i.id::text;
update public.keg_events e
   set note = 'empty kegs ' || private.doc_no('TRF', t.transfer_no)
  from public.stock_transfers t
 where t.brewery_id = e.brewery_id and e.reason in ('transferred_out','transferred_in') and e.note = 'transfer ' || t.id::text;
drop function pg_temp.patch_function(regprocedure, text, text);

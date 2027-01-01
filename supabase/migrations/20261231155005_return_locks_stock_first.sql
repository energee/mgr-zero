-- #2822: a return and a shipment took the same two locks in opposite order, so
-- Postgres stopped one of them. ship_order_impl locks the brewery's ledgers and
-- then takes an invoice number; create_credit_memo_impl took the number first
-- and met the ledger lock only at its first movement. Take the ledgers first
-- here too. The order is stated in .agents/ARCHITECTURE.md, Schema conventions.
do $migration$
declare
  v_target regprocedure := 'private.create_credit_memo_impl(uuid,jsonb,uuid,text)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_old text := '  insert into public.invoices (brewery_id, kind, customer_id, issued_on)';
begin
  if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
    raise exception 'create_credit_memo_impl invoice insert did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, $new$  -- Stock before the document number, as ship_order_impl does (#2822).
  perform private.lock_ledger(v_inv.brewery_id, 'inventory_movements');
  perform private.lock_ledger(v_inv.brewery_id, 'keg_events');
$new$ || v_old);
end $migration$;

-- Empty-keg notes are receipt lookup keys for the production app, including
-- rollback. Keep that key at rest; the history query supplies the TRF number.
-- Apply only after old traffic has drained: replacing a function cannot recall
-- a body already executing across the earlier immutable migration window.
do $patch$
declare
  target regprocedure := 'private.receive_stock_transfer_impl(uuid,jsonb)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_note text := '''empty kegs '' || private.doc_no(''TRF'', t.transfer_no)';
begin
  if strpos(definition, old_note) = 0 then
    raise exception '% did not match the expected definition', target;
  end if;
  execute replace(definition, old_note, '''transfer '' || t.id');
end $patch$;

-- Repair only a generated receipt pair, never full-keg shells, bin moves,
-- customer events or a person's similar note. Counts and event identities stay
-- untouched. Legacy UUID receipts committed after this snapshot already use
-- the right key and need no backfill.
update public.keg_events e
   set note = 'transfer ' || t.id::text
  from public.stock_transfers t, public.stock_transfer_lines l
 where t.brewery_id = e.brewery_id and t.status = 'received'
   and e.note = 'empty kegs ' || private.doc_no('TRF', t.transfer_no)
   and e.at = t.received_at and e.created_at = t.received_at
   and e.customer_id is null and e.shipment_id is null
   and l.brewery_id = t.brewery_id and l.transfer_id = t.id
   and l.keg_pool_id = e.pool_id and l.keg_size = e.keg_size
   and e.qty <= least(l.qty, coalesce(l.qty_picked, l.qty))
   and ((e.reason = 'transferred_out' and e.location_id = t.from_location_id and e.bin_id = l.from_bin_id)
     or (e.reason = 'transferred_in' and e.location_id = t.to_location_id and e.bin_id = l.to_bin_id))
   and exists (
     select 1 from public.keg_events paired
      where paired.brewery_id = e.brewery_id and paired.pool_id = e.pool_id and paired.keg_size = e.keg_size
        and paired.note = e.note and paired.at = e.at and paired.created_at = e.created_at
        and paired.created_by = e.created_by and paired.qty = e.qty
        and paired.customer_id is null and paired.shipment_id is null
        and ((e.reason = 'transferred_out' and paired.reason = 'transferred_in'
              and paired.location_id = t.to_location_id and paired.bin_id = l.to_bin_id)
          or (e.reason = 'transferred_in' and paired.reason = 'transferred_out'
              and paired.location_id = t.from_location_id and paired.bin_id = l.from_bin_id)));

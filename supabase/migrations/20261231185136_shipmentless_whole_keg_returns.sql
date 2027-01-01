-- Older invoices without a shipment have no frozen movement package type.
-- Validate their SKU type against the invoice's remaining uncredited balance.
do $$
declare
  definition text := pg_get_functiondef('private.create_credit_memo_impl(uuid,jsonb,uuid,text)'::regprocedure);
  old_text text := $old$    if v_sources is null and v_order is null then
      insert into public.inventory_movements$old$;
  new_text text := $new$    if v_sources is null and v_order is null then
      v_remaining := v_orig_qty - v_already_credited;
      if cl.qty <> trunc(cl.qty) and v_remaining = trunc(v_remaining) and exists (
        select 1 from public.skus s
        join public.formats f on f.id = s.format_id and f.brewery_id = s.brewery_id
        where s.id = v_sku and s.brewery_id = v_inv.brewery_id and f.package_type = 'keg'
      ) then
        raise exception 'return kegs in whole kegs';
      end if;
      insert into public.inventory_movements$new$;
begin
  if position(old_text in definition) = 0 then raise exception 'shipmentless whole-keg return guard did not match'; end if;
  execute replace(definition, old_text, new_text);
end $$;

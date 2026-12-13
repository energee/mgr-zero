-- Saved drafts must use the terms accepted in Review, just like new orders.
-- Patch only the draft branch of the existing quote transaction, retaining its
-- authorization, drift checks, lock order, and idempotent replay unchanged.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.portal_submit_quote(uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  v_old text := $old$    v_result:=private.update_draft_order_impl(p_order,(v_row.snapshot#>>'{input,shipToId}')::uuid,
      (v_row.snapshot#>>'{input,requestedShipDate}')::date,v_row.snapshot#>>'{input,poNumber}',v_row.snapshot#>>'{input,note}',v_row.snapshot#>'{input,lines}');$old$;
  v_new text := $new$    -- The customer and source were locked and checked against the quote above.
    -- Set the channel before replacing lines so prices and one-way fees use it.
    -- Assign the date directly: null means ASAP, not the draft's previous date.
    update public.orders o set sale_channel_id = c.sale_channel_id,
      from_location_id = (v_row.snapshot#>>'{source,id}')::uuid,
      requested_ship_date = (v_row.snapshot#>>'{input,requestedShipDate}')::date
    from public.customers c where o.id = p_order and c.id = p_customer and c.brewery_id = p_brewery;
    v_result:=private.update_draft_order_impl(p_order,(v_row.snapshot#>>'{input,shipToId}')::uuid,
      (v_row.snapshot#>>'{input,requestedShipDate}')::date,v_row.snapshot#>>'{input,poNumber}',v_row.snapshot#>>'{input,note}',v_row.snapshot#>'{input,lines}');$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'portal_submit_quote draft branch did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

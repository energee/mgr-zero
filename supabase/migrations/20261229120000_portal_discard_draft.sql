-- A buyer discards a saved draft of their own account (#2533). It becomes a
-- cancelled order, so it stays in Order history. Nothing is emailed: the only
-- email about an order is its confirmation.
-- security-definer: justified — buyers have no write access to orders; the caller's
-- account and the order's account, brewery and draft status are all checked here.
create function public.portal_discard_draft(p_brewery uuid, p_customer uuid, p_order uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_replay jsonb;
begin
  perform private.assert_customer(p_brewery, p_customer);
  v_replay := private.claim_command_request(p_brewery, 'portal_discard_draft', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'customer', p_customer, 'order', p_order));
  if v_replay is not null then return v_replay; end if;
  -- Brewery before order, as portal_submit_quote locks them. The cancelled event
  -- needs the brewery row, so the other order deadlocks with placing the draft.
  perform 1 from public.breweries where id = p_brewery for key share;
  perform 1 from public.orders where id = p_order and brewery_id = p_brewery and customer_id = p_customer for update;
  if not found then raise exception 'order not found'; end if;
  -- cancel_order_impl also takes placed orders, which only staff may cancel.
  perform private.lock_order(p_order, array['draft']::public.order_status[]);
  return private.complete_command_request(p_request_id, private.cancel_order_impl(p_order, 'Discarded by the customer'));
end $function$;

revoke all on function public.portal_discard_draft(uuid, uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.portal_discard_draft(uuid, uuid, uuid, uuid) to authenticated;

-- Placing a draft that was discarded or placed elsewhere said "order not found".
-- lock_order names the order's status instead, as saving the draft already does.
-- Only this check changes, so it is patched in place like 20261212204627, and a
-- definition that no longer matches stops the migration.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.portal_submit_quote(uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  v_old text := $old$and customer_id=p_customer and status='draft' for update;
    if not found then raise exception 'order not found'; end if;$old$;
  v_new text := $new$and customer_id=p_customer for update;
    if not found then raise exception 'order not found'; end if;
    perform private.lock_order(p_order, array['draft']::public.order_status[]);$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'portal_submit_quote draft check did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

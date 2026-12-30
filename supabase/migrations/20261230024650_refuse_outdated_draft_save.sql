-- A draft save replaces the header and every line. It can now say which lines it was
-- looking at, as adjust_order_lines does, and is refused when they changed since (#2756).
-- The portal's draft save passes none and is unchanged.
-- Copied from: 20261223090000_staff_draft_keeps_release.sql as patched by
-- 20261224080000_fractional_order_quantities.sql; p_expected_lines and its check are new.
drop function public.update_draft_order(uuid, uuid, date, text, text, jsonb, uuid, boolean, uuid, uuid, boolean);
CREATE FUNCTION public.update_draft_order(p_order uuid, p_ship_to uuid, p_requested date, p_po text, p_note text, p_lines jsonb, p_request_id uuid, p_clear_requested boolean DEFAULT false, p_expected_brewery uuid DEFAULT NULL::uuid, p_expected_customer uuid DEFAULT NULL::uuid, p_pickup boolean DEFAULT NULL::boolean, p_expected_lines jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_brewery uuid; v_customer uuid; v_replay jsonb; v_result jsonb; v_is_staff boolean; v_payload jsonb; v_kept jsonb := '{}';
begin
  select o.brewery_id, o.customer_id,
    exists (
      select 1 from public.brewery_users bu
      where bu.brewery_id = o.brewery_id
        and bu.user_id = auth.uid()
        and bu.roles && array['admin','sales']::public.staff_role[]
    )
    into v_brewery, v_customer, v_is_staff
  from public.orders o
  where o.id = p_order
    and (p_expected_brewery is null or o.brewery_id = p_expected_brewery)
    and (p_expected_customer is null or o.customer_id = p_expected_customer)
    and (
      exists (
        select 1 from public.brewery_users bu
        where bu.brewery_id = o.brewery_id
          and bu.user_id = auth.uid()
          and bu.roles && array['admin','sales']::public.staff_role[]
      )
      or exists (
        select 1 from public.customer_users cu
        where cu.customer_id = o.customer_id and cu.user_id = auth.uid()
      )
    );
  if v_brewery is null then raise exception 'permission denied' using errcode = '42501'; end if;
  -- The portal adapter supplies p_expected_customer. A customer calling this
  -- RPC directly cannot omit that argument to bypass whole-unit validation;
  -- an authorized staff call keeps its fractional-quantity contract even when
  -- the same user also belongs to the order's customer account.
  if p_expected_customer is not null or not v_is_staff then
    perform private.assert_portal_order_lines(p_lines);
    -- Buyers supply only ship-to, PO, note and lines; staff mark a pickup.
    if p_pickup is not null then raise exception 'permission denied' using errcode = '42501'; end if;
  end if;
  v_payload := jsonb_build_object('order',p_order,'ship_to',p_ship_to,'requested',p_requested,'po',p_po,'note',p_note,'lines',p_lines,'clear_requested',p_clear_requested,'expected_brewery',p_expected_brewery,'expected_customer',p_expected_customer);
  -- Requests completed before pickup or p_expected_lines existed keep their original hash.
  if p_pickup is not null then v_payload := v_payload || jsonb_build_object('pickup', p_pickup); end if;
  if p_expected_lines is not null then v_payload := v_payload || jsonb_build_object('expected_lines', p_expected_lines); end if;
  v_replay := private.claim_command_request(v_brewery,'update_draft_order',p_request_id,v_payload);
  if v_replay is not null then return v_replay; end if;
  -- Keep the shared claim-before-order-lock ordering. The first scope check
  -- rejects a wrong active account without claiming; this locked check prevents
  -- target scope changing between that read and the transactional write.
  perform 1 from public.orders o where o.id = p_order
    and (p_expected_brewery is null or o.brewery_id = p_expected_brewery)
    and (p_expected_customer is null or o.customer_id = p_expected_customer)
    for update of o;
  if not found then raise exception 'permission denied' using errcode = '42501'; end if;
  -- Every save gives the lines new ids, so the ids also show a save that changed no quantity.
  if p_expected_lines is not null then
    perform private.refuse_outdated_save('draft',
      jsonb_build_object('lines', (select coalesce(jsonb_object_agg(id, qty_ordered), '{}') from public.order_lines where order_id = p_order)),
      jsonb_build_object('lines', p_expected_lines));
  end if;
  if v_is_staff and p_expected_customer is null then
    select coalesce(jsonb_object_agg(sku_id, release_id), '{}') into v_kept
      from public.order_lines where order_id = p_order and release_id is not null;
  end if;
  perform set_config('mgr.kept_order_quantities',
    (select jsonb_object_agg(sku_id, qty_ordered)::text from public.order_lines where order_id = p_order), true);
  v_result := private.update_draft_order_impl(p_order,p_ship_to,p_requested,p_po,p_note,p_lines,p_pickup);
  perform set_config('mgr.kept_order_quantities', '', true);
  update public.order_lines set release_id = (v_kept->>sku_id::text)::uuid
    where order_id = p_order and v_kept ? sku_id::text;
  if p_clear_requested then update public.orders set requested_ship_date = null where id = p_order; end if;
  return private.complete_command_request(p_request_id,v_result);
end $function$;
revoke all on function public.update_draft_order(uuid, uuid, date, text, text, jsonb, uuid, boolean, uuid, uuid, boolean, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.update_draft_order(uuid, uuid, date, text, text, jsonb, uuid, boolean, uuid, uuid, boolean, jsonb) to authenticated;

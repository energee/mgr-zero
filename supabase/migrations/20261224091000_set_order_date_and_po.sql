-- Staff move the requested ship date and customer PO of an order the buyer has
-- already placed. Until now both were fixed at submit, so a moved delivery meant
-- cancelling the order and entering it again. A draft still changes through
-- update_draft_order. Like set_order_pickup, this leaves lines, prices,
-- allocations and picked counts alone.
create function public.set_order_date_and_po(p_order uuid, p_requested date, p_po text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb; v_po text := nullif(btrim(p_po), ''); o public.orders; l record;
begin
  v_brewery := private.assert_order_staff(p_order, array['admin','sales']::public.staff_role[]);
  v_replay := private.claim_command_request(v_brewery, 'set_order_date_and_po', p_request_id,
    jsonb_build_object('order', p_order, 'requested', p_requested, 'po', p_po));
  if v_replay is not null then return v_replay; end if;
  o := private.lock_order(p_order, array['submitted','confirmed','picked']::public.order_status[]);
  if v_po is not null and o.kind <> 'wholesale' then
    raise exception 'a taproom transfer has no customer PO';
  end if;
  if p_requested is distinct from o.requested_ship_date then
    -- The portal's rule (private.assert_portal_offers): a line ordered from a
    -- release cannot ship before it. Once the batch is packaged the beer is in
    -- stock, and once it is cancelled there is no batch to wait for.
    select s.name, r.ships_from into l
    from public.order_lines ol
    join private.release_state(v_brewery) r on r.id = ol.release_id
    join public.skus s on s.id = ol.sku_id and s.brewery_id = v_brewery
    where ol.order_id = p_order and not r.packaged and not r.cancelled
      and (p_requested is null or p_requested < r.ships_from)
    order by r.ships_from desc, s.name limit 1;
    if found then
      raise exception '% ships from %; choose a requested date on or after it', l.name, l.ships_from;
    end if;
  end if;
  if (o.requested_ship_date, o.po_number) is distinct from (p_requested, v_po) then
    update public.orders set requested_ship_date = p_requested, po_number = v_po where id = p_order;
    insert into public.order_events (brewery_id, order_id, actor, event, payload)
    values (v_brewery, p_order, auth.uid(), 'details_changed', jsonb_build_object(
      'before', jsonb_build_object('requested_ship_date', o.requested_ship_date, 'po_number', o.po_number),
      'requested_ship_date', p_requested, 'po_number', v_po));
  end if;
  v_result := jsonb_build_object('order_id', p_order, 'requested_ship_date', p_requested, 'po_number', v_po);
  return private.complete_command_request(p_request_id, v_result);
end $$;
revoke all on function public.set_order_date_and_po(uuid, date, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_order_date_and_po(uuid, date, text, uuid) to authenticated;

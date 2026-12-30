-- Keep saved notes on omitted input (including requests made before this migration).
-- A changed note belongs to the same order lock, request and history event as the other details.
drop function public.set_order_date_and_po(uuid, date, boolean, text, uuid, uuid);

-- Copied from: 20261224096170_order_ship_to_after_submit.sql; adds the optional order note.
create function public.set_order_date_and_po(p_order uuid, p_requested date, p_clear_requested boolean, p_po text, p_request_id uuid, p_ship_to uuid default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb; v_payload jsonb; v_requested date; v_po text; v_po_before text; v_note text;
  v_ship_to_id uuid; v_ship_to text; v_ship_to_before text; o public.orders; l record;
begin
  v_brewery := private.assert_order_staff(p_order, array['admin','sales']::public.staff_role[]);
  v_payload := jsonb_build_object('order', p_order, 'requested', p_requested, 'clear_requested', p_clear_requested, 'po', p_po);
  -- Added only when sent, so a request first made before this argument existed still replays.
  if p_ship_to is not null then v_payload := v_payload || jsonb_build_object('ship_to', p_ship_to); end if;
  if p_note is not null then v_payload := v_payload || jsonb_build_object('note', p_note); end if;
  v_replay := private.claim_command_request(v_brewery, 'set_order_date_and_po', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;
  o := private.lock_order(p_order, array['submitted','confirmed','picked']::public.order_status[]);
  v_requested := case when p_clear_requested then null else coalesce(p_requested, o.requested_ship_date) end;
  -- The portal cart and Edit draft store an empty PO as '', which is no PO.
  v_po_before := nullif(btrim(o.po_number), '');
  v_po := nullif(btrim(coalesce(p_po, o.po_number)), '');
  if nullif(btrim(p_po), '') is not null and o.kind <> 'wholesale' then
    raise exception 'a taproom transfer has no customer PO';
  end if;
  if p_ship_to is not null and o.kind <> 'wholesale' then
    raise exception 'a taproom transfer has no ship-to';
  end if;
  v_ship_to_id := coalesce(p_ship_to, o.ship_to_id);
  -- One statement, so a ship-to renamed meanwhile does not read as a change of ship-to.
  select (select label from public.ship_tos where id = o.ship_to_id),
    (select label from public.ship_tos where id = v_ship_to_id and customer_id = o.customer_id and brewery_id = v_brewery)
    into v_ship_to_before, v_ship_to;
  if p_ship_to is not null and v_ship_to is null then raise exception 'ship-to not found'; end if;
  if v_requested is distinct from o.requested_ship_date then
    -- The portal's rule (private.assert_portal_offers): a line ordered from a
    -- release cannot ship before it. A release of packaged stock has no batch,
    -- once a closed packaging run has filled this SKU from the batch it is in
    -- stock too, and once the batch is cancelled there is nothing to wait for. release_state's
    -- packaged is not that test: it is already true for a scheduled run.
    select s.name, r.ships_from into l
    from public.order_lines ol
    join private.release_state(v_brewery) r on r.id = ol.release_id
    join public.skus s on s.id = ol.sku_id and s.brewery_id = v_brewery
    where ol.order_id = p_order and r.batch_id is not null and not r.cancelled
      and not exists (
        select 1 from public.packaging_runs p
        join public.packaging_run_outputs f on f.run_id = p.id and f.brewery_id = p.brewery_id
          and f.sku_id = ol.sku_id and f.qty_actual > 0
        left join public.vessel_occupancies v on v.id = p.occupancy_id and v.brewery_id = p.brewery_id
        where p.brewery_id = v_brewery and p.closed_at is not null and p.cancelled_at is null
          and (p.batch_id = r.batch_id or v.batch_id = r.batch_id))
      and (v_requested is null or v_requested < r.ships_from)
    order by r.ships_from desc, s.name limit 1;
    if found then
      raise exception '% ships from %; choose a requested date on or after it', l.name, l.ships_from;
    end if;
  end if;
  v_note := case when p_note is null then o.note else nullif(btrim(p_note), '') end;
  if (o.requested_ship_date, v_po_before, o.ship_to_id, o.note) is distinct from (v_requested, v_po, v_ship_to_id, v_note) then
    update public.orders set requested_ship_date = v_requested, po_number = v_po, ship_to_id = v_ship_to_id, note = v_note where id = p_order;
    -- Names, not ids: the old ship-to can be deleted once no order names it.
    insert into public.order_events (brewery_id, order_id, actor, event, payload)
    values (v_brewery, p_order, auth.uid(), 'details_changed', jsonb_build_object(
      'before', jsonb_build_object('requested_ship_date', o.requested_ship_date, 'po_number', v_po_before, 'ship_to', v_ship_to_before)
        || case when o.note is distinct from v_note then jsonb_build_object('note', o.note) else '{}'::jsonb end,
      'requested_ship_date', v_requested, 'po_number', v_po, 'ship_to', v_ship_to)
      || case when o.note is distinct from v_note then jsonb_build_object('note', v_note) else '{}'::jsonb end);
  end if;
  v_result := jsonb_build_object('order_id', p_order, 'requested_ship_date', v_requested, 'po_number', v_po, 'ship_to_id', v_ship_to_id);
  return private.complete_command_request(p_request_id, v_result);
end $$;
revoke all on function public.set_order_date_and_po(uuid, date, boolean, text, uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.set_order_date_and_po(uuid, date, boolean, text, uuid, uuid, text) to authenticated;

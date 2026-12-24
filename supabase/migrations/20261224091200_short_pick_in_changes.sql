-- A short pick lowers a confirmed order, but only the order's own history said so.
-- Sales' Changes after confirm and the buyer's order page kept only line edits
-- with a reason code. Both now list short picks too, under the fixed reason
-- 'short_pick'. The picker's reason is the note Sales reads. The buyer's list
-- leaves it out. The order line still carries it to the buyer as the shortage
-- reason (order_lines.short_reason, through portal_order_rows), as before.

-- Unchanged from 20261030031210 with 20261216030400's deposit line, except that
-- the event now keeps the SKU and the quantity ordered before the cut.
create or replace function private.resolve_short_pick_impl(p_order uuid, p_line uuid, p_qty numeric, p_reason text, p_resolution text)
returns jsonb language plpgsql set search_path = '' as $$
declare o public.orders; l public.order_lines;
begin
  if p_resolution is distinct from 'adjust_down' then
    raise exception 'short picks require adjust_down; missing quantities are cancelled, not backordered';
  end if;
  if p_reason is null or length(trim(p_reason)) = 0 then raise exception 'reason is required'; end if;
  if p_qty < 0 then raise exception 'qty_picked cannot be negative'; end if;
  o := private.lock_order(p_order, array['confirmed','picked']::public.order_status[]);
  if o.needs_restock then raise exception 'put back staged beer before recording another pick'; end if;
  select * into l from public.order_lines where id = p_line and order_id = p_order for update;
  if not found then raise exception 'order line not found'; end if;
  if p_qty >= l.qty_ordered then raise exception 'line is not short'; end if;
  if p_qty = 0 then raise exception 'adjust the order lines to drop a line entirely'; end if;
  update public.order_lines set qty_ordered = p_qty, qty_picked = p_qty, short_reason = p_reason where id = p_line;
  update public.allocations set qty = p_qty where source = 'order_line' and ref = p_line and status = 'open';
  update public.order_deposit_lines set qty_ordered = p_qty where order_line_id = p_line;
  perform private.mark_picked_if_complete(p_order);
  insert into public.order_events (brewery_id, order_id, actor, event, payload)
  values (o.brewery_id, p_order, auth.uid(), 'short_pick',
          jsonb_build_object('line_id', p_line, 'sku_id', l.sku_id, 'qty_before', l.qty_ordered, 'qty_picked', p_qty, 'reason', p_reason, 'resolution', p_resolution));
  return jsonb_build_object('order_id', p_order);
end $$;

-- One change event's lines, as [{sku_id, name, delta}]. A short pick recorded
-- before this migration has no qty_before, so it gives [{sku_id, name, qty}],
-- the new count alone, or nothing when its line has since left the order.
create function private.order_event_changes(p_brewery uuid, p_event text, p_payload jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select case
    when p_event = 'lines_adjusted' then private.order_line_changes(p_brewery, p_payload->'before', p_payload->'lines')
    when p_payload ? 'qty_before' then private.order_line_changes(p_brewery,
      jsonb_build_object(p_payload->>'sku_id', p_payload->'qty_before'),
      jsonb_build_array(jsonb_build_object('sku_id', p_payload->>'sku_id', 'qty', p_payload->'qty_picked')))
    else coalesce((
      select jsonb_build_array(jsonb_build_object('sku_id', s.id, 'name', s.name, 'qty', p_payload->'qty_picked'))
      from public.order_lines ol join public.skus s on s.id = ol.sku_id and s.brewery_id = ol.brewery_id
      where ol.id = (p_payload->>'line_id')::uuid and ol.brewery_id = p_brewery), '[]'::jsonb)
  end
$$;
revoke all on function private.order_event_changes(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- The reason code of a change after confirm, or null when the event is not one:
-- a line edit without a code was made before confirm, and a retired keep_owed
-- short pick left the ordered quantity alone.
create function private.order_change_reason(p_event text, p_payload jsonb) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_event = 'lines_adjusted' then p_payload->>'reason_code'
    when p_event = 'short_pick' and p_payload->>'resolution' = 'adjust_down' then 'short_pick'
  end
$$;
revoke all on function private.order_change_reason(text, jsonb) from public, anon, authenticated, service_role;

-- security-definer: justified — it calls the private line-change helper.
-- Admin and Sales only, as before. Only the events it reads have changed.
create or replace function public.order_change_rows(
  p_brewery uuid, p_reason_code text default null, p_actor uuid default null, p_customer uuid default null
) returns table (
  id uuid, created_at timestamptz, order_id uuid, order_no bigint, kind text, customer_id uuid, customer_name text,
  actor uuid, reason_code text, note text, changes jsonb
) language sql stable security definer set search_path = '' as $$
  select e.id, e.created_at, o.id, o.order_no, o.kind::text, o.customer_id, c.name, e.actor,
    private.order_change_reason(e.event, e.payload), e.payload->>'reason',
    private.order_event_changes(e.brewery_id, e.event, e.payload)
  from public.order_events e
  join public.orders o on o.id = e.order_id and o.brewery_id = e.brewery_id
  left join public.customers c on c.id = o.customer_id and c.brewery_id = o.brewery_id
  where e.brewery_id = p_brewery
    and e.brewery_id in (select public.my_staff_brewery_ids(array['admin','sales']::public.staff_role[]))
    and e.event in ('lines_adjusted', 'short_pick')
    and private.order_change_reason(e.event, e.payload) is not null
    and (p_reason_code is null or private.order_change_reason(e.event, e.payload) = p_reason_code)
    and (p_actor is null or e.actor = p_actor)
    and (p_customer is null or o.customer_id = p_customer)
$$;
comment on function public.order_change_rows(uuid, text, uuid, uuid) is
  'staff report of order changes after confirm (line edits with a reason code, and short picks)';

-- security-definer: justified — no customer policy on order_events (#754).
-- The buyer's view of one order's changes after confirm: when, the reason
-- code and each line's change. Never add the actor or the staff note.
create or replace function public.portal_order_change_rows(p_order uuid)
returns table (id uuid, created_at timestamptz, reason_code text, changes jsonb)
language sql stable security definer set search_path = '' as $$
  select e.id, e.created_at, private.order_change_reason(e.event, e.payload),
    private.order_event_changes(e.brewery_id, e.event, e.payload)
  from public.order_events e
  join public.orders o on o.id = e.order_id
  where e.order_id = p_order
    and o.customer_id in (select public.my_customer_ids())
    and e.event in ('lines_adjusted', 'short_pick')
    and private.order_change_reason(e.event, e.payload) is not null
$$;

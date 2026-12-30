-- An Admin corrects beer a driver marked refused by mistake.
--
-- The driver's record is never edited: qty_refused and the deliveries row stay
-- as recorded. The correction is its own column, how much of the refusal was
-- really delivered, and one refusal_corrected order event per correction.
-- A refusal moves no stock and no shells, so a correction moves none either.
alter table public.order_lines add column qty_refusal_corrected numeric(12,2) not null default 0
  check (qty_refusal_corrected >= 0 and qty_refusal_corrected <= qty_refused);

-- Today, Work, route stops, the refused list, check-in, Return and credit, and
-- bin counts all read this view, so corrected beer stops waiting everywhere at once.
do $migration$
declare
  definition text := pg_get_viewdef('public.refused_delivery_returns'::regclass, true);
  old_quantity text := 'l.qty_refused - COALESCE(';
begin
  if strpos(definition, old_quantity) = 0 then
    raise exception 'refused_delivery_returns did not match the expected definition';
  end if;
  execute 'create or replace view public.refused_delivery_returns with (security_invoker=true) as '
    || replace(definition, old_quantity, 'l.qty_refused - l.qty_refusal_corrected - COALESCE(');
end $migration$;

-- A reorder takes only what is still refused.
do $migration$
declare definition text := pg_get_functiondef('public.reorder_refused_delivery(uuid,uuid)'::regprocedure);
begin
  if strpos(definition, 'qty_refused') = 0 then
    raise exception 'reorder_refused_delivery did not match the expected definition';
  end if;
  execute replace(definition, 'qty_refused', '(qty_refused - qty_refusal_corrected)');
end $migration$;

-- The buyer sees what they kept.
do $migration$
declare definition text := pg_get_functiondef('public.portal_order_rows(uuid)'::regprocedure);
begin
  if strpos(definition, 'l.qty_refused') = 0 then
    raise exception 'portal_order_rows did not match the expected definition';
  end if;
  execute replace(definition, 'l.qty_refused', '(l.qty_refused - l.qty_refusal_corrected)');
end $migration$;

-- What a delivery bills, moved out of confirm_delivery so a correction bills it
-- the same way: the accepted beer, its deposits and one-way keg fees, at the
-- order's own prices. It starts the shipment's one invoice, or rewrites the lines
-- of the one already there; the caller first checks that invoice may still change.
create function private.bill_delivery(p_shipment uuid) returns uuid
language plpgsql set search_path = '' as $$
declare o public.orders; v_invoice uuid;
begin
  select ord.* into o from public.orders ord join public.shipments sh on sh.order_id = ord.id where sh.id = p_shipment;
  select id into v_invoice from public.invoices where shipment_id = p_shipment and kind = 'invoice';
  if v_invoice is null then
    insert into public.invoices(brewery_id, kind, customer_id, shipment_id, issued_on)
      values (o.brewery_id, 'invoice', o.customer_id, p_shipment, private.brewery_today(o.brewery_id)) returning id into v_invoice;
  end if;
  delete from public.invoice_lines where invoice_id = v_invoice;
  with accepted as (
    select l.*, l.qty_shipped - l.qty_refused + l.qty_refusal_corrected as qty
    from public.order_lines l where l.order_id = o.id and l.qty_shipped > l.qty_refused - l.qty_refusal_corrected
  )
  insert into public.invoice_lines(brewery_id, invoice_id, kind, sku_id, order_line_id, keg_pool_id, keg_size, qty, unit_price_cents, description)
    select o.brewery_id, v_invoice, 'sku'::public.invoice_line_kind, l.sku_id, null::uuid, null::uuid, null::public.keg_size, l.qty, l.unit_price_cents, s.name
      from accepted l join public.skus s on s.id = l.sku_id
    union all
    select o.brewery_id, v_invoice, 'keg_deposit', null, dl.order_line_id, dl.keg_pool_id, dl.keg_size, l.qty, dl.unit_price_cents, dl.description
      from accepted l join public.order_deposit_lines dl on dl.order_line_id = l.id
    union all
    -- The fee frozen on the line at ship, for the kegs the customer kept.
    select o.brewery_id, v_invoice, 'one_way_keg_fee', null, l.id, null, null, l.qty, l.one_way_fee_cents, 'One-way keg fee'
      from accepted l where l.one_way_fee_cents is not null;
  return v_invoice;
end $$;
revoke all on function private.bill_delivery(uuid) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('public.confirm_delivery(uuid,text,uuid,jsonb,text,text,boolean)'::regprocedure);
  billing_from int := strpos(definition, '      insert into public.invoices(brewery_id,kind,customer_id,shipment_id,issued_on)');
  last_line text := '        from public.order_lines l where l.order_id=o.id and l.qty_shipped>l.qty_refused and l.one_way_fee_cents is not null;';
  billing_to int := strpos(definition, last_line) + length(last_line);
begin
  if billing_from = 0 or billing_to < billing_from then
    raise exception 'confirm_delivery billing did not match the expected definition';
  end if;
  execute overlay(definition placing '      v_invoice := private.bill_delivery(sh.id);' from billing_from for billing_to - billing_from);
end $migration$;

create function public.correct_refused_delivery(p_delivery uuid, p_lines jsonb, p_reason text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries; sh public.shipments; o public.orders; inv public.invoices; reorder public.orders; ol public.order_lines;
  v_replay jsonb; e jsonb; v_qty numeric; v_left numeric; v_sku text; v_keg boolean; v_invoice uuid; v_closed text;
begin
  select * into d from public.deliveries where id = p_delivery;
  perform private.assert_staff(d.brewery_id, array['admin']::public.staff_role[]);
  v_replay := private.claim_command_request(d.brewery_id, 'correct_refused_delivery', p_request_id,
    jsonb_build_object('delivery', p_delivery, 'lines', p_lines, 'reason', btrim(p_reason)));
  if v_replay is not null then return v_replay; end if;
  if nullif(btrim(p_reason), '') is null or length(btrim(p_reason)) > 500 then raise exception 'The correction reason must be 1 to 500 characters'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Correct at least one line'; end if;
  if (select count(distinct item->>'order_line_id') from jsonb_array_elements(p_lines) item) <> jsonb_array_length(p_lines) then raise exception 'duplicate corrected line'; end if;

  -- The lock order of confirm, check-in and Return and credit: stop, order, invoice.
  select * into d from public.deliveries where id = p_delivery for update;
  if d.shipment_id is null or d.delivered_at is null then raise exception 'Only a finished customer stop can be corrected'; end if;
  select * into sh from public.shipments where id = d.shipment_id;
  select * into o from public.orders where id = sh.order_id for no key update;
  select * into inv from public.invoices where shipment_id = sh.id and kind = 'invoice' for update;
  -- Only a reorder that can still change. One that shipped sent and billed other beer.
  select r.* into reorder from public.order_events ev join public.orders r on r.id = (ev.payload->>'order_id')::uuid
    where ev.order_id = o.id and ev.event = 'reorder_created' and r.status not in ('shipped', 'cancelled');

  for e in select * from jsonb_array_elements(p_lines) loop
    select * into ol from public.order_lines where id = (e->>'order_line_id')::uuid and order_id = o.id;
    if not found then raise exception 'order line not found'; end if;
    v_qty := (e->>'qty')::numeric;
    if v_qty is null or v_qty::text in ('NaN','Infinity','-Infinity') or v_qty <= 0 or v_qty <> round(v_qty, 2) then raise exception 'invalid corrected quantity'; end if;
    select s.name, f.package_type = 'keg' into v_sku, v_keg from public.skus s join public.formats f on f.id = s.format_id where s.id = ol.sku_id;
    if v_keg and v_qty <> trunc(v_qty) then raise exception 'Correct kegs in whole kegs'; end if;
    -- What is not yet checked in, credited or corrected.
    select coalesce(max(outstanding_qty), 0) into v_left from public.refused_delivery_returns where delivery_id = d.id and order_line_id = ol.id;
    if v_left = 0 then raise exception '% has nothing refused still outstanding', v_sku; end if;
    if v_qty > v_left then raise exception 'Only % of the refused % is still outstanding', trim_scale(v_left), v_sku; end if;
    -- The reorder is still to send these units because the customer did not get them, so they cannot be called delivered too.
    if v_qty > ol.qty_refused - ol.qty_refusal_corrected
        - (select coalesce(sum(l.qty_ordered), 0) from public.order_lines l where l.order_id = reorder.id and l.sku_id = ol.sku_id) then
      raise exception '% is already on %, the reorder of this refusal', v_sku, private.doc_no('ORD', reorder.order_no);
    end if;
    update public.order_lines set qty_refusal_corrected = qty_refusal_corrected + v_qty where id = ol.id;
  end loop;

  v_invoice := inv.id;
  -- An invoice written at ship already bills this beer.
  if sh.invoice_timing = 'on_delivery' and o.kind = 'wholesale' then
    v_closed := case
      when inv.id is null then null
      when inv.qbo_invoice_id is not null or exists (select 1 from public.invoice_push_facts(o.brewery_id, array[inv.id])) then 'was already sent to QuickBooks'
      when exists (select 1 from public.invoice_lines credit join public.invoice_lines l on l.id = credit.credited_invoice_line_id where l.invoice_id = inv.id) then 'already has a credit'
      when inv.paid_at is not null or public.invoice_has_mgr_payment(inv) then 'already has a payment'
      when inv.written_off_at is not null then 'was written off'
      when exists (select 1 from public.report_filings where brewery_id = o.brewery_id and filed_at is not null and period_end >= inv.issued_on) then 'is dated in a filed period'
    end;
    if v_closed is not null then
      raise exception '% %, so it cannot change. Check in this beer, then ship only what was delivered on a new order, which bills it', private.doc_no('INV', inv.invoice_no), v_closed;
    end if;
    v_invoice := private.bill_delivery(sh.id);
  end if;
  insert into public.order_events(brewery_id, order_id, actor, event, payload)
    values (o.brewery_id, o.id, auth.uid(), 'refusal_corrected',
      jsonb_build_object('delivery_id', d.id, 'lines', p_lines, 'reason', btrim(p_reason), 'invoice_id', v_invoice));
  return private.complete_command_request(p_request_id, jsonb_build_object('delivery_id', d.id, 'invoice_id', v_invoice));
end $$;
revoke all on function public.correct_refused_delivery(uuid, jsonb, text, uuid) from public, anon, service_role;
grant execute on function public.correct_refused_delivery(uuid, jsonb, text, uuid) to authenticated;
